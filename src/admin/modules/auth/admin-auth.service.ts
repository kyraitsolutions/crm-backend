import { ENV } from "../../../constants/env.constants.js";
import { HttpError } from "../../../utils/http.error.js";
import logger from "../../../utils/logger.js";
import { PasswordUtil } from "../../../utils/password.util.js";
import { adminConfig } from "../../core/admin.config.js";
import { audit } from "../../core/admin-audit.js";
import type { AdminActor } from "../../core/admin-http.js";
import { sendAdminPasswordReset } from "../../core/admin-mail.js";
import { permissionsFor } from "../../core/admin-permissions.js";
import { assertUnderLimit, clearHits, recordHit } from "../../core/admin-rate-limit.js";
import { hashOneTimeToken, newOneTimeToken, signAdminToken } from "../../core/admin-token.js";
import { AdminUser, toAdminDto, type AdminUserDocument } from "../../models/admin-user.model.js";

// Admin sign-in and the admin's own account. There is no public sign-up: the first super admin
// is created with `npm run admin:bootstrap`, and everyone else is invited from Team.

const IP_MAX_FAILURES = 30;
const isProduction = () => (ENV.APP.NODE_ENV || "").toLowerCase() === "production";

const session = (admin: AdminUserDocument) => ({
  token: signAdminToken(String(admin._id), admin.tokenVersion || 0),
  admin: toAdminDto(admin),
  permissions: permissionsFor(admin.role),
});

const actorFrom = (admin: AdminUserDocument, ip?: string, userAgent?: string): AdminActor => ({
  id: String(admin._id),
  email: admin.email,
  name: admin.name,
  role: admin.role,
  ip,
  userAgent,
});

/** Finds the admin a one-time link belongs to, or explains why it no longer works. */
async function adminForToken(kind: "invite" | "reset", token: string) {
  const hash = hashOneTimeToken(token);
  const admin =
    kind === "invite"
      ? await AdminUser.findOne({ inviteTokenHash: hash }).select("+inviteTokenHash")
      : await AdminUser.findOne({ resetTokenHash: hash }).select("+resetTokenHash");
  const expiresAt = kind === "invite" ? admin?.inviteExpiresAt : admin?.resetExpiresAt;
  if (!admin || admin.status === "disabled") {
    throw HttpError.gone("This link has already been used or is no longer valid. Ask for a new one.", undefined, "ADMIN_LINK_INVALID");
  }
  if (!expiresAt || expiresAt.getTime() < Date.now()) {
    throw HttpError.gone("This link has expired. Ask for a new one.", undefined, "ADMIN_LINK_EXPIRED");
  }
  return admin;
}

