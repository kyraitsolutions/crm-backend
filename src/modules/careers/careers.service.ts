import mongoose from "mongoose";

import { AccountModel } from "../../models/accounts.model.js";
import { UserProfileModel } from "../../models/userProfile.model.js";
import { HttpError } from "../../utils/http.error.js";
import { maskIp } from "../../utils/lead-tracking.util.js";
import logger from "../../utils/logger.js";
import {
  checkResume,
  parseApplication,
  parseApplicationQuery,
  parseApplicationUpdate,
  parseJobCreate,
  parseJobUpdate,
  parseNote,
  parseSettings,
  slugify,
} from "./careers.dto.js";
import { GENERAL_APPLICATION, resumeFileName, sendApplicantConfirmation, sendApplicationToHr } from "./careers.mail.js";
import { APPLICATION_STAGES, JobApplicationModel, type TApplicationStage } from "./models/job-application.model.js";
import { CareersSettingsModel } from "./models/careers-settings.model.js";
import { JobOpeningModel, type TJobOpening } from "./models/job-opening.model.js";
import { config } from "../../config/index.js";
import { linkedinStatusDto } from "./linkedin/linkedin.service.js";

// Careers: job openings managed in the dashboard and shown on the workspace's website, and the
// people who apply. Off by default: Kyra switches it on per workspace (CareersSettings.enabled,
// set with `npm run careers:enable`, later from the admin dashboard). Off means 404 everywhere.

export type TActor = { id: string; organizationId?: string | null };

const isId = (value: string) => mongoose.isValidObjectId(value);

export async function careersEnabledFor(accountId: string) {
  if (!isId(accountId)) return false;
  return !!(await CareersSettingsModel.exists({ accountId, enabled: true }));
}

async function assertEnabled(accountId: string) {
  if (!(await careersEnabledFor(accountId))) throw HttpError.notFound("Careers isn't switched on for this workspace.", undefined, "CAREERS_NOT_ENABLED");
}

/**
 * Public routes: Kyra must have careers on for the workspace and the workspace must not have
 * taken its careers page off the website, or it looks like there's nothing there.
 */
async function assertPublic(accountId: string) {
  if (!isId(accountId)) throw HttpError.notFound("No openings right now.", undefined, "CAREERS_NOT_ENABLED");
  const live = await CareersSettingsModel.exists({ accountId, enabled: true, websiteEnabled: { $ne: false } });
  if (!live) throw HttpError.notFound("No openings right now.", undefined, "CAREERS_NOT_ENABLED");
}

/** What the dashboard needs to show Careers: Kyra's switches and the workspace's own. */
export async function careersAccessFor(accountId: string) {
  if (!isId(accountId)) return { enabled: false, websiteEnabled: false, linkedinAllowed: false };
  const s = await CareersSettingsModel.findOne({ accountId }).select("enabled websiteEnabled linkedinAllowed").lean<{ enabled?: boolean; websiteEnabled?: boolean; linkedinAllowed?: boolean }>();
  const enabled = Boolean(s?.enabled);
  return { enabled, websiteEnabled: enabled && s?.websiteEnabled !== false, linkedinAllowed: enabled && s?.linkedinAllowed !== false };
}

/** The website API of a workspace, for its developer (Careers › Settings › Website). */
export function publicApiFor(accountId: string) {
  const base = `${String(config.url.backendUrl || "").replace(/\/+$/, "")}/api/public/careers/${accountId}`;
  return { jobs: `${base}/jobs`, job: `${base}/jobs/{slug}`, apply: `${base}/apply` };
}

/** Where applications are emailed: Careers › Settings, or the workspace's own email. */
async function notifyEmailsFor(accountId: string) {
  const settings = await CareersSettingsModel.findOne({ accountId }).select("notifyEmails").lean<{ notifyEmails?: string[] }>();
  if (settings?.notifyEmails?.length) return settings.notifyEmails;
  const account = await AccountModel.findById(accountId).select("email").lean<{ email?: string }>();
  return account?.email ? [account.email] : [];
}

