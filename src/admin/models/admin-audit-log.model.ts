import { Schema, model, type Document, type Types } from "mongoose";

// Every change an admin makes (sign-ins, plan edits, a client's profile, invoices) is written here:
// who, what, on which record, and the before / after values. Shown in the dashboard's Audit log.

export interface AdminAuditLogDocument extends Document {
  adminId?: Types.ObjectId | null;
  adminEmail: string;
  adminName: string;
  action: string; // "plan.update", "client.profile.update", "invoice.send" …
  targetType: string; // "plan" | "client" | "invoice" | "admin" | "addon" | "coupon" | "subscription"
  targetId?: string;
  targetLabel?: string;
  organizationId?: Types.ObjectId | null;
  summary: string;
  changes?: { before?: Record<string, unknown>; after?: Record<string, unknown> } | null;
  ip?: string;
  userAgent?: string;
  createdAt: Date;
}

const adminAuditLogSchema = new Schema<AdminAuditLogDocument>(
  {
    adminId: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null, index: true },
    adminEmail: { type: String, default: "" },
    adminName: { type: String, default: "" },
    action: { type: String, required: true, index: true },
    targetType: { type: String, required: true, index: true },
    targetId: { type: String, index: true },
    targetLabel: { type: String },
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", default: null, index: true },
    summary: { type: String, default: "" },
    changes: { type: Schema.Types.Mixed, default: null },
    ip: { type: String },
    userAgent: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

adminAuditLogSchema.index({ createdAt: -1 });

export const AdminAuditLog = model<AdminAuditLogDocument>("AdminAuditLog", adminAuditLogSchema);
