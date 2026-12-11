import mongoose, { Schema, Document } from "mongoose";

export interface IWebhookToken extends Document {
    organizationId: mongoose.Types.ObjectId;
    accountId: mongoose.Types.ObjectId;

    name: string;
    description?: string;

    tokenHash: string;
    tokenPrefix: string;
    /** The token, encrypted (SecretBox), so it can be shown again after an email code. Older tokens have none. */
    tokenCipher?: string;

    permissions: string[];

    isActive: boolean;

    createdBy: mongoose.Types.ObjectId;

    lastUsedAt?: Date;
    regeneratedAt?: Date;
    pausedAt?: Date | null;

    createdAt: Date;
    updatedAt: Date;
}

const webhookTokenSchema = new Schema<IWebhookToken>(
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

        name: {
            type: String,
            required: true,
            trim: true,
        },

        description: {
            type: String,
            default: "",
        },

        tokenHash: {
            type: String,
            required: true,
            unique: true,
            index: true,
        },

        // Used only for displaying token info
        // Example: webhook_abcd****
        tokenPrefix: {
            type: String,
            required: true,
        },

        tokenCipher: {
            type: String,
            select: false,
        },

        permissions: {
            type: [String],
            default: ["lead:create"],
        },

        isActive: {
            type: Boolean,
            default: true,
        },

        createdBy: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },

        lastUsedAt: Date,

        regeneratedAt: Date,

        pausedAt: { type: Date, default: null },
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
              // Never send the secret parts.
              delete (row as Record<string, unknown>).tokenHash;
              delete (row as Record<string, unknown>).tokenCipher;
              return row;
            },
        },
    }
);
webhookTokenSchema.index({ organizationId: 1, accountId: 1, createdAt: -1 });

export const WebhookTokenModel = mongoose.model<IWebhookToken>(
    "WebhookToken",
    webhookTokenSchema
);