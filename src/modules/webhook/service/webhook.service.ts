import { createHash, randomBytes } from "crypto";
import { z } from "zod";

import { config } from "../../../config/index.js";
import { USAGE_METRIC } from "../../../constants/subscription.constant.js";
import { HttpError } from "../../../utils/http.error.js";
import { SecretBox } from "../../../utils/secret-box.util.js";
import { WebhookRepository, type TTokenScope } from "../repository/webhook.repository.js";

// Incoming-webhook API tokens (Settings › Webhooks).
// - A workspace can have several tokens (one per website / tool); the organization's plan
//   sets how many in total (USAGE_METRIC.WEBHOOKS). Creating one never touches the others
//   (it used to overwrite the only token, so every existing integration stopped).
// - Each token can be paused and resumed, renamed or deleted.
// - The full token is shown once when created. To see it again the user confirms a code sent
//   to their own login email (the email says what the code is for); after that, tokens can be shown for WEBHOOK_REVEAL_MINUTES without a new code.
// - Only a SHA-256 hash is used to check requests; the encrypted copy is only for showing it.

export type TTokenUser = { id: string; email?: string };

type Deps = {
  repo: Pick<WebhookRepository, "list" | "create" | "findById" | "update" | "delete">;
  limits: {
    check(organizationId: string): Promise<void>;
    status(organizationId: string): Promise<{ used: number; limit: number } | null>;
  };
  otp: { issue(key: string): Promise<string>; verify(key: string, code: string): Promise<boolean> };
  mail: { sendCode(email: string, code: string, workspace?: string): Promise<void> };
  cache: {
    get(key: string): Promise<unknown>;
    set(key: string, value: string, ttlSeconds: number): Promise<void>;
    hit(key: string, windowMs: number): Promise<number>;
  };
  accountInOrg(accountId: string, organizationId: string): Promise<boolean>;
  /** For the code email ("…of the Sales workspace"). Optional in checks. */
  workspaceName?(accountId: string): Promise<string | undefined>;
};

// Loaded on first use, so the checks can run without Mongo, Redis or the mail queue.
const defaultDeps = async (): Promise<Deps> => {
  const [{ SubscriptionService }, { default: redis }, { OTPService }, { EmailService }, { AccountModel }] = await Promise.all([
    import("../../../services/subscription.service.js"),
    import("../../../config/redis.js"),
    import("../../../services/otp.service.js"),
    import("../../../services/email.service.js"),
    import("../../../models/accounts.model.js"),
  ]);
  const subscriptions = new SubscriptionService();
  const otp = new OTPService();
  const email = new EmailService();
  return {
    repo: new WebhookRepository(),
    limits: {
      check: (organizationId) => subscriptions.checkLimit(organizationId, USAGE_METRIC.WEBHOOKS),
      status: async (organizationId) => {
        try {
          return await subscriptions.getLimitStatus(organizationId, USAGE_METRIC.WEBHOOKS);
        } catch {
          return null;
        }
      },
    },
    otp: { issue: (key) => otp.issueOTP(key), verify: (key, code) => otp.verifyOTP(key, code) },
    mail: {
      sendCode: (to, code, workspace) =>
        email.queueOTPEmail(to, code, undefined, {
          subject: "Your code to show a webhook token",
          title: "Show a webhook token",
          reason: `You asked to see an API token${workspace ? ` of the ${workspace} workspace` : ""} in Settings › Webhooks.`,
        }),
    },
    cache: {
      get: (key) => redis.get(key),
      set: (key, value, ttl) => redis.set(key, value, ttl),
      hit: (key, windowMs) => redis.incrementRateLimit(key, windowMs),
    },
    accountInOrg: async (accountId, organizationId) => Boolean(await AccountModel.exists({ _id: accountId, organizationId })),
    workspaceName: async (accountId) => (await AccountModel.findById(accountId).select("accountName").lean<{ accountName?: string }>())?.accountName,
  };
};

const OBJECT_ID = /^[a-f\d]{24}$/i;

const TokenInput = z
  .object({
    name: z.string().trim().min(1, "Give the token a name").max(60, "Use up to 60 characters for the name"),
    description: z.string().trim().max(200, "Use up to 200 characters for the description").optional(),
  })
  .strip();

const TokenUpdate = TokenInput.partial()
  .extend({ isActive: z.boolean().optional() })
  .strip()
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");

const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const result = schema.safeParse(input ?? {});
  if (!result.success) throw HttpError.badRequest(result.error.issues[0]?.message || "Check the token details", undefined, "WEBHOOK_TOKEN_INVALID");
  return result.data;
};

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const newToken = () => `webhook_${randomBytes(32).toString("hex")}`;

const maskEmail = (email: string) => {
  const [user, domain] = email.split("@");
  if (!domain) return email;
  return `${user.slice(0, 2)}${"•".repeat(Math.max(1, Math.min(6, user.length - 2)))}@${domain}`;
};

export class WebhookService {
  private deps?: Deps;

  constructor(deps?: Deps) {
    this.deps = deps;
  }

  private async d(): Promise<Deps> {
    this.deps ??= await defaultDeps();
    return this.deps;
  }

  private assertScope(scope: TTokenScope) {
    if (!OBJECT_ID.test(scope.accountId) || !OBJECT_ID.test(scope.organizationId)) {
      throw HttpError.notFound("Workspace not found", undefined, "WORKSPACE_NOT_FOUND");
    }
  }

  private assertTokenId(tokenId: string) {
    if (!OBJECT_ID.test(tokenId)) throw HttpError.notFound("Token not found", undefined, "WEBHOOK_TOKEN_NOT_FOUND");
  }

