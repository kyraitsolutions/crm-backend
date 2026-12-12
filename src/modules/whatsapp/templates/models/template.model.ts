import { Schema, model } from "mongoose";

const VariableMappingSchema = new Schema(
  {
    variable: {
      type: String,
      required: true,
    },

    component: {
      type: String,
      enum: ["HEADER", "BODY", "BUTTONS"],
      required: true,
    },

    sourceType: {
      type: String,
      enum: ["CONTACT", "LEAD", "BOOKING", "CUSTOM", "STATIC", "API"],
      default: "CUSTOM",
    },

    sourceKey: {
      type: String,
      default: null,
    },

    fallbackValue: {
      type: String,
      default: "",
    },
  },
  {
    _id: false,
  },
);

const WhatsappTemplateSchema = new Schema(
  {
    accountId: {
      type: Schema.Types.ObjectId,
      ref: "Account",
      required: true,
      index: true,
    },

    wabaId: {
      type: String,
      required: true,
    },

    phoneNumberId: {
      type: String,
      required: true,
    },

    metaTemplateId: {
      type: String,
      default: null,
    },

    name: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },

    language: {
      type: String,
      required: true,
    },

    category: {
      type: String,
      enum: ["MARKETING", "UTILITY", "AUTHENTICATION"],
      required: true,
    },

    parameterFormat: {
      type: String,
      enum: ["NAMED", "POSITIONAL"],
      default: "NAMED",
    },

    status: {
      type: String,
      enum: ["DRAFT", "PENDING", "APPROVED", "REJECTED", "PAUSED", "DISABLED"],
      default: "DRAFT",
    },

    components: {
      type: [Schema.Types.Mixed],
      required: true,
    },

    variableMappings: {
      type: [VariableMappingSchema],
      default: [],
    },

    submittedAt: Date,

    approvedAt: Date,

    rejectedReason: String,
    lastUsedAt:Date,
    isFavourite:Boolean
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

WhatsappTemplateSchema.index({
  ndid: 1,
  hid: 1,
  name: 1,
});

// Settings › WhatsApp › Templates: list by account (newest first) and count per status.
WhatsappTemplateSchema.index({ accountId: 1, status: 1, createdAt: -1 });

export const WhatsappTemplateModel = model(
  "WhatsappTemplate",
  WhatsappTemplateSchema,
);
