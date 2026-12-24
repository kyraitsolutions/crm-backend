import { emailButton, emailFrame, esc, sendBrandedEmail } from "../../shared/email/branded-email.js";
import { adminConfig } from "./admin.config.js";

// Emails to Kyra team members. Sign-in is Google only, so an invite carries no secret link: being
// added to the team is the permission, and the email just says where and how to sign in.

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
