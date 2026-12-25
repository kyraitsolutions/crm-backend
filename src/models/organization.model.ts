import { model, Schema } from "mongoose";

const organizationSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },

    email: {
      type: String,
      // required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },

    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
    },

    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      // Looked up on every onboarding ("does this user already own a workspace?").
      index: true,
    },

    logoUrl: {
      type: String,
    },

    website: {
      type: String,
    },

    industry: {
      type: String,
    },

    size: {
      type: String,
      enum: ["1-10", "11-50", "51-200", "201-500", "500+"],
    },

    phone: {
      type: String,
    },

    // Onboarding sent these as companySize / currency / taxId, but they had no
    // schema field, so Mongoose silently dropped them. companySize is stored as `size`.
    currency: {
      type: String,
      uppercase: true,
      trim: true,
    },

    taxId: {
      type: String,
      trim: true,
    },

    // "What will you use Kyra for?" (onboarding step 3).
    useCases: {
      type: [String],
      default: undefined,
    },

    address: {
      type: {
        line1: String,
        line2: String,
        city: String,
        state: String,
        country: String,
        pincode: String,
      },
      default: null,
    },

    billingEmail: {
      type: String,
    },

    isActive: {
      type: Boolean,
      default: true,
    },

    // Deleted from the Kyra admin dashboard: hidden from client lists and its subscription is on
    // hold, but nothing is erased, so it can be restored. Unset = a normal client.
    deletedAt: { type: Date, default: undefined, index: { sparse: true } },
    deletedBy: { type: String, default: undefined },
    deleteReason: { type: String, default: undefined },

    terms: {
      type: String,
    },

    privacyPolicy: {
      type: String,
    },

    settings: {
      allowInvites: {
        type: Boolean,
        default: true,
      },
      requireEmailVerification: {
        type: Boolean,
        default: false,
      },
    },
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

export const Organization = model("Organization", organizationSchema);
