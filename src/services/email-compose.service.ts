import { randomUUID } from "node:crypto";

import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Types } from "mongoose";

import { GeminiAIUtil } from "../ai/ai.service.js";
import { GetIdentityVerificationAttributesCommand } from "@aws-sdk/client-ses";

import { sesClient } from "../config/email.js";
import { config } from "../config/index.js";
import { s3Client } from "../config/s3.client.js";
import { ENV } from "../constants/env.constants.js";
import {
  attachmentPrefix,
  type AiComposeDto,
  type AttachmentUploadDto,
  type SendComposeEmailDto,
  type TAiAction,
} from "../dtos/email-compose.dto.js";
import { AccountModel } from "../models/accounts.model.js";
import { EmailActivity, EmailStatus, EmailType } from "../models/emailActivity.model.js";
import { LeadModel } from "../models/lead.model.js";
import { emailQueue } from "../queue/queue.js";
import { HttpError } from "../utils/http.error.js";
import { emailHtmlToText, sanitizeEmailHtml } from "../utils/html-sanitize.js";
import logger from "../utils/logger.js";

type TSender = { id: string; name?: string; email?: string };

export const SEND_EMAIL_JOB = "send-email-activity";

/** Big free inbox providers: nobody can prove they own gmail.com, so these can't send as themselves. */
const PERSONAL_DOMAINS = new Set(
  "gmail.com googlemail.com yahoo.com yahoo.co.in yahoo.in ymail.com outlook.com hotmail.com live.com msn.com icloud.com me.com mac.com aol.com rediffmail.com protonmail.com proton.me zoho.com yandex.com gmx.com mail.com".split(" "),
);

/** connected: your address or its domain is verified in SES, so mail goes out as you. */
export type SenderStatus = "connected" | "pending" | "not_connected" | "personal" | "unknown";
export type SenderCheck = (identities: string[]) => Promise<Record<string, string | undefined>>;

const sesCheck: SenderCheck = async (identities) => {
  const res = await sesClient.send(new GetIdentityVerificationAttributesCommand({ Identities: identities }));
  return Object.fromEntries(identities.map((id) => [id, res.VerificationAttributes?.[id]?.VerificationStatus]));
};

const statusCache = new Map<string, { at: number; status: SenderStatus }>();
const STATUS_TTL = 5 * 60 * 1000;

/** Can this person send as their own address? Cached 5 minutes; "unknown" if SES can't be asked. */
export async function ownAddressStatus(email: string | undefined, check: SenderCheck = sesCheck): Promise<SenderStatus> {
  const address = String(email ?? "").trim().toLowerCase();
  const domain = address.split("@")[1];
  if (!domain) return "not_connected";
  if (PERSONAL_DOMAINS.has(domain)) return "personal";
  const hit = statusCache.get(address);
  if (hit && Date.now() - hit.at < STATUS_TTL) return hit.status;
  let status: SenderStatus;
  try {
    const found = await check([address, domain]);
    const states = [found[address], found[domain]];
    status = states.includes("Success") ? "connected" : states.includes("Pending") ? "pending" : "not_connected";
  } catch (error) {
    logger.warn(`SES sender check failed: ${(error as Error)?.message}`);
    status = "unknown";
  }
  statusCache.set(address, { at: Date.now(), status });
  return status;
}

/**
 * Who the email is from.
 * - Own address connected: "Asha Rao" <asha@northstar.in>.
 * - Otherwise the shared address: "Asha Rao via Northstar" <support@…>, replies still go to Asha.
 */
