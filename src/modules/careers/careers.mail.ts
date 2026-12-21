import { SendRawEmailCommand } from "@aws-sdk/client-ses";
import MailComposer from "nodemailer/lib/mail-composer/index.js";

import { config } from "../../config/index.js";
import { sesClient } from "../../config/email.js";
import { ENV } from "../../constants/env.constants.js";
import { SesEmailProvider } from "../../providers/email.provider.js";
import logger from "../../utils/logger.js";

// Careers emails. The resume goes to HR as an attachment and is never written to disk or S3.

const fromAddress = () => ENV.SMTP.AWS_FROM_EMAIL || ENV.SMTP.FROM_EMAIL || "support@kyraitsolutions.com";

const esc = (value: unknown) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** "Priya Sharma - Frontend Developer.pdf": no path characters, readable in an inbox. */
export const resumeFileName = (name: string, jobTitle: string, ext: string) =>
  `${`${name} - ${jobTitle}`.replace(/[^\p{L}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 100) || "Resume"}.${ext}`;

export type TApplicantForEmail = {
  id: string;
  accountId: string;
  jobTitle: string;
  name: string;
  email: string;
  phone: string;
  currentLocation: string;
  experience: string;
  currentCompany: string;
  noticePeriod: string;
  linkedinUrl: string;
  portfolioUrl: string;
  coverNote: string;
};

export const applicationLink = (accountId: string, id: string) =>
  `${(config.url.frontendUrl || "").replace(/\/+$/, "")}/dashboard/account/${accountId}/careers/applications/${id}`;

export function hrEmailHtml(a: TApplicantForEmail) {
  const rows: [string, string][] = [
    ["Role", a.jobTitle],
    ["Name", a.name],
    ["Email", a.email],
    ["Phone", a.phone],
    ["Location", a.currentLocation],
    ["Experience", a.experience],
    ["Current company", a.currentCompany],
    ["Notice period", a.noticePeriod],
    ["LinkedIn", a.linkedinUrl],
    ["Portfolio", a.portfolioUrl],
  ];
  const body = rows
    .filter(([, v]) => v)
    .map(([k, v]) => `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:6px 0;color:#111827">${esc(v)}</td></tr>`)
    .join("");
  const note = a.coverNote ? `<p style="margin:20px 0 6px;color:#6b7280">Cover note</p><p style="margin:0;white-space:pre-wrap;color:#111827">${esc(a.coverNote)}</p>` : "";
  return `<div style="font-family:Inter,Arial,sans-serif;font-size:14px;line-height:1.5;max-width:600px">
<p style="margin:0 0 4px;color:#D6336C;font-weight:600">New job application</p>
<h1 style="margin:0 0 16px;font-size:20px;color:#111827">${esc(a.name)} applied for ${esc(a.jobTitle)}</h1>
<table style="border-collapse:collapse">${body}</table>${note}
<p style="margin:24px 0 0"><a href="${esc(applicationLink(a.accountId, a.id))}" style="display:inline-block;background:#D6336C;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:600">Open in Kyra dashboard</a></p>
<p style="margin:16px 0 0;color:#6b7280;font-size:12px">The resume is attached. It isn't stored anywhere else, so keep this email. Reply to this email to write to the applicant.</p>
</div>`;
}

type TRawSender = (raw: Buffer, destinations: string[]) => Promise<{ MessageId?: string }>;
const sesRaw: TRawSender = (raw, destinations) => sesClient.send(new SendRawEmailCommand({ RawMessage: { Data: raw }, Destinations: destinations }));

/** Sends the application to HR with the resume attached. Throws if it can't be sent. */
export async function sendApplicationToHr(
  applicant: TApplicantForEmail,
  resume: { fileName: string; content: Buffer; contentType: string },
  { to = config.careers.hrEmails, send = sesRaw }: { to?: string[]; send?: TRawSender } = {},
) {
  if (!to.length) throw new Error("CAREERS_HR_EMAIL is not set");
  const html = hrEmailHtml(applicant);
  const composer = new MailComposer({
    from: { name: "Kyra Careers", address: fromAddress() },
    to,
    replyTo: { name: applicant.name.replace(/["\r\n]/g, ""), address: applicant.email },
    subject: `New application: ${applicant.jobTitle} · ${applicant.name}`.replace(/[\r\n]/g, " "),
    html,
    text: html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
    attachments: [{ filename: resume.fileName, content: resume.content, contentType: resume.contentType }],
  });
  const raw = await new Promise<Buffer>((resolve, reject) => composer.compile().build((error, message) => (error ? reject(error) : resolve(message))));
  const out = await send(raw, to);
  return { messageId: out.MessageId ?? null, to };
}

const provider = new SesEmailProvider();

/** "We got your application" to the applicant. Best effort: a failure is only logged. */
export async function sendApplicantConfirmation(applicant: Pick<TApplicantForEmail, "name" | "email" | "jobTitle">) {
  const first = applicant.name.split(/\s+/)[0] || "there";
  const role = applicant.jobTitle === GENERAL_APPLICATION ? "a role at Kyra" : `the ${applicant.jobTitle} role`;
  const html = `<div style="font-family:Inter,Arial,sans-serif;font-size:14px;line-height:1.6;max-width:560px;color:#111827">
<p>Hi ${esc(first)},</p>
<p>Thank you for applying for ${esc(role)}. We've received your application and resume.</p>
<p>Our team reads every application. If your profile is a good match, we'll contact you by email or phone about the next step, usually within 7 working days.</p>
<p>Best wishes,<br/>Kyra IT Solutions hiring team</p>
</div>`;
  const result = await provider.sendEmail({ to: applicant.email, subject: "We received your application", html, fromName: "Kyra Careers", fromEmail: fromAddress() });
  if (!result.status) logger.warn("Careers confirmation email failed", { error: result.error });
}

export const GENERAL_APPLICATION = "General application";
