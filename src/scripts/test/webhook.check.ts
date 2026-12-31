// Settings › Webhooks: API tokens with in-memory fakes (no Mongo, Redis or email). Run: npm run test:webhook
process.env.WEBHOOK_TOKEN_SECRET ||= "check-secret";
const { WebhookService, hashToken } = await import("../../modules/webhook/service/webhook.service.js");
const { WebhookMiddleware } = await import("../../modules/webhook/middleware/webhook.middleware.js");
const { WebhookRepository } = await import("../../modules/webhook/repository/webhook.repository.js");
const { SecretBox } = await import("../../utils/secret-box.util.js");

const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(`FAIL: ${message}`);
  console.log(`  ok  ${message}`);
};
const rejects = async (fn: () => unknown, status: number, message: string, code?: string) => {
  try {
    await fn();
  } catch (error) {
    const e = error as { statusCode?: number; code?: string; message: string };
    assert(e.statusCode === status && (!code || e.code === code), `${message} (got ${e.statusCode} ${e.code ?? ""}: ${e.message})`);
    return;
  }
  throw new Error(`FAIL: ${message} (no error)`);
};

const ORG = "a".repeat(24);
const ACC = "b".repeat(24);
const OTHER_ACC = "c".repeat(24);
const scope = { accountId: ACC, organizationId: ORG };
const user = { id: "u1", email: "owner@example.com" };

type Row = Record<string, any> & { _id: string };
let rows: Row[] = [];
let seq = 0;
const inScope = (r: Row, s: { accountId: string; organizationId: string }) => r.accountId === s.accountId && r.organizationId === s.organizationId;
const repo = {
  list: async (s: any) => rows.filter((r) => inScope(r, s)),
  create: async (data: any) => {
    const row = { ...data, _id: (++seq).toString(16).padStart(24, "0"), createdAt: new Date() };
    rows.push(row);
    return row;
  },
  findById: async (s: any, id: string) => rows.find((r) => r._id === id && inScope(r, s)) ?? null,
  update: async (s: any, id: string, set: any) => {
    const row = rows.find((r) => r._id === id && inScope(r, s));
    if (row) Object.assign(row, set);
    return row ?? null;
  },
  delete: async (s: any, id: string) => {
    const row = rows.find((r) => r._id === id && inScope(r, s));
    rows = rows.filter((r) => r !== row);
    return row ?? null;
  },
};
let limit = 3;
const cache = new Map<string, string>();
const hits = new Map<string, number>();
const codes = new Map<string, string>();
const mails: { to: string; code: string; workspace?: string }[] = [];
const service = new WebhookService({
  repo: repo as never,
  limits: {
    check: async (org) => {
      const used = rows.filter((r) => r.organizationId === org).length;
      if (used + 1 > limit) throw Object.assign(new Error("You have reached your webhook limit."), { statusCode: 403, code: "WEBHOOK_LIMIT_REACHED" });
    },
    status: async (org) => ({ used: rows.filter((r) => r.organizationId === org).length, limit }),
  },
  otp: {
    issue: async (key) => {
      codes.set(key, "123456");
      return "123456";
    },
    verify: async (key, code) => {
      if (!codes.has(key)) throw new Error("OTP expired or not requested. Please request a new one.");
      const ok = codes.get(key) === code;
      if (ok) codes.delete(key);
      return ok;
    },
  },
  mail: { sendCode: async (to, code, workspace) => void mails.push({ to, code, workspace }) },
  cache: {
    get: async (key) => cache.get(key) ?? null,
    set: async (key, value) => void cache.set(key, value),
    hit: async (key) => {
      hits.set(key, (hits.get(key) ?? 0) + 1);
      return hits.get(key)!;
    },
  },
  accountInOrg: async (accountId, org) => accountId === ACC && org === ORG,
  workspaceName: async (accountId) => (accountId === ACC ? "Sales" : undefined),
});

console.log("tokens");
const first = await service.createToken(scope, user, { name: "Website form" });
const second = await service.createToken(scope, user, { name: "Landing page", description: "Ads" });
assert(first.token.startsWith("webhook_") && first.token !== second.token, "each token is new and returned once");
assert(rows.length === 2 && rows.every((r) => r.isActive), "a new token leaves the earlier one active (it used to overwrite it)");
assert(rows[0].tokenHash === hashToken(first.token) && rows[0].tokenPrefix === first.token.slice(0, 18), "stores the hash and a short prefix");
assert(SecretBox.open(rows[0].tokenCipher) === first.token, "keeps an encrypted copy that opens to the token");
assert(!JSON.stringify(rows[0]).includes(first.token), "the stored row never has the token in plain text");
await rejects(() => service.createToken(scope, user, { name: "  " }), 400, "a name is required", "WEBHOOK_TOKEN_INVALID");
await rejects(() => service.createToken(scope, user, { name: "x".repeat(61) }), 400, "names over 60 characters are refused");
await rejects(() => service.createToken({ accountId: OTHER_ACC, organizationId: ORG }, user, { name: "Elsewhere" }), 404, "a workspace outside the organization is refused");
await service.createToken(scope, user, { name: "Third" });
await rejects(() => service.createToken(scope, user, { name: "Fourth" }), 403, "the plan's token limit is enforced", "WEBHOOK_LIMIT_REACHED");
const list = await service.listTokens(scope, user);
assert(list.docs.length === 3 && list.usage?.used === 3 && list.usage?.limit === 3, "the list shows usage against the plan limit");

