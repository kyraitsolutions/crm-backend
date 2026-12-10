import { Document, Schema, Types, model } from "mongoose";

/** A user's email signature in a workspace (like Gmail: several, one default for new emails). */
export interface EmailSignature extends Document {
  organizationId: Types.ObjectId;
  accountId: Types.ObjectId;
  userId: Types.ObjectId;
  name: string;
  html: string;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<EmailSignature>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, required: true, trim: true },
    html: { type: String, default: "" },
    isDefault: { type: Boolean, default: false },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform(_: unknown, ret: Record<string, unknown>) {
        ret.id = ret._id;
        delete ret._id;
        return ret;
      },
    },
  },
);
schema.index({ accountId: 1, userId: 1, createdAt: 1 });

export const EmailSignatureModel = model<EmailSignature>("EmailSignature", schema);
