import mongoose, { model, type InferSchemaType } from "mongoose";

// One person applying, for a job or as a general application (jobId null).
// The resume itself is emailed to HR and never stored: only its name and size are kept.

export const APPLICATION_STAGES = ["new", "reviewing", "shortlisted", "interview", "offer", "hired", "rejected"] as const;
export type TApplicationStage = (typeof APPLICATION_STAGES)[number];

const noteSchema = new mongoose.Schema(
  {
    text: { type: String, required: true },
    authorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    authorName: { type: String, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

const historySchema = new mongoose.Schema(
  {
    stage: { type: String, enum: APPLICATION_STAGES, required: true },
    byId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    byName: { type: String, default: "" },
    at: { type: Date, default: () => new Date() },
  },
  { _id: false },
);

const jobApplicationSchema = new mongoose.Schema(
  {
    accountId: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    jobId: { type: mongoose.Schema.Types.ObjectId, ref: "JobOpening", default: null },
    /** The job's title when they applied (kept if the job is renamed or deleted). */
    jobTitle: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    phone: { type: String, default: "" },
    currentLocation: { type: String, default: "" },
    experience: { type: String, default: "" },
    currentCompany: { type: String, default: "" },
    noticePeriod: { type: String, default: "" },
    linkedinUrl: { type: String, default: "" },
    portfolioUrl: { type: String, default: "" },
    coverNote: { type: String, default: "" },
    resume: {
      fileName: { type: String, default: "" },
      size: { type: Number, default: 0 },
      contentType: { type: String, default: "" },
      emailedTo: { type: [String], default: [] },
      emailedAt: { type: Date, default: null },
    },
    stage: { type: String, enum: APPLICATION_STAGES, default: "new" },
    /** 0 = not rated, 1–5 stars. */
    rating: { type: Number, min: 0, max: 5, default: 0 },
    notes: { type: [noteSchema], default: [] },
    history: { type: [historySchema], default: [] },
    consentAt: { type: Date, default: null },
    source: {
      page: { type: String, default: "" },
      referrer: { type: String, default: "" },
      utmSource: { type: String, default: "" },
      utmMedium: { type: String, default: "" },
      utmCampaign: { type: String, default: "" },
    },
    meta: {
      ip: { type: String, default: "" },
      userAgent: { type: String, default: "" },
    },
  },
  { timestamps: true, versionKey: false },
);

jobApplicationSchema.index({ accountId: 1, createdAt: -1 });
jobApplicationSchema.index({ accountId: 1, jobId: 1, createdAt: -1 });
jobApplicationSchema.index({ accountId: 1, stage: 1, createdAt: -1 });
jobApplicationSchema.index({ accountId: 1, email: 1, jobId: 1 });

export type TJobApplication = InferSchemaType<typeof jobApplicationSchema> & { _id: mongoose.Types.ObjectId };

export const JobApplicationModel = model("JobApplication", jobApplicationSchema, "jobapplications");
