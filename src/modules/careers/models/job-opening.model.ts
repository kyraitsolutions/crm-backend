import mongoose, { model, type InferSchemaType } from "mongoose";

// A job opening shown on the company website's careers page.
// draft: only the team sees it · open: on the website, taking applications · closed: off the website.

export const JOB_STATUSES = ["draft", "open", "closed"] as const;
export type TJobStatus = (typeof JOB_STATUSES)[number];

export const JOB_TYPES = ["Full Time", "Part Time", "Internship", "Contract", "Freelance"] as const;

const jobOpeningSchema = new mongoose.Schema(
  {
    accountId: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    organizationId: { type: mongoose.Schema.Types.ObjectId, ref: "Organization", default: null },
    /** The website address: /careers/<slug>. Unique per workspace; kept when the title changes. */
    slug: { type: String, required: true, trim: true, lowercase: true },
    title: { type: String, required: true, trim: true },
    department: { type: String, required: true, trim: true },
    type: { type: String, enum: JOB_TYPES, default: "Full Time" },
    location: { type: String, default: "Remote", trim: true },
    experience: { type: String, default: "", trim: true },
    /** Shown as "Salary" when set, e.g. "₹6–9 LPA". Optional. */
    salary: { type: String, default: "", trim: true },
    overview: { type: String, default: "", trim: true },
    responsibilities: { type: [String], default: [] },
    requirements: { type: [String], default: [] },
    skills: { type: [String], default: [] },
    goodToHave: { type: [String], default: [] },
    benefits: { type: [String], default: [] },
    hiringProcess: { type: [String], default: [] },
    status: { type: String, enum: JOB_STATUSES, default: "draft" },
    /** Applications stop after this date (the job also leaves the website). Optional. */
    closesAt: { type: Date, default: null },
    /** Lower comes first on the website. */
    sortOrder: { type: Number, default: 0 },
    publishedAt: { type: Date, default: null },
    /** The last time this job was shared on LinkedIn from Kyra (the post's id and link). */
    linkedinPost: {
      type: new mongoose.Schema(
        {
          urn: { type: String, default: "" },
          url: { type: String, default: "" },
          author: { type: String, default: "" },
          authorName: { type: String, default: "" },
          postedAt: { type: Date, default: null },
          postedBy: { type: String, default: "" },
        },
        { _id: false },
      ),
      default: null,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, versionKey: false },
);

jobOpeningSchema.index({ accountId: 1, slug: 1 }, { unique: true });
jobOpeningSchema.index({ accountId: 1, status: 1, sortOrder: 1 });

export type TJobOpening = InferSchemaType<typeof jobOpeningSchema> & { _id: mongoose.Types.ObjectId };

export const JobOpeningModel = model("JobOpening", jobOpeningSchema, "jobopenings");
