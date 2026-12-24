/**
 * Creates the first Kyra admin (a SUPER_ADMIN) for the admin dashboard. Everyone else is then
 * added from the dashboard's Team page. There is no public sign-up and there are no passwords:
 * the admin signs in with Google using this email, and the first sign-in ties the account to
 * that Google account.
 *
 * Usage:
 *   npm run admin:bootstrap                                              dry run, support@kyraitsolutions.com
 *   npm run admin:bootstrap -- --apply                                   create it (active)
 *   npm run admin:bootstrap -- --email someone@kyraitsolutions.com --name "Full Name" --apply
 *
 * If the email is already on the team but still "invited", --apply makes it an active super admin.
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

  const { config } = await import("../../config/index.js");
  const { adminConfig, isAllowedAdminEmail } = await import("../../admin/core/admin.config.js");
  const { AdminUser } = await import("../../admin/models/admin-user.model.js");
  const { signInLink } = await import("../../admin/core/admin-mail.js");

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

    if (existing && existing.status !== "invited") {
      console.log(`${email} already exists (${existing.role}, ${existing.status}). Nothing to do.`);
      return;
    }
    if (!adminConfig.googleClientIds.length) {
      console.log("Note: no ADMIN_GOOGLE_CLIENT_ID / GOOGLE_CLIENT_ID on this server yet; sign-in needs one.");
    }

    console.log(existing ? `Will make the invited ${email} an active SUPER_ADMIN.` : `Will create SUPER_ADMIN ${name} <${email}> (active).`);
    if (!apply) {
      console.log("Dry run only. Re-run with --apply to do it.");
      return;
    }

    const admin = existing || new AdminUser({ name, email, jobTitle: "Super admin" });
    admin.role = "SUPER_ADMIN";
    admin.status = "active";
    admin.inviteExpiresAt = null;
    await admin.save();
    console.log(`\nDone. Sign in at ${signInLink()} with Google as ${email}.\n`);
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
