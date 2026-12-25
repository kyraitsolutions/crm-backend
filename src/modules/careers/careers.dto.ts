import { z } from "zod";

import { HttpError } from "../../utils/http.error.js";
import { phoneSchema } from "../../utils/phone.util.js";
import { APPLICATION_STAGES } from "./models/job-application.model.js";
import { JOB_STATUSES, JOB_TYPES } from "./models/job-opening.model.js";

// Input checks for careers: jobs edited in the dashboard, and applications from the website.

const text = (max: number) => z.string().trim().max(max, `Keep this under ${max} characters.`);
const list = (label: string) =>
  z
    .array(text(300))
    .max(30, `Up to 30 ${label}.`)
    .transform((items) => items.map((s) => s.trim()).filter(Boolean));

const httpUrl = z
  .union([
    z.literal(""),
    z
      .string()
      .trim()
      .max(500)
      .transform((value) => (/^https?:\/\//i.test(value) ? value : `https://${value}`))
      .refine((value) => URL.canParse(value) && /^https?:$/.test(new URL(value).protocol), "Enter a full web address, like https://linkedin.com/in/you."),
  ])
  .optional();

/** "Frontend Developer (React)" → "frontend-developer-react". */
export const slugify = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);

const jobFields = {
  title: text(120).min(2, "Enter the job title."),
  slug: z
    .string()
    .trim()
    .max(80)
    .transform(slugify)
    .optional(),
  department: text(60).min(1, "Enter the team, like Engineering."),
  type: z.enum(JOB_TYPES, { message: "Choose a job type." }),
  location: text(120).min(1, "Enter where the job is, like Remote or Noida."),
  experience: text(60),
  salary: text(60),
  overview: text(3000),
  responsibilities: list("responsibilities"),
  requirements: list("requirements"),
  skills: list("skills"),
  goodToHave: list("good-to-have skills"),
  benefits: list("benefits"),
  hiringProcess: list("hiring steps"),
  status: z.enum(JOB_STATUSES, { message: "Choose Draft, Open or Closed." }),
  closesAt: z.union([z.null(), z.literal(""), z.coerce.date({ message: "Choose a valid closing date." })]).transform((v) => (v ? v : null)),
  sortOrder: z.coerce.number().int().min(0).max(100_000),
};

const jobCreateSchema = z.object({
  ...jobFields,
  type: jobFields.type.default("Full Time"),
  location: jobFields.location.default("Remote"),
  experience: jobFields.experience.default(""),
  salary: jobFields.salary.default(""),
  overview: jobFields.overview.default(""),
  responsibilities: jobFields.responsibilities.default([]),
  requirements: jobFields.requirements.default([]),
  skills: jobFields.skills.default([]),
  goodToHave: jobFields.goodToHave.default([]),
  benefits: jobFields.benefits.default([]),
  hiringProcess: jobFields.hiringProcess.default([]),
  status: jobFields.status.default("draft"),
  closesAt: jobFields.closesAt.default(null),
  sortOrder: jobFields.sortOrder.default(0),
});

const jobUpdateSchema = z.object(jobFields).partial();

const firstIssue = (error: z.ZodError, code: string) => {
  const issue = error.issues[0];
  const field = issue?.path?.join(".") || undefined;
  return HttpError.badRequest(issue?.message || "Check the highlighted fields.", { field, fields: field ? { [field]: issue?.message } : {} }, code);
};

export type TJobInput = z.output<typeof jobCreateSchema>;
export type TJobPatch = z.output<typeof jobUpdateSchema>;

export function parseJobCreate(body: unknown): TJobInput {
  const parsed = jobCreateSchema.safeParse(body ?? {});
  if (!parsed.success) throw firstIssue(parsed.error, "JOB_INVALID");
  return parsed.data;
}

export function parseJobUpdate(body: unknown): TJobPatch {
  const parsed = jobUpdateSchema.safeParse(body ?? {});
  if (!parsed.success) throw firstIssue(parsed.error, "JOB_INVALID");
  return parsed.data;
}

// ── Applications ──

const applicationSchema = z.object({
  /** The job's slug; empty = a general application ("Don't see the right role?"). */
  job: z.string().trim().max(80).default(""),
  name: text(100).min(2, "Enter your full name."),
  email: z.string().trim().toLowerCase().max(200).pipe(z.email("Enter a valid email address.")),
  phone: phoneSchema("phone number").refine((v) => !!v, "Enter your phone number."),
  currentLocation: text(120).default(""),
  experience: text(60).default(""),
  currentCompany: text(120).default(""),
  noticePeriod: text(60).default(""),
  linkedinUrl: httpUrl.default(""),
  portfolioUrl: httpUrl.default(""),
  coverNote: text(3000).default(""),
  consent: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === "true" || v === "on" || v === "1")
    .refine((v) => v, "Please agree so we can process your application."),
  page: text(500).default(""),
  referrer: text(500).default(""),
  utmSource: text(100).default(""),
  utmMedium: text(100).default(""),
  utmCampaign: text(100).default(""),
});

