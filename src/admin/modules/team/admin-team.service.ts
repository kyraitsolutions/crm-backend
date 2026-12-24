import { z } from "zod";

import { ENV } from "../../../constants/env.constants.js";
import { HttpError } from "../../../utils/http.error.js";
import { adminConfig, isAllowedAdminEmail } from "../../core/admin.config.js";
import { audit } from "../../core/admin-audit.js";
import { escapeRegex, pagination, type AdminActor } from "../../core/admin-http.js";
import { sendAdminInvite } from "../../core/admin-mail.js";
import type { AdminRole } from "../../core/admin-permissions.js";
import { hashOneTimeToken, newOneTimeToken } from "../../core/admin-token.js";
import { AdminUser, toAdminDto, type AdminUserDocument } from "../../models/admin-user.model.js";
import type { inviteSchema, teamListSchema, updateMemberSchema } from "./admin-team.dto.js";

// The Kyra team: invite members by email (only allowed company domains), pick their role, switch
// them off. Guard rails: nobody changes their own role or switches themselves off, and the last
// active super admin can't be demoted or disabled.

const isProduction = () => (ENV.APP.NODE_ENV || "").toLowerCase() === "production";

async function findMember(id: string) {
  const member = await AdminUser.findById(id);
  if (!member) throw HttpError.notFound("Team member not found.", undefined, "ADMIN_NOT_FOUND");
  return member;
}

async function assertNotLastSuperAdmin(member: AdminUserDocument) {
  if (member.role !== "SUPER_ADMIN" || member.status !== "active") return;
  const others = await AdminUser.countDocuments({ _id: { $ne: member._id }, role: "SUPER_ADMIN", status: "active" });
  if (others === 0) {
    throw HttpError.conflict("Keep at least one active super admin. Make someone else a super admin first.", undefined, "ADMIN_LAST_SUPER_ADMIN");
  }
}

async function issueInvite(member: AdminUserDocument, actor: AdminActor) {
  const token = newOneTimeToken();
  member.inviteTokenHash = hashOneTimeToken(token);
  member.inviteExpiresAt = new Date(Date.now() + adminConfig.inviteTtlHours * 3600_000);
  member.invitedAt = new Date();
  member.invitedBy = actor.id as any;
  await member.save();
  const mail = await sendAdminInvite({ name: member.name, email: member.email }, actor.name, member.role, token);
  return {
    emailSent: mail.status,
    // Without SES (local development) the link is returned so the invite can still be opened.
    ...(!mail.status && !isProduction() ? { devLink: mail.link } : {}),
  };
}

export const adminTeamService = {
  async list(query: z.output<typeof teamListSchema>) {
    const filter: Record<string, unknown> = {};
    if (query.role) filter.role = query.role;
    if (query.status) filter.status = query.status;
    if (query.search) {
      const rx = new RegExp(escapeRegex(query.search), "i");
      filter.$or = [{ name: rx }, { email: rx }];
    }
    const [docs, total] = await Promise.all([
      AdminUser.find(filter).sort({ status: 1, createdAt: 1 }).skip((query.page - 1) * query.limit).limit(query.limit),
      AdminUser.countDocuments(filter),
    ]);
    return { docs: docs.map(toAdminDto), pagination: pagination(query.page, query.limit, total, docs.length) };
  },

  async invite(actor: AdminActor, input: z.output<typeof inviteSchema>) {
    if (!isAllowedAdminEmail(input.email)) {
      throw HttpError.badRequest(
        `Only Kyra team emails can be invited (${adminConfig.allowedEmailDomains.map((d) => `@${d}`).join(", ")}).`,
        [{ field: "email", message: "Use a Kyra team email address." }],
        "ADMIN_EMAIL_DOMAIN",
      );
    }
    if (await AdminUser.exists({ email: input.email })) {
      throw HttpError.conflict("This person is already on the team.", [{ field: "email", message: "Already on the team." }], "ADMIN_EXISTS");
    }
    const member = new AdminUser({ name: input.name, email: input.email, role: input.role, jobTitle: input.jobTitle || "", status: "invited" });
    const delivery = await issueInvite(member, actor);
    await audit(actor, {
      action: "team.invite",
      targetType: "admin",
      targetId: String(member._id),
      targetLabel: member.email,
      summary: `Invited ${member.email} as ${member.role}`,
      after: { name: member.name, email: member.email, role: member.role },
    });
    return { doc: toAdminDto(member), ...delivery };
  },

  async resendInvite(actor: AdminActor, id: string) {
    const member = await findMember(id);
    if (member.status !== "invited") throw HttpError.conflict("This person has already joined.", undefined, "ADMIN_ALREADY_ACTIVE");
    const delivery = await issueInvite(member, actor);
    await audit(actor, { action: "team.invite.resend", targetType: "admin", targetId: id, targetLabel: member.email, summary: `Sent a new invite to ${member.email}` });
    return { doc: toAdminDto(member), ...delivery };
  },

  async update(actor: AdminActor, id: string, input: z.output<typeof updateMemberSchema>) {
    const member = await findMember(id);
    const self = String(member._id) === actor.id;
    if (self && (input.role !== undefined && input.role !== member.role)) {
      throw HttpError.forbidden("You can't change your own role.", undefined, "ADMIN_SELF_ROLE");
    }
    if (self && input.status === "disabled") throw HttpError.forbidden("You can't switch off your own account.", undefined, "ADMIN_SELF_DISABLE");
    if (input.status === "active" && member.status === "invited") {
      throw HttpError.conflict("They need to accept the invite first. Resend it if it expired.", undefined, "ADMIN_NOT_ACTIVATED");
    }
    const demoting = input.role !== undefined && input.role !== "SUPER_ADMIN";
    if (demoting || input.status === "disabled") await assertNotLastSuperAdmin(member);

    const before = { name: member.name, role: member.role, status: member.status, jobTitle: member.jobTitle, phone: member.phone };
    const endSessions = (input.role !== undefined && input.role !== member.role) || (input.status === "disabled" && member.status !== "disabled");
    if (input.name !== undefined) member.name = input.name;
    if (input.role !== undefined) member.role = input.role as AdminRole;
    if (input.jobTitle !== undefined) member.jobTitle = input.jobTitle;
    if (input.phone !== undefined) member.phone = input.phone;
    if (input.status !== undefined && member.status !== "invited") member.status = input.status;
    if (endSessions) member.tokenVersion = (member.tokenVersion || 0) + 1;
    await member.save();

    const after = { name: member.name, role: member.role, status: member.status, jobTitle: member.jobTitle, phone: member.phone };
    await audit(actor, { action: "team.update", targetType: "admin", targetId: id, targetLabel: member.email, summary: `Updated ${member.email}`, before, after });
    return { doc: toAdminDto(member) };
  },

  /** Only invites that were never accepted can be deleted; people who joined are switched off instead. */
  async remove(actor: AdminActor, id: string) {
    const member = await findMember(id);
    if (String(member._id) === actor.id) throw HttpError.forbidden("You can't remove yourself.", undefined, "ADMIN_SELF_DELETE");
    if (member.status !== "invited") {
      throw HttpError.conflict("People who joined can't be deleted (their actions stay in the audit log). Switch them off instead.", undefined, "ADMIN_DELETE_ACTIVE");
    }
    await member.deleteOne();
    await audit(actor, { action: "team.invite.cancel", targetType: "admin", targetId: id, targetLabel: member.email, summary: `Cancelled the invite for ${member.email}` });
    return { deleted: true };
  },
};
