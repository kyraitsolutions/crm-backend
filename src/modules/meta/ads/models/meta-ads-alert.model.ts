import { Schema, Types, model } from "mongoose";

// Channels › Facebook › Ads › Budget alerts: one settings row per workspace, and a log that makes
// each alert go out once (per day for daily budgets and the spending limit, once per budget for
// lifetime budgets). Log rows expire after 40 days.

export const DEFAULT_ALERT_THRESHOLD = 20; // percent left

const MetaAdsAlertSettingsSchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true, unique: true },
    enabled: { type: Boolean, default: true },
    /** Alert when the ad account's spending limit has this percent or less left. */
    accountThresholdPercent: { type: Number, default: DEFAULT_ALERT_THRESHOLD, min: 5, max: 90 },
    /** Alert when a running campaign's (or ad set's) budget has this percent or less left. */
    campaignThresholdPercent: { type: Number, default: DEFAULT_ALERT_THRESHOLD, min: 5, max: 90 },
    /** Also alert when the ad account is disabled, has a payment problem or is under review. */
    accountIssues: { type: Boolean, default: true },
    lastCheckedAt: { type: Date, default: null },
    lastCheckError: { type: String, default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, versionKey: false },
);

export type TMetaAdsAlertSettings = {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  accountId: Types.ObjectId;
  enabled: boolean;
  accountThresholdPercent: number;
  campaignThresholdPercent: number;
  accountIssues: boolean;
  lastCheckedAt: Date | null;
  lastCheckError: string | null;
};

export const MetaAdsAlertSettingsModel = model("MetaAdsAlertSettings", MetaAdsAlertSettingsSchema);

const MetaAdsAlertLogSchema = new Schema(
  {
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    key: { type: String, required: true },
    kind: { type: String, enum: ["spend_cap", "campaign_budget", "adset_budget", "account_issue"], required: true },
    entityId: { type: String, default: null },
    entityName: { type: String, default: null },
    percentLeft: { type: Number, default: null },
    sentAt: { type: Date, default: Date.now },
  },
  { versionKey: false },
);

MetaAdsAlertLogSchema.index({ accountId: 1, key: 1 }, { unique: true });
MetaAdsAlertLogSchema.index({ sentAt: 1 }, { expireAfterSeconds: 40 * 24 * 3600 });
MetaAdsAlertLogSchema.index({ accountId: 1, sentAt: -1 });

export const MetaAdsAlertLogModel = model("MetaAdsAlertLog", MetaAdsAlertLogSchema);
