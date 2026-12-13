import { Document, Schema, Types, model } from "mongoose";
import { WHATSAPP_RECIPIENT_STATUS } from "../constants/broadcast.constant.js";

export interface WhatsAppCampaignRecipient extends Document {
  organizationId: Types.ObjectId;
  accountId: Types.ObjectId;
  campaignId: Types.ObjectId;
  contactId?: Types.ObjectId;
  phone: string;
  name?: string;
  status: string;
  providerMessageId?: string;
  idempotencyKey: string;
  error?: string;
  /** Meta's error code (or ours, e.g. TEMPLATE_PARAMS_MISSING), for grouping failure reasons. */
  errorCode?: string;
  queuedAt?: Date;
  sentAt?: Date;
  deliveredAt?: Date;
  readAt?: Date;
  failedAt?: Date;
  repliedAt?: Date;
  optedOutAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<WhatsAppCampaignRecipient>(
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
    },
    campaignId: {
      type: Schema.Types.ObjectId,
      ref: "WhatsAppCampaign",
      required: true,
      index: true,
    },
    contactId: { type: Schema.Types.ObjectId, ref: "Contact", index: true },
    phone: { type: String, required: true, trim: true },
    name: { type: String, default: "" },
    status: {
      type: String,
      enum: Object.values(WHATSAPP_RECIPIENT_STATUS),
      default: WHATSAPP_RECIPIENT_STATUS.PENDING,
      index: true,
    },
    providerMessageId: { type: String, index: true, sparse: true },
    idempotencyKey: { type: String, required: true },
    error: String,
    errorCode: String,
    queuedAt: Date,
    sentAt: Date,
    deliveredAt: Date,
    readAt: Date,
    failedAt: Date,
    repliedAt: Date,
    optedOutAt: Date,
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

schema.index({ campaignId: 1, phone: 1 }, { unique: true });
schema.index({ campaignId: 1, status: 1 });
// Marketing overview: messages of a workspace in a period.
schema.index({ accountId: 1, createdAt: -1 });
schema.index({ idempotencyKey: 1 }, { unique: true });

export const WhatsAppCampaignRecipientModel = model<WhatsAppCampaignRecipient>(
  "WhatsAppCampaignRecipient",
  schema,
);