async function actorName(userId: string) {
  if (!isId(userId)) return "";
  const p = await UserProfileModel.findOne({ userId }).select("firstName lastName").lean<{ firstName?: string; lastName?: string }>();
  return [p?.firstName, p?.lastName].filter(Boolean).join(" ").trim();
}

/** A job that is open and not past its closing date. */
const isLive = (job: Pick<TJobOpening, "status" | "closesAt">, now = new Date()) => job.status === "open" && (!job.closesAt || job.closesAt > now);

const liveFilter = (accountId: string, now = new Date()) => ({ accountId, status: "open", $or: [{ closesAt: null }, { closesAt: { $gt: now } }] });

/** Applications of a workspace, optionally for one job ("general" = no job) and a search. */
function applicationFilter(accountId: string, jobId?: string, q?: string) {
  const filter: Record<string, unknown> = { accountId };
  if (jobId === "general") filter.jobId = null;
  else if (jobId && isId(jobId)) filter.jobId = jobId;
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ name: rx }, { email: rx }, { phone: rx }, { jobTitle: rx }];
  }
  return filter;
}

// ── Output shapes ──
export const jobDto = (job: TJobOpening, counts?: { total: number; new: number }) => ({
  id: String(job._id),
  slug: job.slug,
  title: job.title,
  department: job.department,
  type: job.type,
  location: job.location,
  experience: job.experience,
  salary: job.salary,
  overview: job.overview,
  responsibilities: job.responsibilities,
  requirements: job.requirements,
  skills: job.skills,
  goodToHave: job.goodToHave,
  benefits: job.benefits,
  hiringProcess: job.hiringProcess,
  status: job.status,
  live: isLive(job),
  closesAt: job.closesAt ?? null,
  sortOrder: job.sortOrder,
  publishedAt: job.publishedAt ?? null,
  linkedinPost: job.linkedinPost?.urn || job.linkedinPost?.url ? { url: job.linkedinPost.url, authorName: job.linkedinPost.authorName, postedAt: job.linkedinPost.postedAt } : null,
  createdAt: (job as { createdAt?: Date }).createdAt ?? null,
  updatedAt: (job as { updatedAt?: Date }).updatedAt ?? null,
  ...(counts ? { applications: counts.total, newApplications: counts.new } : {}),
});

/** What the website shows: no internal fields. */
const publicJobDto = (job: TJobOpening) => {
  const { id: _id, status: _s, live: _l, sortOrder: _o, createdAt: _c, updatedAt: _u, publishedAt, linkedinPost: _li, ...rest } = jobDto(job);
  return { ...rest, id: job.slug, postedAt: publishedAt };
};

type TApplicationDoc = Awaited<ReturnType<typeof JobApplicationModel.findOne>> & object;

export const applicationDto = (a: TApplicationDoc | Record<string, any>, { full = false } = {}) => {
  const doc = a as Record<string, any>;
  return {
    id: String(doc._id),
    jobId: doc.jobId ? String(doc.jobId) : null,
    jobTitle: doc.jobTitle,
    name: doc.name,
    email: doc.email,
    phone: doc.phone,
    currentLocation: doc.currentLocation,
    experience: doc.experience,
    stage: doc.stage as TApplicationStage,
    rating: doc.rating ?? 0,
    resume: { fileName: doc.resume?.fileName ?? "", size: doc.resume?.size ?? 0, emailedTo: doc.resume?.emailedTo ?? [], emailedAt: doc.resume?.emailedAt ?? null },
    notesCount: doc.notes?.length ?? 0,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    ...(full
      ? {
          currentCompany: doc.currentCompany,
          noticePeriod: doc.noticePeriod,
          linkedinUrl: doc.linkedinUrl,
          portfolioUrl: doc.portfolioUrl,
          coverNote: doc.coverNote,
          consentAt: doc.consentAt ?? null,
          source: doc.source ?? {},
          notes: (doc.notes ?? [])
            .map((n: Record<string, any>) => ({ id: String(n._id), text: n.text, authorName: n.authorName || "Team member", createdAt: n.createdAt }))
            .reverse(),
          history: (doc.history ?? []).map((h: Record<string, any>) => ({ stage: h.stage, byName: h.byName || "", at: h.at })).reverse(),
        }
      : {}),
  };
};

