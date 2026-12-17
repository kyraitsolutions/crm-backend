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
    lastSeenAt: { type: Date, default: Date.now },
  },
  {
    timestamps: true,
    versionKey: false,
    collection: "push_devices",
  },
);

export const PushDeviceModel = model("PushDevice", PushDeviceSchema);
