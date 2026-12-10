import { Schema, model } from "mongoose";

export enum SyncStatus {
  NOT_REQUESTED = "NOT_REQUESTED",
  REQUESTED = "REQUESTED",
  NOT_SUPPORTED = "NOT_SUPPORTED",
  COMPLETED = "COMPLETED",
  FAILED = "FAILED",
}

const WhatsAppBusinessProfileSchema = new Schema(
  {
    about: String,
    address: String,
    description: String,
    email: String,
    websites: [String],
    vertical: String,
    profilePictureUrl: String,
  },
  {
    _id: false,
  },
);

const BusinessInfoSchema = new Schema(
  {
    id: {
      type: String,
      required: true,
    },

    name: {
      type: String,
      required: true,
    },
  },
  {
    _id: false,
  },
);

const WabaInfoSchema = new Schema(
  {
    id: {
      type: String,
      required: true,
      index: true,
    },

    name: {
      type: String,
      required: true,
    },

    timezone: {
      type: String,
    },

    marketingMessagesOnboardingStatus: {
      type: String,
      default: null,
    },
  },
  {
    _id: false,
  },
);

const PhoneNumberInfoSchema = new Schema(
  {
    id: {
      type: String,
      required: true,
      unique: true,
    },

    displayPhoneNumber: {
      type: String,
      required: true,
    },

    verifiedName: {
      type: String,
    },

    qualityRating: {
      type: String,
      default: null,
    },

    messagingLimitTier: {
      type: String,
      default: null,
    },

    accountMode: {
      type: String,
      default: null,
    },

    platformType: {
      type: String,
      default: null,
    },

    codeVerificationStatus: {
      type: String,
      default: null,
    },

    nameStatus: {
      type: String,
      default: null,
    },

    newNameStatus: {
      type: String,
      default: null,
    },

    /** Meta `status` (CONNECTED, PENDING, FLAGGED, RESTRICTED, …), refreshed by the overview. */
    status: {
      type: String,
      default: null,
    },

    /** Meta `throughput.level` (STANDARD / HIGH). */
    throughputLevel: {
      type: String,
      default: null,
    },

    isOfficialBusinessAccount: {
      type: Boolean,
      default: false,
    },

    /**
     * Meta `is_on_biz_app` — true when the number is on WhatsApp Business App
     * (coexistence / SMB signup). Only then are contact/history smb sync APIs valid.
     */
    isOnBizApp: {
      type: Boolean,
      default: false,
    },
  },
  {
    _id: false,
  },
);

const SyncRequestSchema = new Schema(
  {
    status: {
      type: String,
      enum: Object.values(SyncStatus),
      default: SyncStatus.NOT_REQUESTED,
    },

    requestId: {
      type: String,
      default: null,
    },

    lastAttemptAt: {
      type: Date,
      default: null,
    },

    lastErrorCode: {
      type: Number,
      default: null,
    },

    lastErrorMessage: {
      type: String,
      default: null,
    },
  },
  {
    _id: false,
  },
);

const WhatsAppAccountSchema = new Schema(
  {
    integrationId: {
      type: Schema.Types.ObjectId,
      ref: "Integration",
      required: true,
      index: true,
    },

    businessInfo: {
      type: BusinessInfoSchema,
      required: true,
    },

    wabaInfo: {
      type: WabaInfoSchema,
      required: true,
    },

    phoneNumberInfo: {
      type: PhoneNumberInfoSchema,
      required: true,
    },

    profile: {
      type: WhatsAppBusinessProfileSchema,
      default: {},
    },

    isConnected: {
      type: Boolean,
      default: true,
    },

    connectedAt: {
      type: Date,
      default: Date.now,
    },

    webhookSubscribed: {
      type: Boolean,
      default: false,
    },

    onboardingCompleted: {
      type: Boolean,
      default: true,
    },

    lastProfileSyncAt: {
      type: Date,
      default: null,
    },

    /**
     * Start of the Meta SMB contact-sync eligibility window (24h).
     * - Set once when coexistence onboard succeeds (isOnBizApp) and this is null
     * - Cleared on partner disconnect / uninstall
     * - Not overwritten on later reconnects while still set
     */
    contactSyncWindowStartedAt: {
      type: Date,
      default: null,
    },

    historySync: {
      type: SyncRequestSchema,
      default: () => ({}),
    },

    contactSync: {
      type: SyncRequestSchema,
      default: () => ({}),
    },
  },
  {
    timestamps: true,
    versionKey: false,
    // toJSON: {
    //   transform(_, ret) {
    //     delete (ret as any).__v;
    //     ret.id = ret._id;
    //     delete ret._id;
    //     return ret;
    //   },
    // },
  },
);

export const WhatsAppAccountModel = model(
  "WhatsAppAccount",
  WhatsAppAccountSchema,
);
