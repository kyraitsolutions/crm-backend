import { Document, Schema, Types, model } from "mongoose";
import { RETARGET_SEGMENTS, WHATSAPP_CAMPAIGN_STATUS } from "../constants/broadcast.constant.js";
import { VARIABLE_SOURCES, type TCampaignVariable } from "../utils/campaign-template.util.js";

export interface WhatsAppCampaign extends Document {
  organizationId: Types.ObjectId;
  accountId: Types.ObjectId;
  name: string;
  templateId: Types.ObjectId;
  templateName: string;
  templateLanguage: string;
  templateCategory: string;
  status: string;
  audience: {
    mode: "contacts" | "filters" | "all" | "retarget";
    contactIds: string[];
    filters: Record<string, unknown>;
    /** mode "retarget": people from an earlier campaign (didn't read / failed / didn't reply). */
    retarget?: { campaignId: Types.ObjectId | string; segment: string };
  };
  /** Template variable → contact field or fixed value (see campaign-template.util). */
  variables: TCampaignVariable[];
  excludeOptedOut: boolean;
  timezone?: string;
  scheduledAt?: Date;
  queuedAt?: Date;
  startedAt?: Date;
  completedAt?: Date;
  pausedAt?: Date;
  canceledAt?: Date;
  resendOf?: Types.ObjectId;
  audienceCount: number;
  eligibleCount: number;
  excludedCount: number;
  totalRecipients: number;
  sentCount: number;
  deliveredCount: number;
  readCount: number;
  repliedCount: number;
  failedCount: number;
  optedOutCount: number;
  createdBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<WhatsAppCampaign>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    accountId: {
      type: Schema.Types.ObjectId,
      ref: "Account",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true },
    templateId: {
      type: Schema.Types.ObjectId,
      ref: "WhatsappTemplate",
      required: true,
    },
    templateName: { type: String, required: true },
    templateLanguage: { type: String, required: true },
    templateCategory: { type: String, required: true },
    status: {
      type: String,
      enum: Object.values(WHATSAPP_CAMPAIGN_STATUS),
      default: WHATSAPP_CAMPAIGN_STATUS.DRAFT,
      index: true,
    },
    audience: {
      mode: {
        type: String,
        enum: ["contacts", "filters", "all", "retarget"],
        default: "contacts",
      },
      contactIds: { type: [String], default: [] },
      filters: { type: Schema.Types.Mixed, default: {} },
      retarget: {
        type: new Schema(
          {
            campaignId: { type: Schema.Types.ObjectId, ref: "WhatsAppCampaign" },
            segment: { type: String, enum: RETARGET_SEGMENTS },
          },
          { _id: false },
        ),
        default: undefined,
      },
    },
    variables: {
      type: [
        new Schema(
          {
            key: { type: String, required: true },
            source: { type: String, enum: VARIABLE_SOURCES, required: true },
            value: String,
            fallback: String,
            filename: String,
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    excludeOptedOut: { type: Boolean, default: true },
    timezone: { type: String, default: "UTC" },
    scheduledAt: Date,
    queuedAt: Date,
    startedAt: Date,
    completedAt: Date,
    pausedAt: Date,
    canceledAt: Date,
    resendOf: { type: Schema.Types.ObjectId, ref: "WhatsAppCampaign" },
    audienceCount: { type: Number, default: 0 },
    eligibleCount: { type: Number, default: 0 },
    excludedCount: { type: Number, default: 0 },
    totalRecipients: { type: Number, default: 0 },
    sentCount: { type: Number, default: 0 },
    deliveredCount: { type: Number, default: 0 },
    readCount: { type: Number, default: 0 },
    repliedCount: { type: Number, default: 0 },
    failedCount: { type: Number, default: 0 },
    optedOutCount: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform(_, ret) {
        const row = ret as { id?: unknown; _id?: unknown; __v?: unknown };
        row.id = row._id;
        delete row._id;
        delete row.__v;
        return row;
      },
    },
  },
);

schema.index({ accountId: 1, status: 1, createdAt: -1 });
schema.index({ organizationId: 1, scheduledAt: 1, status: 1 });

export const WhatsAppCampaignModel = model<WhatsAppCampaign>(
  "WhatsAppCampaign",
  schema,
);
