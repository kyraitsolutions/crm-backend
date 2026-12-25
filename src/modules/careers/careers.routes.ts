import { Router } from "express";

import { AuthMiddleware } from "../../middleware/auth.middleware.js";
import { requirePermission } from "../../middleware/authorization.middleware.js";
import { CareersController, resumeUpload } from "./careers.controller.js";

// Dashboard (signed in, careers.* permissions; 404 unless Kyra has switched careers on for the
// workspace: CareersSettings.enabled, see npm run careers:enable):
//   GET    /careers/:accountId/enabled                         { enabled } (any signed-in member)
//   GET    /careers/:accountId/jobs                            jobs + application counts
//   POST   /careers/:accountId/jobs                            create
//   GET    /careers/:accountId/jobs/:jobId
//   PATCH  /careers/:accountId/jobs/:jobId                     edit, open / close
//   DELETE /careers/:accountId/jobs/:jobId                     applications are kept
//   GET    /careers/:accountId/applications?jobId=&stage=&q=&page=&limit=
//   GET    /careers/:accountId/applications/export             CSV of the same filter
//   GET    /careers/:accountId/applications/:applicationId
//   PATCH  /careers/:accountId/applications/:applicationId     { stage?, rating? }
//   POST   /careers/:accountId/applications/:applicationId/notes  { text }
//   DELETE /careers/:accountId/applications/:applicationId
//   GET    /careers/:accountId/settings                        { notifyEmails, defaultEmail }
//   PUT    /careers/:accountId/settings                        { notifyEmails?, websiteEnabled?, careersPageUrl? }
//   GET    /careers/:accountId/linkedin                        connection (no tokens), who can post
//   POST   /careers/:accountId/linkedin/connect                { url } LinkedIn sign-in address
//   PUT    /careers/:accountId/linkedin/author                 { author } profile or company Page URN
//   DELETE /careers/:accountId/linkedin                        disconnect
//   GET    /careers/:accountId/jobs/:jobId/linkedin            suggested post text, link, last post
//   POST   /careers/:accountId/jobs/:jobId/linkedin            { text, author? } publish (open jobs only)
// Website (no sign-in; 404 unless careers is on for the workspace):
//   GET  /public/careers/:accountId/jobs          open jobs
//   GET  /public/careers/:accountId/jobs/:slug    one open job (404 when closed)
//   POST /public/careers/:accountId/apply         multipart: fields + "resume" (PDF/DOC/DOCX ≤ 5 MB)
//   GET  /public/careers/linkedin/callback        LinkedIn's return after sign-in (signed state)
// Website routes also answer 404 when the workspace switched its careers page off (websiteEnabled).

export class CareersRouter {
  public router = Router();
  private c = new CareersController();

  constructor() {
    const c = this.c;
    const view = [AuthMiddleware.authenticate, requirePermission("careers.view")];
    const edit = [AuthMiddleware.authenticate, requirePermission("careers.edit")];

    this.router.get("/:accountId/enabled", AuthMiddleware.authenticate, c.enabled);
    this.router.get("/:accountId/jobs", ...view, c.listJobs);
    this.router.post("/:accountId/jobs", ...edit, c.createJob);
    this.router.get("/:accountId/jobs/:jobId", ...view, c.getJob);
    this.router.patch("/:accountId/jobs/:jobId", ...edit, c.updateJob);
    this.router.delete("/:accountId/jobs/:jobId", ...edit, c.deleteJob);

    this.router.get("/:accountId/applications", ...view, c.listApplications);
    this.router.get("/:accountId/applications/export", ...view, c.exportApplications);
    this.router.get("/:accountId/applications/:applicationId", ...view, c.getApplication);
    this.router.patch("/:accountId/applications/:applicationId", ...edit, c.updateApplication);
    this.router.post("/:accountId/applications/:applicationId/notes", ...edit, c.addNote);
    this.router.delete("/:accountId/applications/:applicationId", ...edit, c.deleteApplication);

    this.router.get("/:accountId/settings", ...view, c.getSettings);
    this.router.put("/:accountId/settings", ...edit, c.updateSettings);

    this.router.get("/:accountId/linkedin", ...view, c.linkedinStatus);
    this.router.post("/:accountId/linkedin/connect", ...edit, c.linkedinConnect);
    this.router.put("/:accountId/linkedin/author", ...edit, c.linkedinAuthor);
    this.router.delete("/:accountId/linkedin", ...edit, c.linkedinDisconnect);
    this.router.get("/:accountId/jobs/:jobId/linkedin", ...edit, c.linkedinPreview);
    this.router.post("/:accountId/jobs/:jobId/linkedin", ...edit, c.linkedinShare);
  }

  public getRouter(): Router {
    return this.router;
  }
}

export class PublicCareersRouter {
  public router = Router();
  private c = new CareersController();

  constructor() {
    // Before "/:accountId/…" so "linkedin" isn't read as a workspace id.
    this.router.get("/linkedin/callback", this.c.linkedinCallback);
    this.router.get("/:accountId/jobs", this.c.publicJobs);
    this.router.get("/:accountId/jobs/:slug", this.c.publicJob);
    this.router.post("/:accountId/apply", resumeUpload, this.c.apply);
  }

  public getRouter(): Router {
    return this.router;
  }
}
