import { Types } from "mongoose";

import { HttpError } from "../utils/http.error.js";

// One-off emails from the compose window (lead / contact page): recipients, body, attachments,
// optional schedule. Limits follow what SES (v1 raw) can carry: 10 MB per message after base64,
// so attachments are capped at 7 MB in total.

export const COMPOSE_LIMITS = {
  recipients: 50, // To + Cc + Bcc
  subject: 250,
  htmlBytes: 400_000,
  attachments: 10,
  attachmentBytesTotal: 7 * 1024 * 1024,
  scheduleMaxDays: 30,
  aiPrompt: 1_000,
} as const;

/** Allowed attachment types (extension → MIME). Executables and scripts are never accepted. */
export const ATTACHMENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  csv: "text/csv",
  txt: "text/plain",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  zip: "application/zip",
};

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;
const bad = (message: string, field?: string) => HttpError.badRequest(message, field ? { field } : undefined, "EMAIL_INVALID");

export const cleanEmail = (value: unknown) => {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
};

const emailList = (value: unknown, field: string) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw bad(`${field} must be a list of email addresses.`, field);
  const out: string[] = [];
  for (const item of value) {
    const email = cleanEmail(item);
    if (!email) throw bad(`"${String(item).slice(0, 80)}" isn't a valid email address.`, field);
    if (!out.includes(email)) out.push(email);
  }
  return out;
};

/** "Quote.pdf" → "pdf"; null when the type isn't allowed. */
export const attachmentExtension = (fileName: string) => {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  return ext && ext !== fileName.toLowerCase() && ATTACHMENT_TYPES[ext] ? ext : null;
};

