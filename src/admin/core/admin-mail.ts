import { emailButton, emailFrame, esc, sendBrandedEmail } from "../../shared/email/branded-email.js";
import { adminConfig } from "./admin.config.js";

// Emails to Kyra team members. An invite carries no secret link: being added to the team is the
// permission, and the email says where to sign in with Google. A password-reset link uses the URL
// fragment (#token=…) so the token never reaches server logs or the Referer header.

export const signInLink = () => `${adminConfig.frontendUrl}/login`;

export async function sendAdminInvite(to: { name: string; email: string }, invitedBy: string, role: string) {
  const link = signInLink();
  const html = emailFrame({
    title: "You're invited to the Kyra admin dashboard",
    bodyHtml: `<p style="margin:0 0 10px;font-size:14px;line-height:1.6">Hi ${esc(to.name)},</p>
<p style="margin:0 0 10px;font-size:14px;line-height:1.6">${esc(invitedBy)} added you to the Kyra admin dashboard as <strong>${esc(role.replace("_", " ").toLowerCase())}</strong>. Open it and choose <strong>Sign in with Google</strong> with your Kyra account, <strong>${esc(to.email)}</strong>.</p>
${emailButton(link, "Open Kyra Admin")}
<p style="margin:0;font-size:12px;color:#6b7280">Your first sign-in must be within ${Math.round(adminConfig.inviteTtlHours / 24)} days. If you weren't expecting this, ignore this email.</p>`,
  });
  const result = await sendBrandedEmail({ to: to.email, subject: "Your Kyra admin dashboard invite", html, fromName: "Kyra Admin" });
  return { ...result, link };
}

export const resetLink = (token: string) => `${adminConfig.frontendUrl}/reset-password#token=${encodeURIComponent(token)}`;

export async function sendAdminPasswordReset(to: { name: string; email: string }, token: string) {
  const link = resetLink(token);
  const html = emailFrame({
    title: "Reset your admin password",
    bodyHtml: `<p style="margin:0 0 10px;font-size:14px;line-height:1.6">Hi ${esc(to.name)}, use the button below to choose a new password for the Kyra admin dashboard.</p>
${emailButton(link, "Choose a new password")}
<p style="margin:0;font-size:12px;color:#6b7280">This link works once and expires in ${adminConfig.resetTtlMinutes} minutes. If you didn't ask for it, ignore this email; your password stays the same. You can always sign in with Google instead.</p>`,
  });
  const result = await sendBrandedEmail({ to: to.email, subject: "Reset your Kyra admin password", html, fromName: "Kyra Admin" });
  return { ...result, link };
}