export type TApplicationInput = z.output<typeof applicationSchema>;

/** Multipart fields arrive as strings; collect every problem so the form can mark each field. */
export function parseApplication(body: unknown): TApplicationInput {
  const parsed = applicationSchema.safeParse(body ?? {});
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "form");
      fields[key] ??= issue.message;
    }
    const first = parsed.error.issues[0]?.message || "Check the highlighted fields.";
    throw HttpError.badRequest(first, { fields }, "APPLICATION_INVALID");
  }
  return parsed.data;
}

// ── Reviewing an application in the dashboard ──

const applicationUpdateSchema = z.object({
  stage: z.enum(APPLICATION_STAGES, { message: "Choose a stage from the list." }).optional(),
  rating: z.coerce.number().int().min(0).max(5).optional(),
});

export function parseApplicationUpdate(body: unknown) {
  const parsed = applicationUpdateSchema.safeParse(body ?? {});
  if (!parsed.success) throw firstIssue(parsed.error, "APPLICATION_UPDATE_INVALID");
  return parsed.data;
}

export function parseNote(body: unknown): string {
  const parsed = z.object({ text: text(2000).min(1, "Write a note first.") }).safeParse(body ?? {});
  if (!parsed.success) throw firstIssue(parsed.error, "NOTE_INVALID");
  return parsed.data.text;
}

/** Careers › Settings: who gets the application emails (empty = the workspace's own email). */
export type TSettingsInput = { notifyEmails?: string[]; websiteEnabled?: boolean; careersPageUrl?: string };

/** Careers › Settings: every field optional, so a page can save just its own part. */
export function parseSettings(body: unknown): TSettingsInput {
  const parsed = z
    .object({
      notifyEmails: z
        .array(z.string().trim().toLowerCase().email("Enter valid email addresses."))
        .max(10, "Up to 10 email addresses.")
        .transform((list) => [...new Set(list)])
        .optional(),
      websiteEnabled: z.boolean().optional(),
      careersPageUrl: z
        .string()
        .trim()
        .max(300, "Up to 300 characters.")
        .refine((v) => v === "" || /^https?:\/\/[^\s]+\.[^\s]+/i.test(v), "Enter the full address, starting with https://")
        .optional(),
    })
    .safeParse(body ?? {});
  if (!parsed.success) throw firstIssue(parsed.error, "SETTINGS_INVALID");
  return parsed.data;
}

const listQuerySchema = z.object({
  jobId: z.string().trim().max(40).optional(),
  stage: z.enum(APPLICATION_STAGES).optional().catch(undefined),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).catch(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).catch(25).default(25),
});

export const parseApplicationQuery = (query: unknown) => listQuerySchema.parse(query ?? {});

// ── Resume file ──

export const RESUME_MAX_BYTES = 5 * 1024 * 1024;

const RESUME_TYPES: { ext: string; contentType: string; magic: (b: Buffer) => boolean }[] = [
  { ext: "pdf", contentType: "application/pdf", magic: (b) => b.subarray(0, 5).toString("latin1") === "%PDF-" },
  {
    ext: "docx",
    contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    magic: (b) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04,
  },
  { ext: "doc", contentType: "application/msword", magic: (b) => b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) },
];

/** Checks the file's real bytes (not just its name) and returns a safe name and type. */
export function checkResume(file: { originalname: string; buffer: Buffer; size: number } | undefined) {
  if (!file || !file.size) throw HttpError.badRequest("Attach your resume (PDF or Word, up to 5 MB).", { fields: { resume: "Attach your resume." } }, "APPLICATION_INVALID");
  if (file.size > RESUME_MAX_BYTES) throw HttpError.badRequest("Your resume is over 5 MB. Please attach a smaller file.", { fields: { resume: "Up to 5 MB." } }, "RESUME_TOO_LARGE");
  const ext = (file.originalname.split(".").pop() || "").toLowerCase();
  const type = RESUME_TYPES.find((t) => t.ext === ext && t.magic(file.buffer));
  if (!type) throw HttpError.badRequest("Attach your resume as a PDF or Word file.", { fields: { resume: "PDF, DOC or DOCX only." } }, "RESUME_TYPE");
  return { ext: type.ext, contentType: type.contentType, size: file.size };
}
