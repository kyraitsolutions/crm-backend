import mongoose, { model, type InferSchemaType } from "mongoose";

/**
 * Careers (hiring) for one workspace.
 *
 * - `enabled`: Kyra's switch, set from the admin dashboard (client page › Careers & hiring) or
 *   `npm run careers:enable`. Off = Careers doesn't exist for the workspace (404 everywhere).
 * - `websiteEnabled`: the workspace's own switch (Careers › Settings): off takes the careers page
 *   and the apply form off their website (the public API answers 404) while the team keeps the
 *   jobs and applications.
 * - `linkedinAllowed`: Kyra's switch for posting jobs to LinkedIn.
 * - `careersPageUrl`: where the workspace's website shows a job, for links in LinkedIn posts:
 *   "https://acme.com/careers" (the job's slug is added) or with "{slug}" placed anywhere.
 * - `notifyEmails`: where applications (with the resume) are emailed. Empty = the workspace's email.
 * - `linkedin`: the LinkedIn account connected for posting (tokens encrypted with SecretBox).
 */
const linkedinSchema = new mongoose.Schema(
  {
    memberId: { type: String, default: "" }, // "sub" from LinkedIn sign-in
    memberName: { type: String, default: "" },
    memberEmail: { type: String, default: "" },
    memberPicture: { type: String, default: "" },
    accessToken: { type: String, default: "" }, // sealed
    refreshToken: { type: String, default: "" }, // sealed, only for apps LinkedIn gives refresh tokens
    expiresAt: { type: Date, default: null },
    refreshExpiresAt: { type: Date, default: null },
    scopes: { type: [String], default: [] },
    /** Company Pages the member administers (needs LinkedIn's Community Management API). */
    organizations: { type: [{ urn: String, name: String, _id: false }], default: [] },
    /** Who posts: "urn:li:person:…" (the member) or "urn:li:organization:…" (a Page). */
    author: { type: String, default: "" },
    connectedAt: { type: Date, default: null },
    connectedBy: { type: String, default: "" },
  },
  { _id: false },
);

const careersSettingsSchema = new mongoose.Schema(
  {
    accountId: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true, unique: true },
    enabled: { type: Boolean, default: false },
    enabledAt: { type: Date, default: null },
    enabledBy: { type: String, default: "" }, // who switched it on (script user or admin), for the record
    websiteEnabled: { type: Boolean, default: true },
    linkedinAllowed: { type: Boolean, default: true },
    careersPageUrl: { type: String, default: "", trim: true },
    notifyEmails: { type: [String], default: [] },
    linkedin: { type: linkedinSchema, default: null },
  },
  { timestamps: true, versionKey: false },
);

export type TCareersSettings = InferSchemaType<typeof careersSettingsSchema> & { _id: mongoose.Types.ObjectId };

export const CareersSettingsModel = model("CareersSettings", careersSettingsSchema, "careerssettings");
