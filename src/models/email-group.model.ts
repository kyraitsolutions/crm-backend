import { Document, Schema, Types, model } from "mongoose";

/**
 * Email group: a named list of addresses for campaigns ("Christmas festival offer").
 * Members come from a spreadsheet upload, a Google Sheet link, pasted addresses or contacts.
 */

export const EMAIL_GROUP_SOURCE = {
  UPLOAD: "upload",
  SHEET: "google_sheet",
  CONTACTS: "contacts",
  PASTE: "paste",
} as const;
export type EmailGroupSource = (typeof EMAIL_GROUP_SOURCE)[keyof typeof EMAIL_GROUP_SOURCE];

const json = {
  timestamps: true,
  versionKey: false,
  toJSON: {
    transform(_: unknown, ret: Record<string, unknown>) {
      ret.id = ret._id;
      delete ret._id;
      return ret;
    },
  },
} as const;

export interface EmailGroup extends Document {
  organizationId: Types.ObjectId;
  accountId: Types.ObjectId;
  name: string;
  description?: string;
  color: string;
  memberCount: number;
  counts: { valid: number; risky: number; invalid: number; unknown: number; unchecked: number };
  /** Column names seen in uploads, kept so the export gives back the same columns. */
  columns: string[];
  sources: { type: EmailGroupSource; label: string; added: number; at: Date; url?: string }[];
  lastVerifiedAt?: Date;
  createdBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const groupSchema = new Schema<EmailGroup>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    color: { type: String, default: "rose" },
    memberCount: { type: Number, default: 0 },
    counts: {
      valid: { type: Number, default: 0 },
      risky: { type: Number, default: 0 },
      invalid: { type: Number, default: 0 },
      unknown: { type: Number, default: 0 },
      unchecked: { type: Number, default: 0 },
    },
    columns: { type: [String], default: [] },
    sources: {
      type: [{ type: { type: String }, label: String, added: Number, at: Date, url: String, _id: false }],
      default: [],
    },
    lastVerifiedAt: Date,
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  json,
);
groupSchema.index({ accountId: 1, name: 1 }, { unique: true, collation: { locale: "en", strength: 2 } });
groupSchema.index({ accountId: 1, updatedAt: -1 });

export const EmailGroupModel = model<EmailGroup>("EmailGroup", groupSchema);

export interface EmailGroupMember extends Document {
  organizationId: Types.ObjectId;
  accountId: Types.ObjectId;
  groupId: Types.ObjectId;
  email: string;
  /** The address as it was in the sheet, when cleaning or Punycode changed it (josé@…, compañía.es). */
  originalEmail?: string;
  name?: string;
  /** Every other column from the upload, as given (company, city…), for export and {{merge}} fields. */
  fields: Record<string, string>;
  source: EmailGroupSource;
  contactId?: Types.ObjectId;
  verification: { status: string; reason?: string; suggestion?: string; checkedAt?: Date };
  createdAt: Date;
  updatedAt: Date;
}

const memberSchema = new Schema<EmailGroupMember>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    groupId: { type: Schema.Types.ObjectId, ref: "EmailGroup", required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    originalEmail: { type: String },
    name: { type: String, default: "" },
    fields: { type: Schema.Types.Mixed, default: {} },
    source: { type: String, default: EMAIL_GROUP_SOURCE.UPLOAD },
    contactId: { type: Schema.Types.ObjectId, ref: "Contact" },
    verification: {
      status: { type: String, default: "unchecked" },
      reason: String,
      suggestion: String,
      checkedAt: Date,
    },
  },
  json,
);
memberSchema.index({ groupId: 1, email: 1 }, { unique: true });
memberSchema.index({ groupId: 1, "verification.status": 1 });
memberSchema.index({ accountId: 1, email: 1 });

export const EmailGroupMemberModel = model<EmailGroupMember>("EmailGroupMember", memberSchema);

/**
 * What we've learnt about an address from sending to it, per organisation:
 * soft bounces in a row, the last hard bounce, the last delivery.
 */
export interface EmailHealth extends Document {
  organizationId: Types.ObjectId;
  email: string;
  softBounces: number;
  hardBounce: boolean;
  lastBounceAt?: Date;
  lastBounceLabel?: string;
  lastBounceSmtp?: string;
  lastDeliveredAt?: Date;
}

const healthSchema = new Schema<EmailHealth>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    softBounces: { type: Number, default: 0 },
    hardBounce: { type: Boolean, default: false },
    lastBounceAt: Date,
    lastBounceLabel: String,
    lastBounceSmtp: String,
    lastDeliveredAt: Date,
  },
  { timestamps: true, versionKey: false },
);
healthSchema.index({ organizationId: 1, email: 1 }, { unique: true });

export const EmailHealthModel = model<EmailHealth>("EmailHealth", healthSchema);