export class CareersService {
  // ── Jobs (dashboard) ──

  async listJobs(accountId: string) {
    await assertEnabled(accountId);
    const [jobs, counts] = await Promise.all([
      JobOpeningModel.find({ accountId }).sort({ sortOrder: 1, createdAt: -1 }).lean<TJobOpening[]>(),
      JobApplicationModel.aggregate<{ _id: mongoose.Types.ObjectId | null; total: number; new: number }>([
        { $match: { accountId: new mongoose.Types.ObjectId(accountId) } },
        { $group: { _id: "$jobId", total: { $sum: 1 }, new: { $sum: { $cond: [{ $eq: ["$stage", "new"] }, 1, 0] } } } },
      ]),
    ]);
    const byJob = new Map(counts.map((c) => [String(c._id), c]));
    const general = byJob.get("null");
    return {
      docs: jobs.map((job) => jobDto(job, byJob.get(String(job._id)) ?? { total: 0, new: 0 })),
      general: { applications: general?.total ?? 0, newApplications: general?.new ?? 0 },
    };
  }

  async getJob(accountId: string, jobId: string) {
    await assertEnabled(accountId);
    if (!isId(jobId)) throw HttpError.notFound("Job not found.", undefined, "JOB_NOT_FOUND");
    const job = await JobOpeningModel.findOne({ _id: jobId, accountId }).lean<TJobOpening>();
    if (!job) throw HttpError.notFound("Job not found.", undefined, "JOB_NOT_FOUND");
    const [total, fresh] = await Promise.all([
      JobApplicationModel.countDocuments({ accountId, jobId }),
      JobApplicationModel.countDocuments({ accountId, jobId, stage: "new" }),
    ]);
    return jobDto(job, { total, new: fresh });
  }

