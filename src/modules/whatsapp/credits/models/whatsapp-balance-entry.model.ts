import { Schema, Types, model } from "mongoose";

/**
 * What a workspace tells Kyra about its WhatsApp money with Meta: a top-up it paid, or the
 * balance it read in Meta's Billing Hub (which re-syncs the figure). Meta offers no API for the
 * balance itself, so these entries plus Meta's spend give "balance left".
 */
export interface WhatsAppBalanceEntry {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  accountId: Types.ObjectId;
  kind: "topup" | "balance";
  amount: number;
  currency: string;
  at: Date;
  note: string;
  createdBy: Types.ObjectId | null;
  createdByName: string;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<WhatsAppBalanceEntry>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    kind: { type: String, enum: ["topup", "balance"], required: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, uppercase: true, trim: true, maxlength: 3 },
    at: { type: Date, required: true },
    note: { type: String, default: "", trim: true, maxlength: 200 },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    createdByName: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false, collection: "whatsapp_balance_entries" },
);

// The page lists a workspace's entries newest first.
schema.index({ accountId: 1, at: -1 });

export const WhatsAppBalanceEntryModel = model<WhatsAppBalanceEntry>("WhatsAppBalanceEntry", schema);
