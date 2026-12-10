import { Schema, model } from "mongoose";

const organizationMembershipSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
    },

    accountId: {
      type: Schema.Types.ObjectId,
      ref: "Account",
    },

    roleId: {
      type: Schema.Types.ObjectId,
      ref: "Role",
    },

    invitedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },

    isActive: {
      type: Boolean,
      default: false,
    },

    // Team invitations (Figma N1 "Accept team invitation"). No default: members added before
    // invitations existed have no value and count as accepted.
    inviteStatus: {
      type: String,
      enum: ["PENDING", "ACCEPTED", "DECLINED"],
    },
    inviteRespondedAt: { type: Date },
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

organizationMembershipSchema.index(
  { userId: 1, organizationId: 1, accountId: 1 },
  { unique: true },
);

export const OrganizationMember = model(
  "OrganizationMember",
  organizationMembershipSchema,
);
