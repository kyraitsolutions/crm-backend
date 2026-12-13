import { Types } from "mongoose";

import { config } from "../config/index.js";
import { AccountModel } from "../models/accounts.model.js";
import { Organization } from "../models/organization.model.js";
import { OrganizationMember } from "../models/organizationMember.model.js";
import { RoleModel } from "../models/role.model.js";
import { UserAccount } from "../models/user.accounts.model.js";
import { UserModel } from "../models/user.model.js";
import { UserProfileModel } from "../models/userProfile.model.js";
import { HttpError } from "../utils/http.error.js";
import { JwtUtil } from "../utils/jwt.util.js";
import { issueResetToken } from "../utils/reset-token.util.js";

// Team invitations (Figma N1 "Accept team invitation").
// The email carries FRONTEND_URL/invite#token=… (fragment: never sent to a server or in a Referer).
// The token is a signed JWT naming the membership; whether it was accepted lives on the membership,
// so a link stops working once answered, and a removed member's link finds nothing.

export const INVITE_PURPOSE = "team_invite";
export const INVITE_TTL = "10080m"; // 7 days

export type TInviteStatus = "PENDING" | "ACCEPTED" | "DECLINED";
export type TInvitation = {
  email: string;
  inviterName: string | null;
  workspaceName: string;
  roleName: string | null;
  status: TInviteStatus;
};

type InvitePayload = { email: string; purpose: string; mid?: string };

export const issueInviteToken = (memberId: string, email: string) =>
  JwtUtil.shortLivedToken({ email, purpose: INVITE_PURPOSE, mid: memberId } as InvitePayload, INVITE_TTL);

export const buildInviteUrl = (token: string) => {
  const base = String(config.url.frontendUrl || "").replace(/\/$/, "");
  return base ? `${base}/invite#token=${encodeURIComponent(token)}` : "";
};

const invalid = () => HttpError.notFound("This invitation link isn't valid.", undefined, "INVITE_INVALID");

/** Token → its payload, or a readable error (expired / not valid). */
export function readInviteToken(token: unknown): { memberId: string; email: string } {
  const raw = typeof token === "string" ? token.trim() : "";
  if (!raw || raw.length > 2048) throw invalid();
  let payload: InvitePayload;
  try {
    payload = JwtUtil.verify(raw) as unknown as InvitePayload;
  } catch (error) {
    if ((error as Error)?.name === "TokenExpiredError") {
      throw HttpError.gone("This invitation has expired. Ask the person who invited you to send a new one.", undefined, "INVITE_EXPIRED");
    }
    throw invalid();
  }
  if (payload?.purpose !== INVITE_PURPOSE || !payload.mid || !Types.ObjectId.isValid(payload.mid) || !payload.email) throw invalid();
  return { memberId: payload.mid, email: String(payload.email).toLowerCase() };
}

const fullName = (p?: { firstName?: string; lastName?: string } | null) => [p?.firstName, p?.lastName].filter(Boolean).join(" ").trim() || null;

export class InvitationService {
  private async load(token: unknown) {
    const { memberId, email } = readInviteToken(token);
    const member = await OrganizationMember.findById(memberId).lean<{
      _id: Types.ObjectId;
      userId: Types.ObjectId;
      organizationId: Types.ObjectId;
      roleId?: Types.ObjectId;
      invitedBy?: Types.ObjectId;
      inviteStatus?: TInviteStatus;
    } | null>();
    if (!member) throw invalid();
    const user = await UserModel.findById(member.userId).lean<{ _id: Types.ObjectId; email: string; password?: string } | null>();
    // The link belongs to this person only: a re-used email or a deleted user finds nothing.
    if (!user || String(user.email).toLowerCase() !== email) throw invalid();
    return { member, user };
  }

  /** What the invitation page shows: who invited you, to which workspace, as which role. */
  async check(token: unknown): Promise<TInvitation> {
    const { member, user } = await this.load(token);
    const [inviter, role, org, assignment] = await Promise.all([
      member.invitedBy && String(member.invitedBy) !== String(member.userId)
        ? UserProfileModel.findOne({ userId: member.invitedBy }).select({ firstName: 1, lastName: 1 }).lean<{ firstName?: string; lastName?: string } | null>()
        : null,
      member.roleId ? RoleModel.findById(member.roleId).select({ name: 1 }).lean<{ name?: string } | null>() : null,
      Organization.findById(member.organizationId).select({ name: 1 }).lean<{ name?: string } | null>(),
      UserAccount.findOne({ userId: member.userId, organizationId: member.organizationId }).sort({ createdAt: 1 }).select({ accountId: 1 }).lean<{ accountId?: Types.ObjectId } | null>(),
    ]);
    const account = assignment?.accountId ? await AccountModel.findById(assignment.accountId).select({ accountName: 1 }).lean<{ accountName?: string } | null>() : null;

    return {
      email: user.email,
      inviterName: fullName(inviter),
      workspaceName: account?.accountName || org?.name || "Kyra",
      roleName: role?.name ?? null,
      // Members from before invitations existed have no status: they're in already.
      status: member.inviteStatus ?? "ACCEPTED",
    };
  }

  /**
   * Accept: the membership becomes active. Someone who has never set a password gets a one-time
   * link to set one (the same page as "reset password"), valid 60 minutes.
   */
  async accept(token: unknown): Promise<{ email: string; needsPassword: boolean; setPasswordToken?: string }> {
    const { member, user } = await this.load(token);
    if (member.inviteStatus === "DECLINED") {
      throw HttpError.conflict("You declined this invitation. Ask for a new one to join.", undefined, "INVITE_DECLINED");
    }
    if (member.inviteStatus !== "ACCEPTED" && member.inviteStatus !== undefined) {
      await OrganizationMember.updateOne({ _id: member._id, inviteStatus: "PENDING" }, { $set: { inviteStatus: "ACCEPTED", isActive: true, inviteRespondedAt: new Date() } });
    }
    const needsPassword = !user.password;
    return {
      email: user.email,
      needsPassword,
      ...(needsPassword ? { setPasswordToken: issueResetToken({ email: user.email, password: user.password }, "60m") } : {}),
    };
  }

  /** Decline: the membership is switched off and its workspace assignments removed. */
  async decline(token: unknown): Promise<{ declined: true }> {
    const { member } = await this.load(token);
    if (member.inviteStatus === "ACCEPTED" || member.inviteStatus === undefined) {
      throw HttpError.conflict("This invitation was already accepted.", undefined, "INVITE_ACCEPTED");
    }
    if (member.inviteStatus === "PENDING") {
      await OrganizationMember.updateOne({ _id: member._id }, { $set: { inviteStatus: "DECLINED", isActive: false, inviteRespondedAt: new Date() } });
      await UserAccount.deleteMany({ userId: member.userId, organizationId: member.organizationId });
    }
    return { declined: true };
  }
}

export const invitationService = new InvitationService();
