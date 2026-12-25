/**
 * Creates the first Kyra admin (a SUPER_ADMIN) for the admin dashboard. Everyone else is then
 * added from the dashboard's Team page. There is no public sign-up. The admin signs in with
 * Google using this email (the first sign-in ties the account to that Google account), or with a
 * password set here or later from Profile.
 *
 * Usage:
 *   npm run admin:bootstrap                                              dry run, support@kyraitsolutions.com
 *   npm run admin:bootstrap -- --apply                                   create it (active)
 *   npm run admin:bootstrap -- --email someone@kyraitsolutions.com --name "Full Name" --apply
 *   npm run admin:bootstrap -- --set-password --apply                    also set a password (works on an
 *                                                                        existing admin too)
 *
 * --set-password uses ADMIN_BOOTSTRAP_PASSWORD if it is set (10+ characters, a letter and a number),
 * otherwise it generates a strong one and prints it once. It also signs that admin out everywhere.
 * If the email is already on the team but still "invited", --apply makes it an active super admin.
 */
import crypto from "node:crypto";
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
  const setPassword = process.argv.includes("--set-password");

  const { config } = await import("../../config/index.js");
  const { adminConfig, isAllowedAdminEmail } = await import("../../admin/core/admin.config.js");
  const { AdminUser } = await import("../../admin/models/admin-user.model.js");
  const { signInLink } = await import("../../admin/core/admin-mail.js");
  const { fields } = await import("../../admin/core/admin-http.js");
  const { PasswordUtil } = await import("../../utils/password.util.js");

  const fromEnv = process.env.ADMIN_BOOTSTRAP_PASSWORD || "";
  if (setPassword && fromEnv) {
    const check = fields.password.safeParse(fromEnv);
    if (!check.success) throw new Error(`ADMIN_BOOTSTRAP_PASSWORD: ${check.error.issues[0]?.message}`);
  }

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

    if (existing && existing.status !== "invited" && !setPassword) {
      console.log(`${email} already exists (${existing.role}, ${existing.status}). Nothing to do. (Add --set-password to give it a password.)`);
      return;
    }
    if (existing?.status === "disabled") {
      throw new Error(`${email} is switched off. Turn it back on from Team first.`);
    }
    if (!adminConfig.googleClientId) {
      console.log("Note: GOOGLE_CLIENT_ID isn't set on this server yet; admin sign-in needs it.");
    }

    if (!existing) console.log(`Will create SUPER_ADMIN ${name} <${email}> (active).`);
    else if (existing.status === "invited") console.log(`Will make the invited ${email} an active SUPER_ADMIN.`);
    if (setPassword) console.log(`Will set a password on ${email} (${fromEnv ? "from ADMIN_BOOTSTRAP_PASSWORD" : "generated"}) and sign it out everywhere.`);
    if (!apply) {
      console.log("Dry run only. Re-run with --apply to do it.");
      return;
    }

    const admin = existing || new AdminUser({ name, email, jobTitle: "Super admin" });
    if (!existing || existing.status === "invited") {
      admin.role = "SUPER_ADMIN";
      admin.status = "active";
      admin.inviteExpiresAt = null;
    }
    let password = "";
    if (setPassword) {
      // 18 random characters from an unambiguous set, plus a letter and a digit to meet the rule.
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
      password = fromEnv || `Ky${Array.from(crypto.randomBytes(18), (b) => alphabet[b % alphabet.length]).join("")}7`;
      admin.passwordHash = await PasswordUtil.hash(password);
      admin.passwordChangedAt = new Date();
      admin.tokenVersion = (admin.tokenVersion || 0) + 1;
    }
    await admin.save();
    console.log(`\nDone. Sign in at ${signInLink()} with Google as ${email}${setPassword ? ", or with this email and password" : ""}.`);
    if (setPassword && !fromEnv) console.log(`Password (shown once, store it safely): ${password}`);
    console.log("");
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