export function senderIdentity(user: TSender, workspaceName: string | undefined, own = false) {
  const person = (user.name || user.email?.split("@")[0] || "").trim().replace(/["<>\r\n]/g, "");
  const workspace = (workspaceName || "").trim().replace(/["<>\r\n]/g, "");
  const sharedEmail = ENV.SMTP.AWS_FROM_EMAIL || ENV.SMTP.FROM_EMAIL || "support@kyraitsolutions.com";
  if (own && user.email) {
    return { fromEmail: user.email, fromName: (person || "Kyra").slice(0, 120), replyTo: user.email, sharedEmail, own: true };
  }
  const fromName = (person && workspace ? `${person} via ${workspace}` : person || workspace).slice(0, 120);
  return { fromEmail: sharedEmail, fromName: fromName || "Kyra", replyTo: user.email || null, sharedEmail, own: false };
}

// ── AI ───────────────────────────────────────────────────────────────────────────────────

const AI_TASK: Record<TAiAction, string> = {
  write: "Write a new email from the user's request.",
  rewrite: "Rewrite the email so it reads better. Keep the meaning, facts and language.",
  shorten: "Make the email noticeably shorter. Keep every fact, link and ask.",
  elaborate: "Expand the email with a little more helpful detail. Do not invent facts, prices or dates.",
  formal: "Make the tone more formal and professional.",
  friendly: "Make the tone warmer and more friendly, still professional.",
  fix: "Fix spelling, grammar and punctuation only. Do not change wording otherwise.",
};

export const AI_SYSTEM_PROMPT = `You write business emails for a small company using a CRM.
Reply with JSON only: {"subject": string, "html": string}.
- "html" uses only <p>, <br>, <strong>, <em>, <ul>, <ol>, <li>, <a href>. No <html>, <body>, styles or images.
- Keep it concise and natural; no placeholders like [Your Name] unless the sender name is unknown.
- Never invent prices, discounts, dates, links or commitments that the user did not give.
- Keep the user's language (e.g. Hindi or Hinglish stays Hindi or Hinglish).
- Keep {{name}} if it appears; it is replaced with the recipient's name when sending.
- Do not add a signature block beyond the sender's first name.`;

export function buildAiPrompt(dto: AiComposeDto, context: { senderName?: string; recipient?: Record<string, unknown> | null }) {
  const lines = [`Task: ${AI_TASK[dto.action]}`];
  if (dto.prompt) lines.push(`User request: ${dto.prompt}`);
  if (context.senderName) lines.push(`Sender: ${context.senderName}`);
  if (context.recipient) lines.push(`Recipient (from the CRM): ${JSON.stringify(context.recipient)}`);
  if (dto.subject) lines.push(`Current subject: ${dto.subject}`);
  if (dto.html) lines.push(`Current email (HTML):\n${dto.html}`);
  if (dto.action !== "write") lines.push("Keep the current subject unless it clearly no longer fits.");
  return lines.join("\n\n");
}

/** Parses the model's JSON; tolerates ```json fences. */
export function parseAiEmail(raw: string | null | undefined) {
  if (!raw) return null;
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "");
  try {
    const data = JSON.parse(text) as { subject?: unknown; html?: unknown };
    const html = typeof data.html === "string" ? sanitizeEmailHtml(data.html) : "";
    if (!emailHtmlToText(html)) return null;
    return { subject: typeof data.subject === "string" ? data.subject.replace(/[\r\n]+/g, " ").trim().slice(0, 250) : "", html };
  } catch {
    return null;
  }
}

// Per-user cooldown so one person can't run up the AI bill (Redis-free; per process).
const AI_WINDOW_MS = 60_000;
const AI_PER_WINDOW = 12;
const aiCalls = new Map<string, number[]>();
export function allowAiCall(userId: string, now = Date.now()) {
  const recent = (aiCalls.get(userId) ?? []).filter((t) => now - t < AI_WINDOW_MS);
  if (recent.length >= AI_PER_WINDOW) return false;
  recent.push(now);
  aiCalls.set(userId, recent);
  return true;
}

export class EmailComposeService {
  constructor(private ai = new GeminiAIUtil()) {}

  /** Presigned PUT for one attachment, under the workspace's own folder. */
  async attachmentUploadUrl(accountId: string, dto: AttachmentUploadDto) {
    if (!config.aws.bucket) throw HttpError.badRequest("File uploads aren't set up on this server.", undefined, "UPLOADS_NOT_CONFIGURED");
    const key = `${attachmentPrefix(accountId)}${randomUUID()}/${dto.fileName.replace(/[^\w.\- ]+/g, "-")}`;
    const uploadUrl = await getSignedUrl(
      s3Client,
      new PutObjectCommand({ Bucket: config.aws.bucket, Key: key, ContentType: dto.contentType, ContentLength: dto.size }),
      { expiresIn: 600, signableHeaders: new Set(["content-type"]) },
    );
    return { uploadUrl, key, contentType: dto.contentType, name: dto.fileName, size: dto.size };
  }

  /** What the compose window shows on the From line, and whether to offer "Send from your own email". */
  async sender(accountId: string, user: TSender) {
    const account = await AccountModel.findById(accountId).select("accountName").lean<{ accountName?: string }>();
    const status = await ownAddressStatus(user.email);
    const who = senderIdentity(user, account?.accountName, status === "connected");
    return {
      status,
      fromName: who.fromName,
      fromEmail: who.fromEmail,
      replyTo: who.replyTo,
      sharedEmail: who.sharedEmail,
      ownEmail: user.email ?? null,
      domain: user.email?.split("@")[1] ?? null,
    };
  }

  /** One message to To / Cc / Bcc (like Gmail), recorded once in the lead's email history. */
  async send(accountId: string, user: TSender, dto: SendComposeEmailDto) {
    const account = await AccountModel.findById(accountId).select("accountName").lean<{ accountName?: string }>();
    if (!account) throw HttpError.notFound("Workspace not found", undefined, "ACCOUNT_NOT_FOUND");
    if (dto.leadId) {
      const exists = await LeadModel.exists({ _id: dto.leadId, accountId: new Types.ObjectId(accountId) });
      if (!exists) throw HttpError.notFound("Lead not found", undefined, "LEAD_NOT_FOUND");
    }

    const html = sanitizeEmailHtml(dto.html);
    const sender = senderIdentity(user, account.accountName, (await ownAddressStatus(user.email)) === "connected");
    const activity = await EmailActivity.create({
      accountId,
      leadId: dto.leadId,
      contactId: dto.contactId,
      name: sender.fromName,
      to: dto.to.join(", "),
      cc: dto.cc,
      bcc: dto.bcc,
      fromEmail: sender.fromEmail,
      replyTo: sender.replyTo,
      subject: dto.subject,
      html,
      attachments: dto.attachments,
      scheduledAt: dto.scheduledAt,
      status: EmailStatus.QUEUED,
      type: EmailType.MANUAL,
      createdBy: Types.ObjectId.isValid(user.id) ? user.id : null,
    });

    const delay = dto.scheduledAt ? Math.max(0, dto.scheduledAt.getTime() - Date.now()) : 0;
    await emailQueue.add(SEND_EMAIL_JOB, { emailActivityId: String(activity._id), v: 2 }, { delay, attempts: 3, backoff: { type: "exponential", delay: 30_000 }, removeOnComplete: true });
    logger.info("Compose email queued", { accountId, activityId: String(activity._id), recipients: dto.to.length + dto.cc.length + dto.bcc.length, scheduled: Boolean(dto.scheduledAt) });

    return { doc: { id: String(activity._id), status: "queued", scheduledAt: dto.scheduledAt?.toISOString() ?? null } };
  }

  /** Cancel a scheduled email that hasn't gone out yet. */
  async cancelScheduled(accountId: string, activityId: string) {
    if (!Types.ObjectId.isValid(activityId)) throw HttpError.notFound("Email not found", undefined, "EMAIL_NOT_FOUND");
    const activity = await EmailActivity.findOneAndUpdate(
      { _id: activityId, accountId, status: EmailStatus.QUEUED, scheduledAt: { $ne: null } },
      { $set: { status: EmailStatus.CANCELLED } },
      { new: true },
    );
    if (!activity) throw HttpError.conflict("This email has already been sent or cancelled.", undefined, "EMAIL_NOT_CANCELLABLE");
    return { doc: { id: activityId, status: "cancelled" } };
  }

  async aiCompose(accountId: string, user: TSender, dto: AiComposeDto) {
    if (!allowAiCall(user.id)) throw HttpError.tooManyRequests("Too many AI requests. Try again in a minute.", undefined, "AI_RATE_LIMITED");
    if (!ENV.AI.OPENAI_API_KEY) throw HttpError.badRequest("Writing with AI isn't set up on this server.", undefined, "AI_NOT_CONFIGURED");

    let recipient: Record<string, unknown> | null = null;
    if (dto.leadId) {
      const lead = await LeadModel.findOne({ _id: dto.leadId, accountId: new Types.ObjectId(accountId) })
        .select("name company stage source")
        .lean<Record<string, unknown>>();
      if (lead) recipient = { name: lead.name, company: lead.company, stage: lead.stage, source: lead.source };
    }

    const prompt = buildAiPrompt(dto, { senderName: user.name, recipient });
    let raw: string | null | undefined;
    try {
      raw = await this.ai.runOpenAI(prompt, AI_SYSTEM_PROMPT, { maxTokens: 900, temperature: dto.action === "fix" ? 0 : 0.5 });
    } catch (error) {
      logger.error("AI compose failed", { error: (error as Error).message });
      throw HttpError.badRequest("AI couldn't write this right now. Try again.", undefined, "AI_FAILED");
    }
    const result = parseAiEmail(raw);
    if (!result) throw HttpError.badRequest("AI couldn't write this right now. Try again.", undefined, "AI_FAILED");
    return { doc: { subject: result.subject || dto.subject, html: result.html } };
  }
}

export const emailComposeService = new EmailComposeService();
