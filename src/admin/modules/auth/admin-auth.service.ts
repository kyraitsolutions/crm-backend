import { HttpError } from "../../../utils/http.error.js";
import { adminConfig, isAllowedAdminEmail } from "../../core/admin.config.js";
import { audit } from "../../core/admin-audit.js";
import { verifyGoogleCredential } from "../../core/admin-google.js";
import type { AdminActor } from "../../core/admin-http.js";
import { permissionsFor } from "../../core/admin-permissions.js";
import { assertUnderLimit, recordHit } from "../../core/admin-rate-limit.js";
import { signAdminToken } from "../../core/admin-token.js";
import { AdminUser, toAdminDto, type AdminUserDocument } from "../../models/admin-user.model.js";

// Admin sign-in (Google only) and the admin's own account. There is no public sign-up: the first
// super admin is created with `npm run admin:bootstrap`, and everyone else is added from Team.
// Being on the team is what grants access; Google only proves who is signing in.

const IP_MAX_FAILURES = 30;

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

export const adminAuthService = {
  /** Public: what the sign-in page needs to show the Google button. */
  config() {
    return { googleClientId: adminConfig.googleClientIds[0] || null, allowedEmailDomains: adminConfig.allowedEmailDomains };
  },

  async signInWithGoogle(credential: string, ip: string, userAgent?: string) {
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

  async signOutEverywhere(actor: AdminActor) {
    await AdminUser.updateOne({ _id: actor.id }, { $inc: { tokenVersion: 1 } });
    await audit(actor, { action: "auth.signout.all", targetType: "admin", targetId: actor.id, targetLabel: actor.email, summary: "Signed out on every device" });
  },
};
