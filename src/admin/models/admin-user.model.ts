import { Schema, model, type Document, type Types } from "mongoose";

import { ADMIN_ROLES, type AdminRole } from "../core/admin-permissions.js";

// Kyra team members who sign in to the admin dashboard. A separate collection from client users
// (`users`): a client account can never become an admin, and an admin can't sign in to the CRM
// with these credentials.
//
// status: invited (link sent, no password yet) → active → disabled (kept for the audit trail).

export type AdminStatus = "invited" | "active" | "disabled";

export interface AdminUserDocument extends Document {
  _id: Types.ObjectId;
  name: string;
  email: string;
  phone: string;
  jobTitle: string;
  role: AdminRole;
  status: AdminStatus;
  passwordHash?: string;
  /** Bumped to end every session of this admin (password change, role change, disable). */
  tokenVersion: number;
  inviteTokenHash?: string | null;
  inviteExpiresAt?: Date | null;
  invitedBy?: Types.ObjectId | null;
  invitedAt?: Date | null;
  resetTokenHash?: string | null;
  resetExpiresAt?: Date | null;
  lastLoginAt?: Date | null;
  lastLoginIp?: string;
  passwordChangedAt?: Date | null;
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
    passwordHash: { type: String, select: false },
    tokenVersion: { type: Number, default: 0 },
    inviteTokenHash: { type: String, default: null, select: false, index: { sparse: true } },
    inviteExpiresAt: { type: Date, default: null },
    invitedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    invitedAt: { type: Date, default: null },
    resetTokenHash: { type: String, default: null, select: false, index: { sparse: true } },
    resetExpiresAt: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    lastLoginIp: { type: String, default: "" },
    passwordChangedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

export const AdminUser = model<AdminUserDocument>("AdminUser", adminUserSchema);

/** What the API returns for an admin: never the password or token hashes. */
export const toAdminDto = (admin: AdminUserDocument) => ({
  id: String(admin._id),
  name: admin.name,
  email: admin.email,
  phone: admin.phone || "",
  jobTitle: admin.jobTitle || "",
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