  private unlockKey(scope: TTokenScope, user: TTokenUser) {
    return `webhook:reveal:ok:${user.id}:${scope.accountId}`;
  }

  private codeKey(scope: TTokenScope, user: TTokenUser) {
    return `webhook-reveal:${user.id}:${scope.accountId}`;
  }

  async listTokens(scope: TTokenScope, user?: TTokenUser) {
    this.assertScope(scope);
    const d = await this.d();
    const [docs, usage, unlocked] = await Promise.all([
      d.repo.list(scope),
      d.limits.status(scope.organizationId),
      user ? d.cache.get(this.unlockKey(scope, user)) : null,
    ]);
    return { docs, usage, revealUnlocked: Boolean(unlocked) };
  }

  async createToken(scope: TTokenScope, user: TTokenUser, input: unknown) {
    this.assertScope(scope);
    const { name, description } = parse(TokenInput, input);
    const d = await this.d();
    if (!(await d.accountInOrg(scope.accountId, scope.organizationId))) {
      throw HttpError.notFound("Workspace not found", undefined, "WORKSPACE_NOT_FOUND");
    }
    await d.limits.check(scope.organizationId);

    const token = newToken();
    const doc = await d.repo.create({
      accountId: scope.accountId,
      organizationId: scope.organizationId,
      name,
      description: description ?? "",
      tokenHash: hashToken(token),
      tokenPrefix: token.substring(0, 18),
      tokenCipher: SecretBox.seal(token),
      createdBy: user.id,
      isActive: true,
    } as never);
    return { doc, token };
  }

  async updateToken(scope: TTokenScope, tokenId: string, input: unknown) {
    this.assertScope(scope);
    this.assertTokenId(tokenId);
    const change = parse(TokenUpdate, input);
    const set: Record<string, unknown> = {};
    if (change.name !== undefined) set.name = change.name;
    if (change.description !== undefined) set.description = change.description;
    if (change.isActive !== undefined) {
      set.isActive = change.isActive;
      set.pausedAt = change.isActive ? null : new Date();
    }
    const doc = await (await this.d()).repo.update(scope, tokenId, set);
    if (!doc) throw HttpError.notFound("Token not found", undefined, "WEBHOOK_TOKEN_NOT_FOUND");
    return doc;
  }

  async deleteToken(scope: TTokenScope, tokenId: string) {
    this.assertScope(scope);
    this.assertTokenId(tokenId);
    const doc = await (await this.d()).repo.delete(scope, tokenId);
    if (!doc) throw HttpError.notFound("Token not found", undefined, "WEBHOOK_TOKEN_NOT_FOUND");
    return { id: tokenId };
  }

  /** Emails a code to the signed-in user, to show tokens of this workspace again. */
  async sendRevealCode(scope: TTokenScope, user: TTokenUser) {
    this.assertScope(scope);
    if (!user.email) throw HttpError.badRequest("Your account has no email to send a code to", undefined, "NO_EMAIL");
    const d = await this.d();
    const sends = await d.cache.hit(`otp:webhook-reveal:sends:${user.id}`, config.auth.otpSendWindowSeconds * 1000);
    if (sends > config.auth.otpMaxSends) {
      throw HttpError.tooManyRequests("Too many codes requested. Try again in a few minutes.", undefined, "OTP_RATE_LIMITED");
    }
    const code = await d.otp.issue(this.codeKey(scope, user));
    const workspace = d.workspaceName ? await d.workspaceName(scope.accountId).catch(() => undefined) : undefined;
    await d.mail.sendCode(user.email, code, workspace);
    // Always the signed-in user's own login email: the code proves the person asking controls
    // the account (there is no verified phone for users, so no SMS / WhatsApp code yet).
    return { sentTo: maskEmail(user.email), channel: "email" as const, expiresInSeconds: config.auth.otpTtlSeconds };
  }

  /** The full token. Needs a code from sendRevealCode, unless one was confirmed in the last few minutes. */
  async revealToken(scope: TTokenScope, user: TTokenUser, tokenId: string, input: unknown) {
    this.assertScope(scope);
    this.assertTokenId(tokenId);
    const d = await this.d();
    const unlockKey = this.unlockKey(scope, user);
    if (!(await d.cache.get(unlockKey))) {
      const code = String((input as { otp?: unknown } | undefined)?.otp ?? "").replace(/\D/g, "");
      if (!code) throw HttpError.forbidden("Enter the code we emailed you to see the token", undefined, "REVEAL_CODE_REQUIRED");
      let valid = false;
      try {
        valid = await d.otp.verify(this.codeKey(scope, user), code);
      } catch (error) {
        const message = (error as Error)?.message ?? "";
        if (message.includes("Too many")) throw HttpError.badRequest(message, undefined, "OTP_TOO_MANY_ATTEMPTS");
        throw HttpError.badRequest("Code expired. Request a new code.", undefined, "OTP_EXPIRED");
      }
      if (!valid) throw HttpError.badRequest("That code isn't right. Check the email and try again.", undefined, "OTP_INVALID");
      await d.cache.set(unlockKey, "1", config.auth.webhookRevealMinutes * 60);
    }

    const doc = await d.repo.findById(scope, tokenId, true);
    if (!doc) throw HttpError.notFound("Token not found", undefined, "WEBHOOK_TOKEN_NOT_FOUND");
    const token = SecretBox.open((doc as { tokenCipher?: string }).tokenCipher);
    if (!token) {
      throw HttpError.conflict(
        "This token was created before tokens could be shown again. Create a new token and replace it where it's used.",
        undefined,
        "WEBHOOK_TOKEN_NOT_REVEALABLE",
      );
    }
    return { token, unlockedForSeconds: config.auth.webhookRevealMinutes * 60 };
  }
}
