import { Schema, model, type Document, type Types } from "mongoose";

import { ADMIN_ROLES, type AdminRole } from "../core/admin-permissions.js";

// Kyra team members who sign in to the admin dashboard. A separate collection from client users
// (`users`): a client account can never become an admin.
//
// Sign-in: Google, or email + password. A super admin adds someone's Kyra email; their first
// Google sign-in with that email activates the account and ties it to that Google account. Any
// active admin can then also set a password (Profile), or get one from `admin:bootstrap`.
//
// status: invited (added, hasn't signed in yet) → active → disabled (kept for the audit trail).

export type AdminStatus = "invited" | "active" | "disabled";

export interface AdminUserDocument extends Document {
  _id: Types.ObjectId;
  name: string;
  email: string;
  phone: string;
  jobTitle: string;
  role: AdminRole;
  status: AdminStatus;
  /** Google account ID ("sub"), set on the first Google sign-in. */
  googleId?: string;
  avatarUrl: string;
  /** bcrypt hash; never selected unless asked for. Absent = Google sign-in only. */
  passwordHash?: string;
  passwordChangedAt?: Date | null;
  resetTokenHash?: string | null;
  resetExpiresAt?: Date | null;
  /** Bumped to end every session of this admin (password change, role change, disable, sign out everywhere). */
  tokenVersion: number;
  inviteExpiresAt?: Date | null;
  invitedBy?: Types.ObjectId | null;
  invitedAt?: Date | null;
  lastLoginAt?: Date | null;
  lastLoginIp?: string;
  createdAt: Date;
  updatedAt: Date;
}

const adminUserSchema = new Schema<AdminUserDocument>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    phone: { type: String, default: "" },
    jobTitle: { type: String, default: "" },
    role: { type: String, enum: ADMIN_ROLES, default: "SUPPORT", index: true },
    status: { type: String, enum: ["invited", "active", "disabled"], default: "invited", index: true },
    // No default: absent until the first sign-in, so the sparse unique index skips it.
    googleId: { type: String, index: { unique: true, sparse: true } },
    avatarUrl: { type: String, default: "" },
    passwordHash: { type: String, select: false },
    passwordChangedAt: { type: Date, default: null },
    resetTokenHash: { type: String, default: null, select: false, index: { sparse: true } },
    resetExpiresAt: { type: Date, default: null },
    tokenVersion: { type: Number, default: 0 },
    inviteExpiresAt: { type: Date, default: null },
    invitedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    invitedAt: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    lastLoginIp: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false },
);

export const AdminUser = model<AdminUserDocument>("AdminUser", adminUserSchema);

/** What the API returns for an admin (never the Google account ID or password hash). */
export const toAdminDto = (admin: AdminUserDocument) => ({
  id: String(admin._id),
  name: admin.name,
  email: admin.email,
  phone: admin.phone || "",
  jobTitle: admin.jobTitle || "",
  avatarUrl: admin.avatarUrl || "",
  /** Can also sign in with email + password. */
  hasPassword: Boolean(admin.passwordChangedAt),
  role: admin.role,
  status: admin.status,
  isActive: admin.status === "active",
  invitedAt: admin.invitedAt || null,
  inviteExpiresAt: admin.status === "invited" ? admin.inviteExpiresAt || null : null,
  lastLoginAt: admin.lastLoginAt || null,
  createdAt: admin.createdAt,
  updatedAt: admin.updatedAt,
});

export type AdminDto = ReturnType<typeof toAdminDto>;
