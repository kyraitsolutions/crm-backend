import { HttpError } from "../utils/http.error.js";

export class TeamMemberDto {
  id: string;
  userId: string;
  roleId: string;
  firstName: string;
  lastName?: string;
  email: string;
  isActive: boolean;
  createdAt: string;
  accountIds: string[];

  constructor(data: any) {
    this.id = data.userId; // or orgMemberId if you have
    this.userId = data.userId;
    this.roleId = data.roleId || data.role;
    this.firstName = data.userprofile?.firstName || "";
    this.lastName = data.userprofile?.lastName || "";
    this.email = data.email;
    this.isActive = data.isActive;
    this.createdAt =
      data.createdAt?.toISOString?.() || new Date().toISOString();
    this.accountIds = data.accountIds || [];
  }
}

export class CreateTeamMemberDto {
  firstName: string;
  lastName?: string;
  email: string;
  roleId?: string;
  accounts?: {
    accountId: string;
    roleId: string;
  }[];

  constructor(data: {
    firstName: string;
    email: string;
    lastName?: string;
    roleId?: string;
    accounts: {
      accountId: string;
      roleId: string;
    }[];
  }) {
    // HttpError (400), not Error (500): these are caller mistakes.
    const ALLOWED_FIELDS = ["firstName", "lastName", "email", "roleId", "accounts"];
    const unknownFields = Object.keys(data ?? {}).filter((key) => !ALLOWED_FIELDS.includes(key));
    if (unknownFields.length) {
      throw HttpError.badRequest(`Unknown fields: ${unknownFields.join(", ")}`, undefined, "TEAM_INVALID");
    }

    const email = String(data?.email ?? "").trim().toLowerCase();
    if (!email) throw HttpError.badRequest("Email is required", undefined, "TEAM_INVALID");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw HttpError.badRequest("Enter a valid email", undefined, "TEAM_INVALID");
    }
    const firstName = String(data?.firstName ?? "").trim();
    if (!firstName) throw HttpError.badRequest("First name is required", undefined, "TEAM_INVALID");

    if (!Array.isArray(data?.accounts)) {
      throw HttpError.badRequest("Accounts must be an array", undefined, "TEAM_INVALID");
    }
    if (!data.accounts.length || data.accounts.some((acc) => !acc?.accountId || !acc?.roleId)) {
      throw HttpError.badRequest("Accounts are required with accountId and roleId", undefined, "TEAM_INVALID");
    }

    this.firstName = firstName.slice(0, 60);
    this.lastName = String(data.lastName ?? "").trim().slice(0, 60) || undefined;
    this.email = email;
    this.roleId = data.roleId;
    this.accounts = data.accounts;
  }
}
