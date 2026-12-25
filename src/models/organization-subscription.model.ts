import { Document, Schema, model, Types } from "mongoose";
import { SUBSCRIPTION_STATUS } from "../constants/subscription.constant.js";

export interface OrganizationSubscriptionDocument extends Document {
  organizationId: Types.ObjectId;
  planId: Types.ObjectId;
  planCode: string;
  status: string;
  trialStartAt?: Date;
  trialEndAt?: Date;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  cancelAtPeriodEnd: boolean;
  canceledAt?: Date;
  razorpayCustomerId?: string;
  razorpaySubscriptionId?: string;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  expirationPromptShownAt?: Date;
  expirationPromptDismissedAt?: Date;
  billingInterval?: "monthly" | "yearly";
  // Set from the Kyra admin dashboard (custom deals). Empty for self-serve checkout.
  /** Custom rate in rupees per billing interval; null = the plan's list price. */
  customPrice?: number | null;
  addonItems?: { addonId: string; code: string; name: string; quantity: number; unitPrice: number; type: string; limitIncrements?: Record<string, number>; featureGrants?: string[] }[];
  /** Per-client limits that win over the plan (-1 = unlimited), e.g. { teamMembers: 25 }. */
  limitOverrides?: Record<string, number>;
  featureOverrides?: Record<string, boolean>;
  managedBy?: "checkout" | "admin";
  adminNote?: string;
  /** While status is "paused": when, why (an admin pause, or the client was deleted) and the status to go back to. */
  pausedAt?: Date | null;
  holdReason?: "paused" | "deleted" | null;
  statusBeforePause?: string | null;
  /**
   * Free of charge, set from the Kyra admin: a test account or a complimentary plan (partner,
   * friend, promo). `until` null = no end date. Never invoiced and left out of revenue.
   */
  complimentary?: { kind: "test" | "complimentary"; reason?: string; until?: Date | null; grantedBy?: string; grantedAt?: Date } | null;
  createdAt: Date;
  updatedAt: Date;
}

const organizationSubscriptionSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      unique: true,
      index: true,
    },
    planId: {
      type: Schema.Types.ObjectId,
      ref: "Plan",
      required: true,
    },
    planCode: { type: String, required: true, index: true },
    status: {
      type: String,
      enum: Object.values(SUBSCRIPTION_STATUS),
      default: SUBSCRIPTION_STATUS.TRIALING,
      index: true,
    },
    trialStartAt: { type: Date },
    trialEndAt: { type: Date },
    currentPeriodStart: { type: Date, required: true },
    currentPeriodEnd: { type: Date, required: true },
    cancelAtPeriodEnd: { type: Boolean, default: false },
    canceledAt: { type: Date },
    razorpayCustomerId: { type: String },
    razorpaySubscriptionId: { type: String },
    razorpayOrderId: { type: String },
    razorpayPaymentId: { type: String },
    expirationPromptShownAt: { type: Date },
    expirationPromptDismissedAt: { type: Date },
    billingInterval: { type: String, enum: ["monthly", "yearly"] },
    customPrice: { type: Number, default: null },
    addonItems: {
      type: [
        {
          addonId: String,
          code: String,
          name: String,
          quantity: Number,
          unitPrice: Number,
          type: { type: String },
          limitIncrements: { type: Schema.Types.Mixed, default: {} },
          featureGrants: { type: [String], default: [] },
          _id: false,
        },
      ],
      default: undefined,
    },
    limitOverrides: { type: Schema.Types.Mixed, default: undefined },
    featureOverrides: { type: Schema.Types.Mixed, default: undefined },
    managedBy: { type: String, enum: ["checkout", "admin"] },
    adminNote: { type: String },
    pausedAt: { type: Date, default: undefined },
    holdReason: { type: String, enum: ["paused", "deleted", null], default: undefined },
    statusBeforePause: { type: String, default: undefined },
    complimentary: {
      type: {
        kind: { type: String, enum: ["test", "complimentary"], required: true },
        reason: { type: String },
        until: { type: Date, default: null },
        grantedBy: { type: String },
        grantedAt: { type: Date },
        _id: false,
      },
      default: undefined,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

export const OrganizationSubscription = model<OrganizationSubscriptionDocument>(
  "OrganizationSubscription",
  organizationSubscriptionSchema,
);
