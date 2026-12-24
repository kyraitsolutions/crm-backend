import { SesEmailProvider } from "../../providers/email.provider.js";

// A plain branded email frame (Kyra pink header, white card) used by admin invites, password
// resets and invoices. Inline styles only: email clients ignore <style> blocks.

export const esc = (value: unknown) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export function emailFrame({ title, bodyHtml, footer = "Kyra IT Solutions · Noida, India" }: { title: string; bodyHtml: string; footer?: string }) {
  return `<!doctype html><html><body style="margin:0;background:#f6f6f8;font-family:Segoe UI,Arial,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f6f8;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #ececf1">
<tr><td style="background:#d6336c;padding:18px 24px;color:#ffffff;font-size:18px;font-weight:600">Kyra CRM</td></tr>
<tr><td style="padding:24px">
<h1 style="margin:0 0 12px;font-size:18px;font-weight:600;color:#111827">${esc(title)}</h1>
${bodyHtml}
</td></tr>
<tr><td style="padding:14px 24px;border-top:1px solid #ececf1;font-size:12px;color:#6b7280">${esc(footer)}</td></tr>
</table></td></tr></table></body></html>`;
}

export const emailButton = (href: string, label: string) =>
  `<p style="margin:20px 0"><a href="${esc(href)}" style="display:inline-block;background:#d6336c;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600;font-size:14px">${esc(label)}</a></p>`;

const provider = new SesEmailProvider();

export async function sendBrandedEmail(input: { to: string; subject: string; html: string; fromName?: string; replyTo?: string }) {
  return provider.sendEmail({ ...input, fromName: input.fromName || "Kyra CRM" });
}
