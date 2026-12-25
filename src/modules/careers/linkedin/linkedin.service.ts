import jwt from "jsonwebtoken";
import mongoose from "mongoose";

import { config } from "../../../config/index.js";
import { HttpError } from "../../../utils/http.error.js";
import logger from "../../../utils/logger.js";
import { SecretBox } from "../../../utils/secret-box.util.js";
import { CareersSettingsModel } from "../models/careers-settings.model.js";
import { JobOpeningModel, type TJobOpening } from "../models/job-opening.model.js";
import {
  assertLinkedinConfigured,
  authorizeUrl,
  createPost,
  exchangeCode,
  fetchAdminOrganizations,
  fetchMember,
  linkedinConfig,
  refreshTokens,
  type TLinkedinTokens,
} from "./linkedin.client.js";

// A workspace connects one LinkedIn account (Careers › Settings) and shares jobs from the job
// list or right after publishing one. Kyra decides who may (admin › Careers & hiring ›
// LinkedIn); tokens are stored encrypted and never sent to the browser.

const PURPOSE = "linkedin-token";
const STATE_AUDIENCE = "kyra-linkedin-connect";

type TStoredLinkedin = {
  memberId?: string;
  memberName?: string;
  memberEmail?: string;
  memberPicture?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: Date | null;
  refreshExpiresAt?: Date | null;
  scopes?: string[];
  organizations?: { urn: string; name: string }[];
  author?: string;
  connectedAt?: Date | null;
  connectedBy?: string;
};

type TSettingsDoc = { enabled?: boolean; linkedinAllowed?: boolean; careersPageUrl?: string; linkedin?: TStoredLinkedin | null };

async function settingsOf(accountId: string) {
  return CareersSettingsModel.findOne({ accountId }).lean<TSettingsDoc>();
}

async function assertAllowed(accountId: string) {
  const settings = await settingsOf(accountId);
  if (!settings?.enabled) throw HttpError.notFound("Careers isn't switched on for this workspace.", undefined, "CAREERS_NOT_ENABLED");
  if (settings.linkedinAllowed === false) throw HttpError.forbidden("LinkedIn posting is turned off for this workspace. Contact Kyra to turn it on.", undefined, "LINKEDIN_NOT_ALLOWED");
  return settings;
}

const personUrn = (memberId: string) => `urn:li:person:${memberId}`;
const expired = (date?: Date | null) => Boolean(date && new Date(date).getTime() <= Date.now() + 60_000);

/** What the dashboard shows: never the tokens. */
export function linkedinStatusDto(settings: TSettingsDoc | null) {
  const li = settings?.linkedin;
  const connected = Boolean(li?.accessToken && li.memberId);
  const authors = connected
    ? [{ urn: personUrn(li!.memberId!), name: li!.memberName || "My profile", kind: "person" as const }, ...(li!.organizations ?? []).map((o) => ({ urn: o.urn, name: o.name, kind: "organization" as const }))]
    : [];
  return {
    configured: linkedinConfig.configured,
    allowed: settings?.linkedinAllowed !== false,
    orgPosting: linkedinConfig.orgPosting,
    connected,
    expired: connected ? expired(li!.expiresAt) && !(li!.refreshToken && !expired(li!.refreshExpiresAt)) : false,
    member: connected ? { name: li!.memberName || "", email: li!.memberEmail || "", picture: li!.memberPicture || "" } : null,
    expiresAt: connected ? li!.expiresAt ?? null : null,
    connectedAt: connected ? li!.connectedAt ?? null : null,
    authors,
    author: connected ? li!.author || authors[0]?.urn || "" : "",
  };
}

