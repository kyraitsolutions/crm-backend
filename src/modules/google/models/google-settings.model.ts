import { Schema, model, type Types } from "mongoose";

// One per workspace: its Google connection (Channels › Google › Connection) and the Google Ads
// lead form webhook (Channels › Google › Lead forms). Tokens and the webhook key are sealed with
// SecretBox and never sent to the browser as stored; the key is checked against its hash.

export type TStoredGoogleConnection = {
  googleUserId: string;
  email: string;
  name: string;
  picture: string;
  /** SecretBox-sealed. */
  refreshToken: string;
  /** SecretBox-sealed; short-lived (about an hour), renewed from the refresh token. */
  accessToken: string;
  expiresAt: Date | null;
  scopes: string[];
  connectedAt: Date;
  connectedBy: string;
};

export type TGoogleLeadTest = { at: Date; leadId: string; fields: string[] };

export type TStoredGoogleLeadForms = {
  keyHash: string;
  /** SecretBox-sealed, so an admin can copy the key again into another form. */
  keySealed: string;
  createdAt: Date;
  createdBy: string;
  lastLeadAt: Date | null;
  leadCount: number;
  lastTest: TGoogleLeadTest | null;
};

export type TGoogleSettings = {
  _id: Types.ObjectId;
  accountId: Types.ObjectId;
  organizationId: Types.ObjectId;
  connection: TStoredGoogleConnection | null;
  leadForms: TStoredGoogleLeadForms | null;
  createdAt: Date;
  updatedAt: Date;
};

const ConnectionSchema = new Schema(
  {
    googleUserId: { type: String, required: true },
    email: { type: String, default: "" },
    name: { type: String, default: "" },
    picture: { type: String, default: "" },
    refreshToken: { type: String, required: true },
    accessToken: { type: String, default: "" },
    expiresAt: { type: Date, default: null },
    scopes: { type: [String], default: [] },
    connectedAt: { type: Date, default: Date.now },
    connectedBy: { type: String, default: "" },
  },
  { _id: false },
);

const LeadFormsSchema = new Schema(
  {
    // Looked up by the workspace in the webhook URL, then compared: no index needed.
    keyHash: { type: String, required: true },
    keySealed: { type: String, required: true },
    createdAt: { type: Date, default: Date.now },
    createdBy: { type: String, default: "" },
    lastLeadAt: { type: Date, default: null },
    leadCount: { type: Number, default: 0 },
    lastTest: {
      type: new Schema({ at: Date, leadId: String, fields: { type: [String], default: [] } }, { _id: false }),
      default: null,
    },
  },
  { _id: false },
);

const GoogleSettingsSchema = new Schema(
  {
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true, unique: true },
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    connection: { type: ConnectionSchema, default: null },
    leadForms: { type: LeadFormsSchema, default: null },
  },
  { timestamps: true, versionKey: false },
);

export const GoogleSettingsModel = model<TGoogleSettings>("GoogleSettings", GoogleSettingsSchema);
