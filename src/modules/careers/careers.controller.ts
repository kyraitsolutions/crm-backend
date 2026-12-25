import type { NextFunction, Request, Response } from "express";
import multer from "multer";

import redisClient from "../../config/redis.js";
import { handleRouteError } from "../../utils/asyncHandler.js";
import { HttpError } from "../../utils/http.error.js";
import httpResponse from "../../utils/http.response.js";
import logger from "../../utils/logger.js";
import { routeParam } from "../../utils/route-param.js";
import { RESUME_MAX_BYTES } from "./careers.dto.js";
import { careersAccessFor, careersService, type TActor } from "./careers.service.js";
import { linkedinService } from "./linkedin/linkedin.service.js";

const APPLY_LIMIT = 5; // per visitor per hour
const APPLY_WINDOW_MS = 60 * 60_000;

/** The resume stays in memory just long enough to be emailed to HR. */
export const resumeUpload = (req: Request, res: Response, next: NextFunction) =>
  multer({ storage: multer.memoryStorage(), limits: { fileSize: RESUME_MAX_BYTES, files: 1, fields: 30, fieldSize: 16 * 1024 } }).single("resume")(req, res, (error: unknown) => {
    if (!error) return next();
    if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
      return next(HttpError.badRequest("Your resume is over 5 MB. Please attach a smaller file.", { fields: { resume: "Up to 5 MB." } }, "RESUME_TOO_LARGE"));
    }
    return next(HttpError.badRequest("We couldn't read the form. Please try again.", undefined, "APPLICATION_INVALID"));
  });

const actor = (req: Request): TActor => ({ id: String(req.user?.id ?? ""), organizationId: req.user?.organizationId ? String(req.user.organizationId) : null });
const account = (req: Request) => routeParam(req.params.accountId);

/** Wraps a handler so every one reports errors the same way. */
const route =
  (name: string, fn: (req: Request, res: Response) => Promise<void>) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (error) {
      handleRouteError(`CareersController.${name}`, error, next, req);
    }
  };

export class CareersController {
  enabled = route("enabled", async (req, res) => {
    httpResponse(req, res, 200, "Careers", { doc: await careersAccessFor(account(req)) });
  });

  // ── LinkedIn ──
  linkedinStatus = route("linkedinStatus", async (req, res) => {
    httpResponse(req, res, 200, "LinkedIn", { doc: await linkedinService.status(account(req)) });
  });

  linkedinConnect = route("linkedinConnect", async (req, res) => {
    httpResponse(req, res, 200, "Continue on LinkedIn", { doc: await linkedinService.connectUrl(account(req), actor(req).id) });
  });

  linkedinAuthor = route("linkedinAuthor", async (req, res) => {
    httpResponse(req, res, 200, "Saved", { doc: await linkedinService.setAuthor(account(req), req.body?.author) });
  });

  linkedinDisconnect = route("linkedinDisconnect", async (req, res) => {
    httpResponse(req, res, 200, "LinkedIn disconnected", { doc: await linkedinService.disconnect(account(req)) });
  });

  linkedinPreview = route("linkedinPreview", async (req, res) => {
    httpResponse(req, res, 200, "Post preview", { doc: await linkedinService.preview(account(req), routeParam(req.params.jobId)) });
  });

  linkedinShare = route("linkedinShare", async (req, res) => {
    const doc = await linkedinService.shareJob(account(req), routeParam(req.params.jobId), actor(req).id, req.body ?? {});
    httpResponse(req, res, 201, "Posted on LinkedIn", { doc });
  });