/** The address of a job on the workspace's website, for the post's link card. Empty when unknown. */
export function jobPageUrl(careersPageUrl: string | undefined, slug: string) {
  const base = String(careersPageUrl || "").trim();
  if (!/^https?:\/\//i.test(base)) return "";
  if (base.includes("{slug}")) return base.replace("{slug}", encodeURIComponent(slug));
  return `${base.replace(/\/+$/, "")}/${encodeURIComponent(slug)}`;
}

/** The suggested post text; the team can edit it before posting. */
export function defaultPostText(job: Pick<TJobOpening, "title" | "department" | "type" | "location" | "experience" | "salary" | "overview" | "skills">, link: string) {
  const facts = [job.type, job.location, job.experience ? `${job.experience} experience` : "", job.salary].filter(Boolean).join(" · ");
  const overview = String(job.overview || "").trim();
  const skills = (job.skills ?? []).slice(0, 6);
  const tags = ["hiring", ...(job.department ? [String(job.department).replace(/[^A-Za-z0-9]/g, "")] : [])].filter(Boolean).map((t) => `#${t}`);
  return [
    `We're hiring: ${job.title}${job.department ? ` (${job.department})` : ""}`,
    facts,
    overview ? (overview.length > 600 ? `${overview.slice(0, 597)}…` : overview) : "",
    skills.length ? `Skills: ${skills.join(", ")}` : "",
    link ? `Apply here: ${link}` : "Send us your resume to apply.",
    tags.join(" "),
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 2900);
}

export const linkedinService = {
  async status(accountId: string) {
    const settings = await assertAllowed(accountId);
    return linkedinStatusDto(settings);
  },

  /** The LinkedIn sign-in address. `state` ties the answer to this workspace and person for 10 minutes. */
  async connectUrl(accountId: string, userId: string) {
    await assertAllowed(accountId);
    assertLinkedinConfigured();
    const state = jwt.sign({ a: accountId, u: userId }, config.auth.jwtSecret, { audience: STATE_AUDIENCE, expiresIn: "10m" });
    return { url: authorizeUrl(state) };
  },

  /**
   * LinkedIn sends the member back here (no Kyra sign-in on this request: the signed state says
   * which workspace). Returns where to send the browser in the dashboard.
   */
  async handleCallback(query: { code?: string; state?: string; error?: string; error_description?: string }) {
    const front = String(config.url.frontendUrl || "").replace(/\/+$/, "");
    let claims: { a?: string; u?: string } = {};
    const back = (outcome: string, reason?: string) => {
      const page = claims.a && mongoose.isValidObjectId(claims.a) ? `/dashboard/account/${claims.a}/careers/settings` : "/dashboard";
      return `${front}${page}?linkedin=${outcome}${reason ? `&reason=${encodeURIComponent(reason.slice(0, 200))}` : ""}`;
    };
    try {
      claims = jwt.verify(String(query.state || ""), config.auth.jwtSecret, { audience: STATE_AUDIENCE }) as { a?: string; u?: string };
    } catch {
      return back("error", "The LinkedIn sign-in took too long or came from another browser. Please connect again.");
    }
    if (query.error) return back("error", query.error === "user_cancelled_authorize" || query.error === "user_cancelled_login" ? "LinkedIn sign-in was cancelled." : query.error_description || "LinkedIn refused the sign-in.");
    if (!query.code || !claims.a || !mongoose.isValidObjectId(claims.a)) return back("error", "LinkedIn didn't send a sign-in code. Please connect again.");
    try {
      await assertAllowed(claims.a);
      const tokens = await exchangeCode(String(query.code));
      await this.saveConnection(claims.a, String(claims.u || ""), tokens);
      return back("connected");
    } catch (error) {
      logger.warn("LINKEDIN_CONNECT_FAILED", { accountId: claims.a, error: (error as Error).message });
      return back("error", (error as Error).message);
    }
  },

  async saveConnection(accountId: string, userId: string, tokens: TLinkedinTokens) {
    const member = await fetchMember(tokens.accessToken);
    const organizations = await fetchAdminOrganizations(tokens.accessToken).catch(() => []);
    const previous = (await settingsOf(accountId))?.linkedin;
    const keepAuthor = previous?.author && (previous.author === personUrn(member.id) || organizations.some((o) => o.urn === previous.author));
    const now = Date.now();
    const linkedin: TStoredLinkedin = {
      memberId: member.id,
      memberName: member.name,
      memberEmail: member.email,
      memberPicture: member.picture,
      accessToken: SecretBox.seal(tokens.accessToken, PURPOSE),
      refreshToken: tokens.refreshToken ? SecretBox.seal(tokens.refreshToken, PURPOSE) : "",
      expiresAt: tokens.expiresIn ? new Date(now + tokens.expiresIn * 1000) : null,
      refreshExpiresAt: tokens.refreshExpiresIn ? new Date(now + tokens.refreshExpiresIn * 1000) : null,
      scopes: tokens.scopes,
      organizations,
      author: keepAuthor ? previous!.author : personUrn(member.id),
      connectedAt: new Date(),
      connectedBy: userId,
    };
    await CareersSettingsModel.updateOne({ accountId }, { $set: { linkedin } });
  },

  async setAuthor(accountId: string, author: unknown) {
    const settings = await assertAllowed(accountId);
    const status = linkedinStatusDto(settings);
    if (!status.connected) throw HttpError.conflict("Connect LinkedIn first.", undefined, "LINKEDIN_NOT_CONNECTED");
    const urn = String(author || "");
    if (!status.authors.some((a) => a.urn === urn)) throw HttpError.badRequest("Pick your profile or one of your company Pages.", { fields: { author: "Not one of your LinkedIn profiles or Pages." } }, "LINKEDIN_AUTHOR_INVALID");
    await CareersSettingsModel.updateOne({ accountId }, { $set: { "linkedin.author": urn } });
    return this.status(accountId);
  },

  async disconnect(accountId: string) {
    const settings = await settingsOf(accountId);
    if (!settings?.enabled) throw HttpError.notFound("Careers isn't switched on for this workspace.", undefined, "CAREERS_NOT_ENABLED");
    await CareersSettingsModel.updateOne({ accountId }, { $set: { linkedin: null } });
    return linkedinStatusDto({ ...settings, linkedin: null });
  },

  /** A usable access token, refreshed when LinkedIn gave the app refresh tokens. */
  async accessTokenFor(accountId: string, li: TStoredLinkedin) {
    if (!expired(li.expiresAt)) {
      const token = SecretBox.open(li.accessToken, PURPOSE);
      if (token) return token;
    }
    const refresh = SecretBox.open(li.refreshToken, PURPOSE);
    if (refresh && !expired(li.refreshExpiresAt)) {
      const tokens = await refreshTokens(refresh);
      const now = Date.now();
      await CareersSettingsModel.updateOne(
        { accountId },
        {
          $set: {
            "linkedin.accessToken": SecretBox.seal(tokens.accessToken, PURPOSE),
            "linkedin.expiresAt": tokens.expiresIn ? new Date(now + tokens.expiresIn * 1000) : null,
            ...(tokens.refreshToken
              ? { "linkedin.refreshToken": SecretBox.seal(tokens.refreshToken, PURPOSE), "linkedin.refreshExpiresAt": tokens.refreshExpiresIn ? new Date(now + tokens.refreshExpiresIn * 1000) : null }
              : {}),
          },
        },
      );
      return tokens.accessToken;
    }
    throw HttpError.unauthorized("Your LinkedIn connection has expired (LinkedIn signs apps out after 60 days). Reconnect LinkedIn in Careers › Settings.", undefined, "LINKEDIN_RECONNECT");
  },

  /** The post the dialog starts from: text, link and who will post. */
  async preview(accountId: string, jobId: string) {
    const settings = await assertAllowed(accountId);
    const job = await findJob(accountId, jobId);
    const link = jobPageUrl(settings.careersPageUrl, job.slug);
    return { text: defaultPostText(job, link), link, status: linkedinStatusDto(settings), lastPost: job.linkedinPost ?? null };
  },

  async shareJob(accountId: string, jobId: string, userId: string, body: { text?: unknown; author?: unknown }) {
    const settings = await assertAllowed(accountId);
    const status = linkedinStatusDto(settings);
    if (!status.connected || !settings.linkedin) throw HttpError.conflict("Connect LinkedIn in Careers › Settings first.", undefined, "LINKEDIN_NOT_CONNECTED");
    const job = await findJob(accountId, jobId);
    if (job.status !== "open") throw HttpError.conflict("Publish the job first: only open jobs can be shared.", undefined, "JOB_NOT_OPEN");

    const text = String(body.text ?? "").trim();
    if (!text) throw HttpError.badRequest("Write the post text.", { fields: { text: "Required." } }, "LINKEDIN_TEXT_REQUIRED");
    if (text.length > 3000) throw HttpError.badRequest("LinkedIn posts can be up to 3,000 characters.", { fields: { text: "Up to 3,000 characters." } }, "LINKEDIN_TEXT_TOO_LONG");
    const author = String(body.author || status.author);
    const chosen = status.authors.find((a) => a.urn === author);
    if (!chosen) throw HttpError.badRequest("Pick your profile or one of your company Pages.", { fields: { author: "Not available." } }, "LINKEDIN_AUTHOR_INVALID");

    const accessToken = await this.accessTokenFor(accountId, settings.linkedin);
    const link = jobPageUrl(settings.careersPageUrl, job.slug);
    const post = await createPost({ accessToken, author, text, link: link || undefined, title: job.title, description: [job.type, job.location].filter(Boolean).join(" · ") });
    const linkedinPost = { urn: post.urn, url: post.url, author, authorName: chosen.name, postedAt: new Date(), postedBy: userId };
    await JobOpeningModel.updateOne({ _id: job._id }, { $set: { linkedinPost } });
    return linkedinPost;
  },
};

async function findJob(accountId: string, jobId: string) {
  if (!mongoose.isValidObjectId(jobId)) throw HttpError.notFound("Job not found.", undefined, "JOB_NOT_FOUND");
  const job = await JobOpeningModel.findOne({ _id: jobId, accountId }).lean<TJobOpening>();
  if (!job) throw HttpError.notFound("Job not found.", undefined, "JOB_NOT_FOUND");
  return job;
}
