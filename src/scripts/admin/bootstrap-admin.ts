/**
 * Creates the first Kyra admin (a SUPER_ADMIN) for the admin dashboard. Everyone else is then
 * invited from the dashboard's Team page. There is no public sign-up.
 *
 * The account is created as "invited": the script prints a one-time link (and emails it when SES
 * is set up) where the password is chosen. No password is ever typed into a terminal or stored
 * in a file.
 *
 * Usage:
 *   npm run admin:bootstrap                                              dry run, support@kyraitsolutions.com
 *   npm run admin:bootstrap -- --apply                                   create it, print the set-password link
 *   npm run admin:bootstrap -- --email someone@kyraitsolutions.com --name "Full Name" --apply
 *   npm run admin:bootstrap -- --resend --apply                          new link for a super admin who
 *                                                                        never finished setting up
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};

async function main() {
  const email = String(arg("--email") || "support@kyraitsolutions.com").trim().toLowerCase();
  const name = String(arg("--name") || "Kyra Support").trim();
  const apply = process.argv.includes("--apply");
  const resend = process.argv.includes("--resend");

  const { config } = await import("../../config/index.js");
  const { adminConfig, isAllowedAdminEmail } = await import("../../admin/core/admin.config.js");
  const { AdminUser } = await import("../../admin/models/admin-user.model.js");
  const { hashOneTimeToken, newOneTimeToken } = await import("../../admin/core/admin-token.js");
  const { sendAdminInvite, inviteLink } = await import("../../admin/core/admin-mail.js");

  if (!isAllowedAdminEmail(email)) {
    throw new Error(`${email} is not a Kyra team email (allowed: ${adminConfig.allowedEmailDomains.join(", ")}). Set ADMIN_ALLOWED_EMAIL_DOMAINS if needed.`);
  }

  const dbName = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]*)/.exec(config.db.url)?.[1] || "(unknown)";
  await mongoose.connect(config.db.url);
  try {
    console.log(`Database: ${dbName}`);
    console.log(`Admin dashboard: ${adminConfig.frontendUrl}`);
    const existing = await AdminUser.findOne({ email });
    const superAdmins = await AdminUser.countDocuments({ role: "SUPER_ADMIN", status: "active" });
    console.log(`Active super admins now: ${superAdmins}`);

    if (existing && !resend) {
      console.log(`${email} already exists (${existing.role}, ${existing.status}). Nothing to do.`);
      if (existing.status === "invited") console.log("They haven't set a password yet. Re-run with --resend --apply for a new link.");
      return;
    }
    if (resend && (!existing || existing.status !== "invited")) {
      throw new Error(`--resend is only for an invited admin who hasn't set a password (${email} is ${existing?.status || "missing"}).`);
    }

    console.log(existing ? `Will send a new set-password link to ${email}.` : `Will create SUPER_ADMIN ${name} <${email}> and give a set-password link.`);
    if (!apply) {
      console.log("Dry run only. Re-run with --apply to do it.");
      return;
    }

    const admin = existing || new AdminUser({ name, email, role: "SUPER_ADMIN", status: "invited", jobTitle: "Super admin" });
    const token = newOneTimeToken();
    admin.inviteTokenHash = hashOneTimeToken(token);
    admin.inviteExpiresAt = new Date(Date.now() + adminConfig.inviteTtlHours * 3600_000);
    admin.invitedAt = new Date();
    await admin.save();

    const mail = await sendAdminInvite({ name: admin.name, email: admin.email }, "Kyra (setup script)", admin.role, token);
    console.log(mail.status ? `Invite emailed to ${email}.` : `Email not sent (${mail.error || "SES not set up"}).`);
    console.log(`\nSet-password link (works once, ${adminConfig.inviteTtlHours} hours):\n${inviteLink(token)}\n`);
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error("admin:bootstrap failed:", error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
