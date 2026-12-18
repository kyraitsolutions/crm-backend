import { model, Schema } from "mongoose";

/**
 * A phone that gets push notifications (Kyra app). One row per app install:
 * `fid` is its Firebase Installation ID. Signing in as another user on the
 * same phone moves the row to that user.
 */
const PushDeviceSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    fid: { type: String, required: true, unique: true },
    platform: { type: String, enum: ["android", "ios"], required: true },
    /**
     * The app draws the notification itself (lead / chat / follow-up style with
     * Call, Reply buttons), so it gets data-only pushes. Older app builds
     * don't, and keep getting the plain notification.
     */
    rich: { type: Boolean, default: false },

    // Who and what phone (shown to support / admins, not used for sending)
    email: { type: String, default: null },
    deviceName: { type: String, default: null }, // e.g. "Xiaomi 2311DRK48I"
    osVersion: { type: String, default: null }, // e.g. "Android 14 (SDK 34)"
    appVersion: { type: String, default: null }, // e.g. "1.0.2+3"
    /** Notification permission on the phone: authorized | denied | notDetermined. */
    permission: { type: String, default: null },
    lastSeenAt: { type: Date, default: Date.now },

    // Delivery health: reset on every successful push
    failureCount: { type: Number, default: 0 },
    lastSuccessAt: { type: Date, default: null },
    lastFailureAt: { type: Date, default: null },
    lastError: { type: String, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
    collection: "push_devices",
  },
);

export const PushDeviceModel = model("PushDevice", PushDeviceSchema);