console.log("pause, resume, delete");
const id = rows[0]._id;
const paused = await service.updateToken(scope, id, { isActive: false });
assert(paused.isActive === false && paused.pausedAt instanceof Date, "pausing keeps the token and records when");
assert(rows[1].isActive === true, "pausing one token leaves the others running");
const resumed = await service.updateToken(scope, id, { isActive: true });
assert(resumed.isActive === true && resumed.pausedAt === null, "a paused token can be resumed");
await rejects(() => service.updateToken(scope, id, {}), 400, "an empty change is refused");
await rejects(() => service.updateToken({ accountId: ACC, organizationId: "d".repeat(24) }, id, { isActive: false }), 404, "another organization can't pause it");
await rejects(() => service.updateToken(scope, "not-an-id", { isActive: false }), 404, "a bad id is a 404, not a crash");
await service.deleteToken(scope, rows[2]._id);
assert(rows.length === 2, "deleting frees a slot under the limit");

console.log("show again with an email code");
await rejects(() => service.revealToken(scope, user, id, {}), 403, "showing a token needs a code first", "REVEAL_CODE_REQUIRED");
const sent = await service.sendRevealCode(scope, user);
assert(mails.at(-1)?.to === user.email && sent.sentTo.endsWith("@example.com") && !sent.sentTo.startsWith("owner"), "the code goes to the user's email (masked in the reply)");
assert(sent.channel === "email" && (mails.at(-1) as { workspace?: string })?.workspace === "Sales", "only to the signed-in user's own email, naming the workspace in the email");
await rejects(() => service.revealToken(scope, user, id, { otp: "000000" }), 400, "a wrong code is refused", "OTP_INVALID");
const shown = await service.revealToken(scope, user, id, { otp: "123456" });
assert(shown.token === first.token, "the right code shows the full token");
const again = await service.revealToken(scope, user, rows[1]._id, {});
assert(again.token === second.token, "for a few minutes after, other tokens show without a new code");
await rejects(() => service.revealToken(scope, { id: "u2", email: "x@example.com" }, id, {}), 403, "another user still needs their own code");
rows[1].tokenCipher = undefined;
await rejects(() => service.revealToken(scope, user, rows[1]._id, {}), 409, "an old token without a stored copy explains why", "WEBHOOK_TOKEN_NOT_REVEALABLE");
await rejects(() => service.sendRevealCode(scope, { id: "u3" }), 400, "no email, no code");
for (let i = 0; i < 6; i++) await service.sendRevealCode(scope, { id: "u4", email: "a@b.co" }).catch(() => undefined);
await rejects(() => service.sendRevealCode(scope, { id: "u4", email: "a@b.co" }), 429, "code sends are rate limited", "OTP_RATE_LIMITED");

console.log("incoming requests");
const byHash = new Map(rows.map((r) => [r.tokenHash, r]));
WebhookRepository.prototype.findByHash = (async (hash: string) => byHash.get(hash) ?? null) as never;
let touched = 0;
WebhookRepository.prototype.touch = (async () => {
  touched++;
}) as never;
const call = async (authorization: string | undefined, accountId = ACC) => {
  const req: any = { headers: authorization ? { authorization } : {}, params: { accountId } };
  let status = 0;
  let body: any = null;
  let passed = false;
  const res: any = {
    status: (s: number) => ((status = s), res),
    json: (b: unknown) => ((body = b), res),
  };
  await WebhookMiddleware.authenticate(req, res, () => {
    passed = true;
  });
  return { status, body, passed, req };
};
const ok = await call(`Bearer ${first.token}`);
assert(ok.passed && String(ok.req.webhook.accountId) === ACC && touched === 1, "a valid token passes and records last use");
assert((await call(undefined)).status === 401, "no token: 401");
assert((await call("Bearer webhook_nope")).status === 401, "unknown token: 401");
assert((await call("Bearer webhook_nope")).body.code === "WEBHOOK_TOKEN_MALFORMED", "a cut-short token says it isn't complete");
assert((await call("Bearer YOUR_API_TOKEN")).body.code === "WEBHOOK_TOKEN_MALFORMED", "the sample's placeholder says it isn't a token");
const unknown = await call(`Bearer webhook_${"0".repeat(64)}`);
assert(unknown.status === 401 && unknown.body.code === "WEBHOOK_TOKEN_INVALID", "a well-formed token we don't know: invalid (deleted / other account)");
const elsewhere = await call(`Bearer ${first.token}`, OTHER_ACC);
assert(elsewhere.status === 401 && !elsewhere.passed, "a token can't add leads to another workspace");
assert(elsewhere.body.code === "WEBHOOK_TOKEN_WRONG_WORKSPACE", "…and says it belongs to a different workspace");
for (const slip of [`"Bearer ${first.token}"`, `Bearer "${first.token}"`, `Bearer Bearer ${first.token}`, first.token, `bearer: ${first.token}`]) {
  assert((await call(slip)).passed, `copy-paste slip forgiven: ${slip.replace(first.token, "<token>")}`);
}
{
  const req: any = { headers: { "x-api-key": first.token }, params: { accountId: ACC } };
  let passed = false;
  await WebhookMiddleware.authenticate(req, { status: () => ({ json: () => undefined }) } as never, () => {
    passed = true;
  });
  assert(passed, "the token also works in an X-Api-Key header");
}
rows[0].isActive = false;
const pausedCall = await call(`Bearer ${first.token}`);
assert(pausedCall.status === 403 && pausedCall.body.code === "WEBHOOK_TOKEN_PAUSED", "a paused token gets a clear 403");

// The email worker must fail a job when SES refuses the code email (it used to show "completed").
const { requireSent } = await import("../../utils/email.utils.js");
let threw = "";
try { requireSent(false, "Code email"); } catch (error) { threw = (error as Error).message; }
assert(threw.startsWith("Code email was not sent"), "a refused code email fails the queue job, so it is retried and shows as failed");
requireSent(true, "Code email");
assert(true, "a sent code email lets the job complete");

console.log("webhook checks passed");
process.exit(0);