export const safeAttachmentName = (name: unknown) =>
  String(name ?? "")
    .split(/[\\/]/)
    .pop()!
    .normalize("NFKC")
    .replace(/[\u0000-\u001f<>:"|?*]+/g, "")
    .trim()
    .slice(-120);

/** Attachments live under this prefix; a key outside the workspace's folder is refused. */
export const attachmentPrefix = (accountId: string) => `email-attachments/${accountId}/`;

export type TComposeAttachment = { key: string; name: string; size: number; contentType: string };

export class SendComposeEmailDto {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  attachments: TComposeAttachment[];
  scheduledAt: Date | null;
  leadId: string | null;
  contactId: string | null;

  constructor(data: unknown, accountId: string, now = new Date()) {
    const body = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    // Old clients sent { emails: [...] }.
    this.to = emailList(body.to ?? body.emails, "to");
    this.cc = emailList(body.cc, "cc").filter((e) => !this.to.includes(e));
    this.bcc = emailList(body.bcc, "bcc").filter((e) => !this.to.includes(e) && !this.cc.includes(e));
    if (!this.to.length) throw bad("Add at least one recipient.", "to");
    if (this.to.length + this.cc.length + this.bcc.length > COMPOSE_LIMITS.recipients) {
      throw bad(`Send to at most ${COMPOSE_LIMITS.recipients} people at once.`, "to");
    }

    this.subject = typeof body.subject === "string" ? body.subject.replace(/[\r\n]+/g, " ").trim() : "";
    if (!this.subject) throw bad("Add a subject.", "subject");
    if (this.subject.length > COMPOSE_LIMITS.subject) throw bad(`Keep the subject under ${COMPOSE_LIMITS.subject} characters.`, "subject");

    this.html = typeof body.html === "string" ? body.html : "";
    const text = this.html.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim();
    if (!text && !/<img\s/i.test(this.html)) throw bad("Write a message.", "html");
    if (Buffer.byteLength(this.html, "utf8") > COMPOSE_LIMITS.htmlBytes) throw bad("The message is too long.", "html");

    const files = body.attachments === undefined ? [] : body.attachments;
    if (!Array.isArray(files)) throw bad("Attachments must be a list.", "attachments");
    if (files.length > COMPOSE_LIMITS.attachments) throw bad(`Attach at most ${COMPOSE_LIMITS.attachments} files.`, "attachments");
    const prefix = attachmentPrefix(accountId);
    this.attachments = files.map((raw) => {
      const file = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const key = String(file.key ?? "");
      const name = safeAttachmentName(file.name);
      const size = Number(file.size);
      const ext = attachmentExtension(name);
      if (!key.startsWith(prefix) || key.includes("..")) throw bad("An attachment wasn't uploaded from this workspace.", "attachments");
      if (!name || !ext) throw bad(`"${name || "file"}" can't be attached.`, "attachments");
      if (!Number.isInteger(size) || size <= 0) throw bad(`"${name}" is empty.`, "attachments");
      return { key, name, size, contentType: ATTACHMENT_TYPES[ext] };
    });
    const total = this.attachments.reduce((sum, f) => sum + f.size, 0);
    if (total > COMPOSE_LIMITS.attachmentBytesTotal) throw bad("Attachments can be 7 MB in total.", "attachments");

    this.scheduledAt = null;
    if (body.scheduledAt !== undefined && body.scheduledAt !== null && body.scheduledAt !== "") {
      const at = new Date(String(body.scheduledAt));
      if (Number.isNaN(at.getTime())) throw bad("Pick a valid send time.", "scheduledAt");
      if (at.getTime() < now.getTime() + 60_000) throw bad("Pick a time at least a minute from now.", "scheduledAt");
      if (at.getTime() > now.getTime() + COMPOSE_LIMITS.scheduleMaxDays * 86_400_000) throw bad(`Schedule at most ${COMPOSE_LIMITS.scheduleMaxDays} days ahead.`, "scheduledAt");
      this.scheduledAt = at;
    }

    const id = (value: unknown, field: string) => {
      if (value === undefined || value === null || value === "") return null;
      if (!Types.ObjectId.isValid(String(value))) throw bad(`${field} isn't valid.`, field);
      return String(value);
    };
    this.leadId = id(body.leadId, "leadId");
    this.contactId = id(body.contactId, "contactId");
  }
}

export class AttachmentUploadDto {
  fileName: string;
  size: number;
  contentType: string;
  constructor(data: unknown) {
    const body = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    this.fileName = safeAttachmentName(body.fileName);
    this.size = Number(body.size);
    const ext = attachmentExtension(this.fileName);
    if (!this.fileName || !ext) throw bad("This file type can't be attached. Use PDF, Office, CSV, text, image or ZIP files.", "fileName");
    if (!Number.isInteger(this.size) || this.size <= 0) throw bad("The file is empty.", "size");
    if (this.size > COMPOSE_LIMITS.attachmentBytesTotal) throw bad("Files can be up to 7 MB.", "size");
    this.contentType = ATTACHMENT_TYPES[ext];
  }
}

export const AI_ACTIONS = ["write", "rewrite", "shorten", "elaborate", "formal", "friendly", "fix"] as const;
export type TAiAction = (typeof AI_ACTIONS)[number];

export class AiComposeDto {
  action: TAiAction;
  prompt: string;
  subject: string;
  html: string;
  leadId: string | null;
  constructor(data: unknown) {
    const body = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    const action = String(body.action ?? "write") as TAiAction;
    if (!AI_ACTIONS.includes(action)) throw bad("Unknown AI action.", "action");
    this.action = action;
    this.prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, COMPOSE_LIMITS.aiPrompt) : "";
    this.subject = typeof body.subject === "string" ? body.subject.slice(0, COMPOSE_LIMITS.subject) : "";
    this.html = typeof body.html === "string" ? body.html.slice(0, 20_000) : "";
    if (action === "write" && this.prompt.length < 3) throw bad("Describe the email you want, e.g. “follow up after yesterday’s demo”.", "prompt");
    if (action !== "write" && !this.html.replace(/<[^>]*>/g, "").trim()) throw bad("Write something first, then ask AI to improve it.", "html");
    this.leadId = Types.ObjectId.isValid(String(body.leadId ?? "")) ? String(body.leadId) : null;
  }
}
