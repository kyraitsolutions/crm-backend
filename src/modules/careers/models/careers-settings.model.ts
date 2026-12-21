import mongoose, { model, type InferSchemaType } from "mongoose";

/**
 * Careers for one workspace. `enabled` is the on/off switch: Kyra turns it on per workspace
 * (for now with `npm run careers:enable`, later from the admin dashboard); a workspace can't
 * switch it on for itself. `notifyEmails` is where applications (with the resume) are emailed:
 * the workspace edits it under Careers › Settings. Empty means the workspace's own email.
 */
const careersSettingsSchema = new mongoose.Schema(
  {
    accountId: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, unique: true },
    enabled: { type: Boolean, default: false },
    enabledAt: { type: Date, default: null },
    enabledBy: { type: String, default: "" }, // who switched it on (script user or admin), for the record
    notifyEmails: { type: [String], default: [] },
  },
  { timestamps: true, versionKey: false },
);

export type TCareersSettings = InferSchemaType<typeof careersSettingsSchema> & { _id: mongoose.Types.ObjectId };

export const CareersSettingsModel = model("CareersSettings", careersSettingsSchema, "careerssettings");
