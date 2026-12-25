import { ENV } from "../../../constants/env.constants.js";
import { HttpError } from "../../../utils/http.error.js";
import logger from "../../../utils/logger.js";
import { PasswordUtil } from "../../../utils/password.util.js";
import { adminConfig, isAllowedAdminEmail } from "../../core/admin.config.js";
import { audit } from "../../core/admin-audit.js";
import { verifyGoogleCredential } from "../../core/admin-google.js";
import type { AdminActor } from "../../core/admin-http.js";
import { sendAdminPasswordReset } from "../../core/admin-mail.js";
import { permissionsFor } from "../../core/admin-permissions.js";
import { assertUnderLimit, clearHits, recordHit } from "../../core/admin-rate-limit.js";
import { hashOneTimeToken, newOneTimeToken, signAdminToken } from "../../core/admin-token.js";
import { AdminUser, toAdminDto, type AdminUserDocument } from "../../models/admin-user.model.js";

// Admin sign-in (Google, or email + password) and the admin's own account. There is no public
// sign-up: the first super admin is created with `npm run admin:bootstrap`, and everyone else is
// added from Team. Being on the team is what grants access; Google or the password only proves
// who is signing in. A new member joins with Google first; a password can be added afterwards.

const IP_MAX_FAILURES = 30;
const isProduction = () => (ENV.APP.NODE_ENV || "").toLowerCase() === "production";

