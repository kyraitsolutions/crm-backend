import { Schema, model, type Document } from "mongoose";

import { ADDON_TYPE, type AddonType } from "../billing.constants.js";

// Add-on catalog (Zoho "Addons"): things sold on top of a plan, e.g. an extra team seat at
// ₹299 a month that raises the teamMembers limit by 1, or a one-time setup fee.

export interface AddonDocument extends Document {
  code: string;
  name: string;
  description: string;
  type: AddonType;
  unitLabel: string;
  currency: string;
  /** Rupees per unit. Recurring: monthly / yearly. One-time: `oneTime`. */
  price: { monthly: number; yearly: number; oneTime: number };
  /** Each unit adds this much to the plan's limits, e.g. { teamMembers: 1 }. */
  limitIncrements: Record<string, number>;
  /** Features each unit switches on, e.g. ["WHATSAPP_AI_AGENT"]. */
  featureGrants: string[];
  isActive: boolean;
  /** Listed under "Paid add-ons" on the website's and the CRM's pricing cards. */
  showOnPricing: boolean;
  sortOrder: number;
  createdBy?: Schema.Types.ObjectId;
  updatedBy?: Schema.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const addonSchema = new Schema<AddonDocument>(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    type: { type: String, enum: Object.values(ADDON_TYPE), default: ADDON_TYPE.RECURRING },
    unitLabel: { type: String, default: "" },
    currency: { type: String, default: "INR" },
    price: {
      monthly: { type: Number, default: 0 },
      yearly: { type: Number, default: 0 },
      oneTime: { type: Number, default: 0 },
    },
    limitIncrements: { type: Schema.Types.Mixed, default: {} },
    featureGrants: { type: [String], default: [] },
    isActive: { type: Boolean, default: true, index: true },
    showOnPricing: { type: Boolean, default: false },
    sortOrder: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: "AdminUser" },
    updatedBy: { type: Schema.Types.ObjectId, ref: "AdminUser" },
  },
  { timestamps: true, versionKey: false, minimize: false },
);

export const BillingAddon = model<AddonDocument>("BillingAddon", addonSchema);