  private async uniqueSlug(accountId: string, wanted: string, exceptId?: string) {
    const base = slugify(wanted) || "job";
    for (let i = 0; i < 50; i++) {
      const slug = i === 0 ? base : `${base}-${i + 1}`;
      const taken = await JobOpeningModel.exists({ accountId, slug, ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
      if (!taken) return slug;
    }
    return `${base}-${Date.now().toString(36)}`;
  }

  async createJob(accountId: string, actor: TActor, body: unknown) {
    await assertEnabled(accountId);
    const input = parseJobCreate(body);
    const slug = await this.uniqueSlug(accountId, input.slug || input.title);
    const doc = await JobOpeningModel.create({
      ...input,
      slug,
      accountId,
      organizationId: actor.organizationId || null,
      publishedAt: input.status === "open" ? new Date() : null,
      createdBy: isId(actor.id) ? actor.id : null,
      updatedBy: isId(actor.id) ? actor.id : null,
    });
    return jobDto(doc.toObject() as TJobOpening, { total: 0, new: 0 });
  }

  async updateJob(accountId: string, actor: TActor, jobId: string, body: unknown) {
    await assertEnabled(accountId);
    if (!isId(jobId)) throw HttpError.notFound("Job not found.", undefined, "JOB_NOT_FOUND");
    const patch = parseJobUpdate(body);
    const current = await JobOpeningModel.findOne({ _id: jobId, accountId }).lean<TJobOpening>();
    if (!current) throw HttpError.notFound("Job not found.", undefined, "JOB_NOT_FOUND");

    const set: Record<string, unknown> = { ...patch, updatedBy: isId(actor.id) ? actor.id : null };
    // Changing the address breaks links already shared, so only when asked for explicitly.
    if (patch.slug !== undefined) {
      if (!patch.slug) delete set.slug;
      else if (patch.slug !== current.slug) set.slug = await this.uniqueSlug(accountId, patch.slug, jobId);
    }
    if (patch.status === "open" && !current.publishedAt) set.publishedAt = new Date();

    const doc = await JobOpeningModel.findOneAndUpdate({ _id: jobId, accountId }, { $set: set }, { new: true }).lean<TJobOpening>();
    if (!doc) throw HttpError.notFound("Job not found.", undefined, "JOB_NOT_FOUND");
    return this.getJob(accountId, jobId);
  }

  /** Deletes the job; its applications stay (with the job's title) so no candidate is lost. */
  async deleteJob(accountId: string, jobId: string) {
    await assertEnabled(accountId);
    if (!isId(jobId)) throw HttpError.notFound("Job not found.", undefined, "JOB_NOT_FOUND");
    const doc = await JobOpeningModel.findOneAndDelete({ _id: jobId, accountId }).lean<TJobOpening>();
    if (!doc) throw HttpError.notFound("Job not found.", undefined, "JOB_NOT_FOUND");
    return { id: jobId };
  }

  // ── Applications (dashboard) ──

  async listApplications(accountId: string, query: unknown) {
    await assertEnabled(accountId);
    const { jobId, stage, q, page, limit } = parseApplicationQuery(query);
    const filter = applicationFilter(accountId, jobId, q);

    // Stage counts follow the job and search filters, not the stage one, so the tabs stay useful.
    const stageFilter = stage ? { ...filter, stage } : filter;
    const [docs, total, byStage] = await Promise.all([
      JobApplicationModel.find(stageFilter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .select("-notes.text -history -meta -coverNote")
        .lean(),
      JobApplicationModel.countDocuments(stageFilter),
      JobApplicationModel.aggregate<{ _id: string; n: number }>([
        // aggregate() doesn't cast like find(): ids must be ObjectIds here.
        { $match: { ...filter, accountId: new mongoose.Types.ObjectId(accountId), ...(filter.jobId ? { jobId: new mongoose.Types.ObjectId(String(filter.jobId)) } : {}) } },
        { $group: { _id: "$stage", n: { $sum: 1 } } },
      ]),
    ]);
    const stages = Object.fromEntries(APPLICATION_STAGES.map((s) => [s, 0])) as Record<TApplicationStage, number>;
    for (const row of byStage) if (row._id in stages) stages[row._id as TApplicationStage] = row.n;
    return { docs: docs.map((d) => applicationDto(d)), total, page, limit, stages };
  }

  async getApplication(accountId: string, id: string) {
    await assertEnabled(accountId);
    if (!isId(id)) throw HttpError.notFound("Application not found.", undefined, "APPLICATION_NOT_FOUND");
    const doc = await JobApplicationModel.findOne({ _id: id, accountId }).lean();
    if (!doc) throw HttpError.notFound("Application not found.", undefined, "APPLICATION_NOT_FOUND");
    return applicationDto(doc, { full: true });
  }

  async updateApplication(accountId: string, actor: TActor, id: string, body: unknown) {
    await assertEnabled(accountId);
    if (!isId(id)) throw HttpError.notFound("Application not found.", undefined, "APPLICATION_NOT_FOUND");
    const patch = parseApplicationUpdate(body);
    const current = await JobApplicationModel.findOne({ _id: id, accountId }).select("stage").lean();
    if (!current) throw HttpError.notFound("Application not found.", undefined, "APPLICATION_NOT_FOUND");
    const update: Record<string, unknown> = { $set: patch };
    if (patch.stage && patch.stage !== current.stage) {
      update.$push = { history: { stage: patch.stage, byId: isId(actor.id) ? actor.id : null, byName: await actorName(actor.id), at: new Date() } };
    }
    await JobApplicationModel.updateOne({ _id: id, accountId }, update);
    return this.getApplication(accountId, id);
  }

  async addNote(accountId: string, actor: TActor, id: string, body: unknown) {
    await assertEnabled(accountId);
    if (!isId(id)) throw HttpError.notFound("Application not found.", undefined, "APPLICATION_NOT_FOUND");
    const text = parseNote(body);
    const res = await JobApplicationModel.updateOne(
      { _id: id, accountId },
      { $push: { notes: { text, authorId: isId(actor.id) ? actor.id : null, authorName: await actorName(actor.id) } } },
    );
    if (!res.matchedCount) throw HttpError.notFound("Application not found.", undefined, "APPLICATION_NOT_FOUND");
    return this.getApplication(accountId, id);
  }

  /** For "delete my data" requests: removes the applicant's details for good. */
  async deleteApplication(accountId: string, id: string) {
    await assertEnabled(accountId);
    if (!isId(id)) throw HttpError.notFound("Application not found.", undefined, "APPLICATION_NOT_FOUND");
    const res = await JobApplicationModel.deleteOne({ _id: id, accountId });
    if (!res.deletedCount) throw HttpError.notFound("Application not found.", undefined, "APPLICATION_NOT_FOUND");
    return { id };
  }

  /** Spreadsheet of the applications that match the filters (no paging, up to 5,000). */
  async exportApplications(accountId: string, query: unknown) {
    await assertEnabled(accountId);
    const { jobId, stage, q } = parseApplicationQuery(query);
    const filter = applicationFilter(accountId, jobId, q);
    if (stage) filter.stage = stage;
    const docs = await JobApplicationModel.find(filter).sort({ createdAt: -1 }).limit(5000).lean();
    const head = ["Applied on", "Role", "Name", "Email", "Phone", "Location", "Experience", "Current company", "Notice period", "LinkedIn", "Portfolio", "Stage", "Rating"];
    // A leading = + - @ would run as a formula in Excel: prefix it with '.
    const cell = (v: unknown) => {
      let s = String(v ?? "");
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = docs.map((d) =>
      [new Date(d.createdAt as unknown as string).toISOString().slice(0, 10), d.jobTitle, d.name, d.email, d.phone, d.currentLocation, d.experience, d.currentCompany, d.noticePeriod, d.linkedinUrl, d.portfolioUrl, d.stage, d.rating || ""]
        .map(cell)
        .join(","),
    );
    return `\uFEFF${[head.join(","), ...lines].join("\r\n")}`;
  }

  // ── Settings (dashboard) ──

  async getSettings(accountId: string) {
    await assertEnabled(accountId);
    const [settings, account] = await Promise.all([
      CareersSettingsModel.findOne({ accountId }).lean<Record<string, any>>(),
      AccountModel.findById(accountId).select("email").lean<{ email?: string }>(),
    ]);
    return {
      notifyEmails: settings?.notifyEmails ?? [],
      defaultEmail: account?.email ?? "",
      websiteEnabled: settings?.websiteEnabled !== false,
      careersPageUrl: settings?.careersPageUrl ?? "",
      linkedinAllowed: settings?.linkedinAllowed !== false,
      publicApi: publicApiFor(accountId),
      linkedin: settings?.linkedinAllowed !== false ? linkedinStatusDto(settings as never) : null,
    };
  }

  async updateSettings(accountId: string, body: unknown) {
    await assertEnabled(accountId);
    const input = parseSettings(body);
    const set: Record<string, unknown> = {};
    if (input.notifyEmails) set.notifyEmails = input.notifyEmails;
    if (typeof input.websiteEnabled === "boolean") set.websiteEnabled = input.websiteEnabled;
    if (typeof input.careersPageUrl === "string") set.careersPageUrl = input.careersPageUrl;
    if (Object.keys(set).length) await CareersSettingsModel.updateOne({ accountId }, { $set: set });
    return this.getSettings(accountId);
  }

  // ── Website (public) ──

  async publicJobs(accountId: string) {
    await assertPublic(accountId);
    const jobs = await JobOpeningModel.find(liveFilter(accountId)).sort({ sortOrder: 1, publishedAt: -1 }).lean<TJobOpening[]>();
    return jobs.map(publicJobDto);
  }

  async publicJob(accountId: string, slug: string) {
    await assertPublic(accountId);
    const job = await JobOpeningModel.findOne({ ...liveFilter(accountId), slug: slugify(slug) }).lean<TJobOpening>();
    if (!job) throw HttpError.notFound("This job is no longer open.", undefined, "JOB_NOT_FOUND");
    return publicJobDto(job);
  }

  async apply(accountId: string, body: unknown, file: { originalname: string; buffer: Buffer; size: number } | undefined, meta: { ip: string; userAgent: string }) {
    await assertPublic(accountId);
    const input = parseApplication(body);
    const resume = checkResume(file);

    let job: TJobOpening | null = null;
    if (input.job) {
      job = await JobOpeningModel.findOne({ ...liveFilter(accountId), slug: slugify(input.job) }).lean<TJobOpening>();
      if (!job) throw HttpError.gone("This job is no longer taking applications. Have a look at our other openings.", undefined, "JOB_CLOSED");
    }
    const jobTitle = job?.title ?? GENERAL_APPLICATION;

    // One application per person per role a day: a double click or a refresh doesn't send twice.
    const recent = await JobApplicationModel.exists({ accountId, email: input.email, jobId: job?._id ?? null, createdAt: { $gt: new Date(Date.now() - 24 * 3600_000) } });
    if (recent) throw HttpError.conflict("You've already applied for this role. We'll be in touch if your profile is a match.", undefined, "ALREADY_APPLIED");

    const id = new mongoose.Types.ObjectId();
    const applicant = {
      id: String(id),
      accountId,
      jobTitle,
      name: input.name,
      email: input.email,
      phone: input.phone ?? "",
      currentLocation: input.currentLocation,
      experience: input.experience,
      currentCompany: input.currentCompany,
      noticePeriod: input.noticePeriod,
      linkedinUrl: input.linkedinUrl ?? "",
      portfolioUrl: input.portfolioUrl ?? "",
      coverNote: input.coverNote,
    };
    const fileName = resumeFileName(input.name, jobTitle, resume.ext);

    // The resume exists only in this email, so if it can't go to HR the application isn't saved
    // and the applicant is asked to try again.
    let sent: { to: string[] };
    try {
      sent = await sendApplicationToHr(applicant, { fileName, content: file!.buffer, contentType: resume.contentType }, { to: await notifyEmailsFor(accountId) });
    } catch (error) {
      logger.error("Careers: application email to HR failed", { error: error instanceof Error ? error.message : String(error) });
      throw HttpError.internal("We couldn't send your application just now. Please try again in a few minutes.", undefined, "APPLICATION_SEND_FAILED");
    }

    await JobApplicationModel.create({
      _id: id,
      accountId,
      jobId: job?._id ?? null,
      jobTitle,
      name: applicant.name,
      email: applicant.email,
      phone: applicant.phone,
      currentLocation: applicant.currentLocation,
      experience: applicant.experience,
      currentCompany: applicant.currentCompany,
      noticePeriod: applicant.noticePeriod,
      linkedinUrl: applicant.linkedinUrl,
      portfolioUrl: applicant.portfolioUrl,
      coverNote: applicant.coverNote,
      resume: { fileName, size: resume.size, contentType: resume.contentType, emailedTo: sent.to, emailedAt: new Date() },
      stage: "new",
      history: [{ stage: "new", byName: "Website", at: new Date() }],
      consentAt: new Date(),
      source: { page: input.page, referrer: input.referrer, utmSource: input.utmSource, utmMedium: input.utmMedium, utmCampaign: input.utmCampaign },
      // The IP is stored shortened, like a lead's (maskIp).
      meta: { ip: maskIp(meta.ip), userAgent: meta.userAgent.slice(0, 300) },
    });

    void sendApplicantConfirmation(applicant).catch(() => undefined);
    return { id: String(id), jobTitle };
  }
}

export const careersService = new CareersService();