const session = (admin: AdminUserDocument, remember = false) => ({
  token: signAdminToken(String(admin._id), admin.tokenVersion || 0, remember),
  /** How long the browser should keep the session cookie. */
  expiresInDays: remember ? adminConfig.rememberDays : 1,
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

/** Finds the admin a reset link belongs to, or explains why it no longer works. */
async function adminForResetToken(token: string) {
  const admin = await AdminUser.findOne({ resetTokenHash: hashOneTimeToken(token) }).select("+resetTokenHash");
  if (!admin || admin.status !== "active") {
    throw HttpError.gone("This link has already been used or is no longer valid. Ask for a new one.", undefined, "ADMIN_LINK_INVALID");
  }
  if (!admin.resetExpiresAt || admin.resetExpiresAt.getTime() < Date.now()) {
    throw HttpError.gone("This link has expired. Ask for a new one.", undefined, "ADMIN_LINK_EXPIRED");
  }
  return admin;
}

export const adminAuthService = {
  /** Public: what the sign-in page needs (the Google button's client ID). */
  config() {
    return { googleClientId: adminConfig.googleClientId, allowedEmailDomains: adminConfig.allowedEmailDomains, passwordSignIn: true };
  },

  async login(email: string, password: string, ip: string, userAgent?: string, remember = false) {
    const emailKey = `admin:login:fail:${email}`;
    const ipKey = `admin:login:fail-ip:${ip}`;
    const tooMany = "Too many sign-in attempts. Wait a few minutes, reset your password, or sign in with Google.";
    await assertUnderLimit(emailKey, adminConfig.loginMaxFailures, tooMany);
    await assertUnderLimit(ipKey, IP_MAX_FAILURES, tooMany);

    const admin = await AdminUser.findOne({ email }).select("+passwordHash");
    const valid = Boolean(admin?.passwordHash) && (await PasswordUtil.compare(password, String(admin?.passwordHash)));
    if (!admin || !valid) {
      await recordHit(emailKey, adminConfig.loginFailureWindowSeconds);
      await recordHit(ipKey, adminConfig.loginFailureWindowSeconds);
      // Same answer for "no such admin", "no password set" and "wrong password": nobody can probe
      // for team emails.
      throw HttpError.unauthorized("Email or password is incorrect.", undefined, "ADMIN_INVALID_CREDENTIALS");
    }
    if (admin.status === "disabled") {
      throw HttpError.forbidden("This account is switched off. Ask a super admin.", undefined, "ADMIN_DISABLED");
    }
    if (admin.status !== "active") {
      throw HttpError.forbidden("Join the team with Google first (use the button above).", undefined, "ADMIN_NOT_ACTIVATED");
    }

    await clearHits(emailKey);
    admin.lastLoginAt = new Date();
    admin.lastLoginIp = ip;
    await admin.save();
    await audit(actorFrom(admin, ip, userAgent), { action: "auth.login", targetType: "admin", targetId: String(admin._id), targetLabel: admin.email, summary: "Signed in with password" });
    return session(admin, remember);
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
    const admin = await adminForResetToken(token);
    admin.passwordHash = await PasswordUtil.hash(password);
    admin.resetTokenHash = null;
    admin.resetExpiresAt = null;
    admin.passwordChangedAt = new Date();
    admin.tokenVersion = (admin.tokenVersion || 0) + 1; // ends every older session
    admin.lastLoginAt = new Date();
    admin.lastLoginIp = ip;
    await admin.save();
    await clearHits(`admin:login:fail:${admin.email}`);
    await audit(actorFrom(admin, ip, userAgent), { action: "auth.password.reset", targetType: "admin", targetId: String(admin._id), targetLabel: admin.email, summary: "Reset password from the email link" });
    return session(admin);
  },

  async signInWithGoogle(credential: string, ip: string, userAgent?: string, remember = false) {
    const ipKey = `admin:login:fail-ip:${ip}`;
    await assertUnderLimit(ipKey, IP_MAX_FAILURES, "Too many sign-in attempts. Wait a few minutes and try again.");
    const refuse = async (error: HttpError) => {
      await recordHit(ipKey, adminConfig.loginFailureWindowSeconds);
      return error;
    };

    let identity;
    try {
      identity = await verifyGoogleCredential(credential);
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 503) throw error;
      throw await refuse(error instanceof HttpError ? error : HttpError.unauthorized("Google couldn't confirm this sign-in. Try again.", undefined, "ADMIN_GOOGLE_INVALID"));
    }
    const { email } = identity;
    if (!identity.emailVerified) {
      throw await refuse(HttpError.forbidden("Google hasn't verified this account's email.", undefined, "ADMIN_GOOGLE_UNVERIFIED"));
    }
    if (!isAllowedAdminEmail(email)) {
      const domains = adminConfig.allowedEmailDomains.map((d) => `@${d}`).join(" or ");
      throw await refuse(HttpError.forbidden(`Use your Kyra Google account (${domains}). ${email} can't sign in here.`, undefined, "ADMIN_EMAIL_NOT_ALLOWED"));
    }

    const admin = await AdminUser.findOne({ email });
    if (!admin) {
      throw await refuse(HttpError.forbidden(`${email} isn't on the Kyra team yet. Ask a super admin to add you.`, undefined, "ADMIN_NOT_INVITED"));
    }
    if (admin.googleId && admin.googleId !== identity.googleId) {
      // The email now belongs to a different Google account (e.g. it was deleted and re-created).
      throw await refuse(HttpError.forbidden("This email is tied to a different Google account. Ask a super admin to check your access.", undefined, "ADMIN_GOOGLE_MISMATCH"));
    }
    if (admin.status === "disabled") {
      throw HttpError.forbidden("This account is switched off. Ask a super admin.", undefined, "ADMIN_DISABLED");
    }
    const joining = admin.status === "invited";
    if (joining && (!admin.inviteExpiresAt || admin.inviteExpiresAt.getTime() < Date.now())) {
      throw HttpError.gone("Your invite has expired. Ask a super admin to send it again.", undefined, "ADMIN_INVITE_EXPIRED");
    }

    admin.googleId = identity.googleId;
    if (identity.picture) admin.avatarUrl = identity.picture;
    if (joining) {
      admin.status = "active";
      admin.inviteExpiresAt = null;
    }
    admin.lastLoginAt = new Date();
    admin.lastLoginIp = ip;
    await admin.save();
    await audit(actorFrom(admin, ip, userAgent), {
      action: joining ? "auth.invite.accept" : "auth.login",
      targetType: "admin",
      targetId: String(admin._id),
      targetLabel: admin.email,
      summary: joining ? "Joined the team (first Google sign-in)" : "Signed in with Google",
    });
    return session(admin, remember);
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

  /** Sets a first password (no current one needed) or changes it (current one required). */
  async setPassword(actor: AdminActor, currentPassword: string | undefined, newPassword: string) {
    const admin = await AdminUser.findById(actor.id).select("+passwordHash");
    if (!admin) throw HttpError.unauthorized("Sign in again.", undefined, "ADMIN_UNAUTHORIZED");
    const changing = Boolean(admin.passwordHash);
    if (changing && !(currentPassword && (await PasswordUtil.compare(currentPassword, String(admin.passwordHash))))) {
      const message = currentPassword ? "Your current password is incorrect." : "Enter your current password.";
      throw HttpError.badRequest(message, [{ field: "currentPassword", message }], "ADMIN_WRONG_PASSWORD");
    }
    admin.passwordHash = await PasswordUtil.hash(newPassword);
    admin.passwordChangedAt = new Date();
    admin.resetTokenHash = null;
    admin.resetExpiresAt = null;
    admin.tokenVersion = (admin.tokenVersion || 0) + 1; // signs out every other device
    await admin.save();
    await audit(actor, {
      action: changing ? "auth.password.change" : "auth.password.set",
      targetType: "admin",
      targetId: actor.id,
      targetLabel: admin.email,
      summary: changing ? "Changed password (other sessions signed out)" : "Added a password (other sessions signed out)",
    });
    return session(admin);
  },

  async signOutEverywhere(actor: AdminActor) {
    await AdminUser.updateOne({ _id: actor.id }, { $inc: { tokenVersion: 1 } });
    await audit(actor, { action: "auth.signout.all", targetType: "admin", targetId: actor.id, targetLabel: actor.email, summary: "Signed out on every device" });
  },
};
