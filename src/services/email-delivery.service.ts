import { GetObjectCommand } from "@aws-sdk/client-s3";
import { SendRawEmailCommand } from "@aws-sdk/client-ses";
import MailComposer from "nodemailer/lib/mail-composer/index.js";

import { config } from "../config/index.js";
import { sesClient } from "../config/email.js";
import { s3Client } from "../config/s3.client.js";
import { EmailActivity, EmailStatus } from "../models/emailActivity.model.js";
import { emailHtmlToText } from "../utils/html-sanitize.js";
import logger from "../utils/logger.js";

// Sends one compose-window email (queued by EmailComposeService) as a single MIME message:
// To / Cc / Bcc, Reply-To the author, HTML + plain text, attachments fetched from S3.

type TActivity = {
  _id: unknown;
  to: string;
  cc?: string[];
  bcc?: string[];
  fromEmail: string;
  name?: string;
  replyTo?: string | null;
  subject: string;
  html: string;
  status: string;
  attachments?: { key: string; name: string; contentType: string }[];
};

/** "Ananya" from "ananya.rao@x.com" for {{name}} when there's one recipient and no lead name. */
const firstNameFrom = (email: string) => {
  const local = email.split("@")[0] ?? "";
  const word = local.split(/[._-]/)[0] ?? "";
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : "";
};

export function personalise(html: string, recipients: string[], leadName?: string | null) {
  const name = (leadName || (recipients.length === 1 ? firstNameFrom(recipients[0]) : "") || "there").replace(/[<>&"]/g, "");
  return html.replace(/\{\{\s*name\s*\}\}/gi, name);
}

export async function buildRawEmail(activity: TActivity, files: { filename: string; content: Buffer; contentType: string }[], leadName?: string | null) {
  const to = activity.to.split(",").map((s) => s.trim()).filter(Boolean);
  const html = personalise(activity.html, to, leadName);
  const fromName = (activity.name || "").replace(/["\r\n]/g, "");
  const composer = new MailComposer({
    from: fromName ? { name: fromName, address: activity.fromEmail } : activity.fromEmail,
    to,
    cc: activity.cc?.length ? activity.cc : undefined,
    bcc: activity.bcc?.length ? activity.bcc : undefined,
    replyTo: activity.replyTo || undefined,
    subject: activity.subject,
    html,
    text: emailHtmlToText(html),
    attachments: files,
    // No Bcc header in the message: SES gets every address as Destinations instead.
  });
  return await new Promise<Buffer>((resolve, reject) => composer.compile().build((error, message) => (error ? reject(error) : resolve(message))));
}

async function readAttachment(key: string) {
  const out = await s3Client.send(new GetObjectCommand({ Bucket: config.aws.bucket, Key: key }));
  const bytes = await out.Body?.transformToByteArray();
  if (!bytes) throw new Error(`Attachment missing: ${key}`);
  return Buffer.from(bytes);
}

/** Returns "sent" | "skipped" (cancelled / already sent); throws to let the queue retry. */
/** Every address the message goes to (To, Cc and Bcc). */
export const destinationsOf = (activity: Pick<TActivity, "to" | "cc" | "bcc">) =>
  [...activity.to.split(","), ...(activity.cc ?? []), ...(activity.bcc ?? [])].map((s) => s.trim()).filter(Boolean);

const sesSend = (raw: Buffer, destinations: string[]) => sesClient.send(new SendRawEmailCommand({ RawMessage: { Data: raw }, Destinations: destinations }));

/** `final`: the queue won't retry after this attempt, so a failure is recorded as failed. */
export async function deliverComposeEmail(activityId: string, { final = true, send = sesSend }: { final?: boolean; send?: (raw: Buffer, destinations: string[]) => Promise<{ MessageId?: string }> } = {}) {
  const activity = await EmailActivity.findById(activityId).populate("leadId", "name").lean<TActivity & { leadId?: { name?: string } | null }>();
  if (!activity) {
    logger.warn("Compose email not found", { activityId });
    return "skipped";
  }
  if (activity.status !== EmailStatus.QUEUED) return "skipped"; // cancelled, or a retry after success

  try {
    const files = await Promise.all(
      (activity.attachments ?? []).map(async (file) => ({ filename: file.name, contentType: file.contentType, content: await readAttachment(file.key) })),
    );
    const raw = await buildRawEmail(activity, files, activity.leadId?.name ?? null);
    const result = await send(raw, destinationsOf(activity));
    await EmailActivity.updateOne({ _id: activityId }, { $set: { status: EmailStatus.SENT, sentAt: new Date(), messageId: result.MessageId ?? null, error: null } });
    return "sent";
  } catch (error) {
    const message = (error as Error).message?.slice(0, 500) || "Send failed";
    logger.error("Compose email failed", { activityId, error: message });
    await EmailActivity.updateOne({ _id: activityId }, { $set: final ? { status: EmailStatus.FAILED, error: message } : { error: message } });
    throw error;
  }
}