  /** LinkedIn sends the browser back here after sign-in; we send it on to the dashboard. */
  linkedinCallback = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = req.query as Record<string, string | undefined>;
      const pick = (v: unknown) => (typeof v === "string" ? v : undefined);
      const to = await linkedinService.handleCallback({ code: pick(q.code), state: pick(q.state), error: pick(q.error), error_description: pick(q.error_description) });
      res.redirect(302, to);
    } catch (error) {
      handleRouteError("CareersController.linkedinCallback", error, next, req);
    }
  };

  listJobs = route("listJobs", async (req, res) => {
    httpResponse(req, res, 200, "Jobs", await careersService.listJobs(account(req)));
  });

  getJob = route("getJob", async (req, res) => {
    httpResponse(req, res, 200, "Job", { doc: await careersService.getJob(account(req), routeParam(req.params.jobId)) });
  });

  createJob = route("createJob", async (req, res) => {
    const doc = await careersService.createJob(account(req), actor(req), req.body);
    httpResponse(req, res, 201, doc.status === "open" ? "Job is live on the website" : "Job saved as a draft", { doc });
  });

  updateJob = route("updateJob", async (req, res) => {
    const doc = await careersService.updateJob(account(req), actor(req), routeParam(req.params.jobId), req.body);
    httpResponse(req, res, 200, "Job saved", { doc });
  });

  deleteJob = route("deleteJob", async (req, res) => {
    httpResponse(req, res, 200, "Job deleted", { doc: await careersService.deleteJob(account(req), routeParam(req.params.jobId)) });
  });

  listApplications = route("listApplications", async (req, res) => {
    httpResponse(req, res, 200, "Applications", await careersService.listApplications(account(req), req.query));
  });

  exportApplications = route("exportApplications", async (req, res) => {
    const csv = await careersService.exportApplications(account(req), req.query);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="applications-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).send(csv);
  });

  getApplication = route("getApplication", async (req, res) => {
    httpResponse(req, res, 200, "Application", { doc: await careersService.getApplication(account(req), routeParam(req.params.applicationId)) });
  });

  updateApplication = route("updateApplication", async (req, res) => {
    const doc = await careersService.updateApplication(account(req), actor(req), routeParam(req.params.applicationId), req.body);
    httpResponse(req, res, 200, "Application updated", { doc });
  });

  addNote = route("addNote", async (req, res) => {
    const doc = await careersService.addNote(account(req), actor(req), routeParam(req.params.applicationId), req.body);
    httpResponse(req, res, 201, "Note added", { doc });
  });

  deleteApplication = route("deleteApplication", async (req, res) => {
    httpResponse(req, res, 200, "Application deleted", { doc: await careersService.deleteApplication(account(req), routeParam(req.params.applicationId)) });
  });

  getSettings = route("getSettings", async (req, res) => {
    httpResponse(req, res, 200, "Careers settings", { doc: await careersService.getSettings(account(req)) });
  });

  updateSettings = route("updateSettings", async (req, res) => {
    httpResponse(req, res, 200, "Settings saved", { doc: await careersService.updateSettings(account(req), req.body) });
  });

  // ── Website ──

  publicJobs = route("publicJobs", async (req, res) => {
    const docs = await careersService.publicJobs(account(req));
    res.setHeader("Cache-Control", "public, max-age=60");
    httpResponse(req, res, 200, "Jobs", { docs });
  });

  publicJob = route("publicJob", async (req, res) => {
    const doc = await careersService.publicJob(account(req), routeParam(req.params.slug));
    res.setHeader("Cache-Control", "public, max-age=60");
    httpResponse(req, res, 200, "Job", { doc });
  });

  apply = route("apply", async (req, res) => {
    // Bots fill every input, including the hidden "website" one: pretend it worked.
    if (typeof req.body?.website === "string" && req.body.website.trim()) {
      httpResponse(req, res, 201, "Application received", { doc: { id: "", jobTitle: "" } });
      return;
    }
    const ip = req.ip || "unknown";
    let count = 0;
    try {
      count = await redisClient.incrementRateLimit(`careers:apply:${ip}`, APPLY_WINDOW_MS);
    } catch (error) {
      logger.warn("Careers apply rate limit unavailable", { error: error instanceof Error ? error.message : String(error) });
    }
    if (count > APPLY_LIMIT) throw HttpError.tooManyRequests("Too many applications from this connection. Please try again in an hour.", undefined, "APPLICATION_RATE_LIMITED");
    const doc = await careersService.apply(account(req), req.body, req.file, { ip, userAgent: req.get("user-agent") || "" });
    httpResponse(req, res, 201, "Application received", { doc });
  });
}