export const adminAuthService = {
  async login(email: string, password: string, ip: string, userAgent?: string) {
    const emailKey = `admin:login:fail:${email}`;
    const ipKey = `admin:login:fail-ip:${ip}`;
    const tooMany = "Too many sign-in attempts. Wait a few minutes or reset your password.";
    await assertUnderLimit(emailKey, adminConfig.loginMaxFailures, tooMany);
    await assertUnderLimit(ipKey, IP_MAX_FAILURES, tooMany);

    const admin = await AdminUser.findOne({ email }).select("+passwordHash");
    const valid = Boolean(admin?.passwordHash) && (await PasswordUtil.compare(password, String(admin?.passwordHash)));
    if (!admin || !valid) {
      await recordHit(emailKey, adminConfig.loginFailureWindowSeconds);
      await recordHit(ipKey, adminConfig.loginFailureWindowSeconds);
      // Same answer for "no such admin" and "wrong password": nobody can probe for team emails.
      throw HttpError.unauthorized("Email or password is incorrect.", undefined, "ADMIN_INVALID_CREDENTIALS");
    }
    if (admin.status === "disabled") {
      throw HttpError.forbidden("This account is switched off. Ask a super admin.", undefined, "ADMIN_DISABLED");
    }
    if (admin.status !== "active") {
      throw HttpError.forbidden("Finish setting up your account from the invite email first.", undefined, "ADMIN_NOT_ACTIVATED");
    }

    await clearHits(emailKey);
    admin.lastLoginAt = new Date();
    admin.lastLoginIp = ip;
    await admin.save();
    await audit(actorFrom(admin, ip, userAgent), { action: "auth.login", targetType: "admin", targetId: String(admin._id), targetLabel: admin.email, summary: "Signed in" });
    return session(admin);
  },

  async me(adminId: string) {
    const admin = await AdminUser.findById(adminId);
    if (!admin) throw HttpError.unauthorized("Sign in again.", undefined, "ADMIN_UNAUTHORIZED");
    return { admin: toAdminDto(admin), permissions: permissionsFor(admin.role) };
  },

  async updateMe(actor: AdminActor, input: { name?: string; phone?: string; jobTitle?: string }) {
    const admin = await AdminUser.findById(actor.id);
    if (!admin) throw HttpError.unauthorized("Sign in again.", undefined, "ADMIN_UNAUTHORIZED");
    const before = { name: admin.name, phone: admin.phone, jobTitle: admin.jobTitle };
    if (input.name !== undefined) admin.name = input.name;
    if (input.phone !== undefined) admin.phone = input.phone;
    if (input.jobTitle !== undefined) admin.jobTitle = input.jobTitle;
    await admin.save();
    await audit(actor, {
      action: "auth.profile.update",
      targetType: "admin",
      targetId: actor.id,
      targetLabel: admin.email,
      summary: "Updated own profile",
      before,
      after: { name: admin.name, phone: admin.phone, jobTitle: admin.jobTitle },
    });
    return { admin: toAdminDto(admin), permissions: permissionsFor(admin.role) };
  },

  async changePassword(actor: AdminActor, currentPassword: string, newPassword: string) {
    const admin = await AdminUser.findById(actor.id).select("+passwordHash");
    if (!admin?.passwordHash || !(await PasswordUtil.compare(currentPassword, admin.passwordHash))) {
      throw HttpError.badRequest("Your current password is incorrect.", [{ field: "currentPassword", message: "Your current password is incorrect." }], "ADMIN_WRONG_PASSWORD");
    }
    admin.passwordHash = await PasswordUtil.hash(newPassword);
    admin.passwordChangedAt = new Date();
    admin.tokenVersion = (admin.tokenVersion || 0) + 1; // signs out every other device
    await admin.save();
    await audit(actor, { action: "auth.password.change", targetType: "admin", targetId: actor.id, targetLabel: admin.email, summary: "Changed password (other sessions signed out)" });
    return session(admin);
  },

  async signOutEverywhere(actor: AdminActor) {
    await AdminUser.updateOne({ _id: actor.id }, { $inc: { tokenVersion: 1 } });
    await audit(actor, { action: "auth.signout.all", targetType: "admin", targetId: actor.id, targetLabel: actor.email, summary: "Signed out on every device" });
  },

  async inspectInvite(token: string) {
    const admin = await adminForToken("invite", token);
    return { email: admin.email, name: admin.name, role: admin.role };
  },

  async acceptInvite(token: string, password: string, name: string | undefined, ip: string, userAgent?: string) {
    const admin = await adminForToken("invite", token);
    admin.passwordHash = await PasswordUtil.hash(password);
    if (name) admin.name = name;
    admin.status = "active";
    admin.inviteTokenHash = null;
    admin.inviteExpiresAt = null;
    admin.passwordChangedAt = new Date();
    admin.lastLoginAt = new Date();
    admin.lastLoginIp = ip;
    await admin.save();
    await audit(actorFrom(admin, ip, userAgent), { action: "auth.invite.accept", targetType: "admin", targetId: String(admin._id), targetLabel: admin.email, summary: "Accepted invite and set a password" });
    return session(admin);
  },

  /** Always answers the same way, whether or not the email belongs to an admin. */
  async forgotPassword(email: string, ip: string) {
    const key = `admin:reset:ip:${ip}`;
    await assertUnderLimit(key, 10, "Too many reset requests. Try again later.");
    await recordHit(key, 3600);

    const admin = await AdminUser.findOne({ email, status: "active" });
    if (!admin) return { sent: true };
    const token = newOneTimeToken();
    admin.resetTokenHash = hashOneTimeToken(token);
    admin.resetExpiresAt = new Date(Date.now() + adminConfig.resetTtlMinutes * 60_000);
    await admin.save();
    const mail = await sendAdminPasswordReset({ name: admin.name, email: admin.email }, token);
    if (!mail.status) logger.warn("Admin reset email not sent", { adminId: String(admin._id), error: mail.error });
    await audit(actorFrom(admin, ip), { action: "auth.password.forgot", targetType: "admin", targetId: String(admin._id), targetLabel: admin.email, summary: "Asked for a password reset link" });
    // Local development without SES: hand the link back so the flow can be tested.
    return !isProduction() && !mail.status ? { sent: true, devLink: mail.link } : { sent: true };
  },

  async resetPassword(token: string, password: string, ip: string, userAgent?: string) {
    const admin = await adminForToken("reset", token);
    if (admin.status !== "active") throw HttpError.gone("This link is no longer valid.", undefined, "ADMIN_LINK_INVALID");
    admin.passwordHash = await PasswordUtil.hash(password);
    admin.resetTokenHash = null;
    admin.resetExpiresAt = null;
    admin.passwordChangedAt = new Date();
    admin.tokenVersion = (admin.tokenVersion || 0) + 1;
    admin.lastLoginAt = new Date();
    admin.lastLoginIp = ip;
    await admin.save();
    await clearHits(`admin:login:fail:${admin.email}`);
    await audit(actorFrom(admin, ip, userAgent), { action: "auth.password.reset", targetType: "admin", targetId: String(admin._id), targetLabel: admin.email, summary: "Reset password from the email link" });
    return session(admin);
  },
};
