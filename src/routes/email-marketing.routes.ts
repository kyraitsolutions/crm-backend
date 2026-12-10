import express, { Router } from "express";
import { EmailMarketingController } from "../controllers/email-marketing.controller.js";
import { EmailTrackingController } from "../controllers/email-tracking.controller.js";
import { EmailMarketingPlusController, groupUpload } from "../controllers/email-marketing-plus.controller.js";
import { AuthMiddleware } from "../middleware/auth.middleware.js";
import { requirePermission } from "../middleware/authorization.middleware.js";
import { accountGuard } from "../modules/integrations/middleware/account-guard.js";

export class EmailMarketingRouter {
  public router: Router;
  private controller = new EmailMarketingController();
  private tracking = new EmailTrackingController();
  private plus = new EmailMarketingPlusController();

  constructor() {
    this.router = Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.initializePlusRoutes();
    this.router.post(
      "/webhooks/ses",
      // SNS sends JSON with Content-Type text/plain.
      express.text({ type: ["text/plain", "application/json"], limit: "256kb" }),
      this.controller.sesWebhook.bind(this.controller),
    );

    this.router.get(
      "/:accountId/overview",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.view"),
      this.plus.overview,
    );
    this.router.get(
      "/:accountId/campaigns",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.view"),
      this.controller.list.bind(this.controller),
    );
    this.router.post(
      "/:accountId/campaigns",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.create"),
      this.controller.create.bind(this.controller),
    );
    this.router.get(
      "/:accountId/campaigns/:id",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.view"),
      this.controller.getOne.bind(this.controller),
    );
    this.router.patch(
      "/:accountId/campaigns/:id",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.edit"),
      this.controller.update.bind(this.controller),
    );
    this.router.delete(
      "/:accountId/campaigns/:id",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.delete"),
      this.controller.remove.bind(this.controller),
    );
    this.router.post(
      "/:accountId/campaigns/:id/send",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.send"),
      this.controller.send.bind(this.controller),
    );
    this.router.post(
      "/:accountId/campaigns/:id/schedule",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.send"),
      this.controller.schedule.bind(this.controller),
    );
    this.router.post(
      "/:accountId/campaigns/:id/pause",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.edit"),
      this.controller.pause.bind(this.controller),
    );
    this.router.post(
      "/:accountId/campaigns/:id/cancel",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.edit"),
      this.controller.cancel.bind(this.controller),
    );
    this.router.post(
      "/:accountId/campaigns/:id/test",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.send"),
      this.controller.test.bind(this.controller),
    );
    this.router.get(
      "/:accountId/campaigns/:id/analytics",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.view"),
      this.controller.analytics.bind(this.controller),
    );
    this.router.get(
      "/:accountId/campaigns/:id/recipients",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.view"),
      this.controller.recipients.bind(this.controller),
    );
    this.router.post(
      "/:accountId/audiences/preview",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.view"),
      this.controller.previewAudience.bind(this.controller),
    );
    this.router.get(
      "/:accountId/templates",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.view"),
      this.controller.templates.bind(this.controller),
    );
    this.router.post(
      "/:accountId/templates",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.create"),
      this.controller.createTemplate.bind(this.controller),
    );
    this.router.patch(
      "/:accountId/templates/:templateId",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.edit"),
      this.controller.updateTemplate.bind(this.controller),
    );
    this.router.delete(
      "/:accountId/templates/:templateId",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.delete"),
      this.controller.deleteTemplate.bind(this.controller),
    );
    this.router.post(
      "/:accountId/templates/:templateId/duplicate",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.create"),
      this.controller.duplicateTemplate.bind(this.controller),
    );
    this.router.get(
      "/:accountId/suppression",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.view"),
      this.controller.suppression.bind(this.controller),
    );
    this.router.post(
      "/:accountId/suppression",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.edit"),
      this.controller.addSuppression.bind(this.controller),
    );
    this.router.delete(
      "/:accountId/suppression/:suppressionId",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.edit"),
      this.controller.removeSuppression.bind(this.controller),
    );
  }

  /** Groups, reports, deliverability, automations, signatures (N8). Every route checks the workspace. */
  private initializePlusRoutes() {
    const auth = [AuthMiddleware.authenticate, accountGuard("params")];
    const view = requirePermission("emailMarketing.view");
    const create = requirePermission("emailMarketing.create");
    const edit = requirePermission("emailMarketing.edit");
    const remove = requirePermission("emailMarketing.delete");
    // Signatures and pictures are used by the compose window too (leads / contacts).
    const composer = requirePermission(["leads.edit", "contacts.edit", "emailMarketing.send", "emailMarketing.create"]);
    const r = this.router;
    const p = this.plus;

    r.get("/:accountId/campaigns/:id/report", ...auth, view, p.report);
    r.get("/:accountId/campaigns/:id/recipients/export", ...auth, view, p.exportRecipients);
    r.get("/:accountId/campaigns/:id/recipients/:recipientId/timeline", ...auth, view, p.recipientTimeline);
    r.get("/:accountId/deliverability", ...auth, view, p.deliverability);
    r.post("/:accountId/deliverability/setup", ...auth, edit, p.setUpDomain);

    r.get("/:accountId/groups", ...auth, view, p.groups);
    r.post("/:accountId/groups", ...auth, create, p.createGroup);
    r.post("/:accountId/groups/preview", ...auth, create, groupUpload, p.previewImport);
    r.get("/:accountId/groups/:groupId", ...auth, view, p.group);
    r.patch("/:accountId/groups/:groupId", ...auth, edit, p.updateGroup);
    r.delete("/:accountId/groups/:groupId", ...auth, remove, p.deleteGroup);
    r.get("/:accountId/groups/:groupId/members", ...auth, view, p.members);
    r.post("/:accountId/groups/:groupId/members/remove", ...auth, edit, p.removeMembers);
    r.post("/:accountId/groups/:groupId/import/file", ...auth, edit, groupUpload, p.importFile);
    r.post("/:accountId/groups/:groupId/import/sheet", ...auth, edit, p.importSheet);
    r.post("/:accountId/groups/:groupId/import/contacts", ...auth, edit, p.importContacts);
    r.post("/:accountId/groups/:groupId/import/paste", ...auth, edit, p.importPaste);
    r.post("/:accountId/groups/:groupId/verify", ...auth, edit, p.verifyGroup);
    r.get("/:accountId/groups/:groupId/export", ...auth, view, p.exportGroup);

    r.get("/:accountId/automations", ...auth, view, p.automations);
    r.post("/:accountId/automations", ...auth, create, p.createAutomation);
    r.get("/:accountId/automations/:automationId", ...auth, view, p.automation);
    r.patch("/:accountId/automations/:automationId", ...auth, edit, p.updateAutomation);
    r.delete("/:accountId/automations/:automationId", ...auth, remove, p.deleteAutomation);
    r.post("/:accountId/automations/:automationId/publish", ...auth, requirePermission("emailMarketing.send"), p.publishAutomation);
    r.post("/:accountId/automations/:automationId/pause", ...auth, edit, p.pauseAutomation);
    r.get("/:accountId/automations/:automationId/runs", ...auth, view, p.automationRuns);

    r.get("/:accountId/signatures", ...auth, composer, p.signatures);
    r.post("/:accountId/signatures", ...auth, composer, p.createSignature);
    r.patch("/:accountId/signatures/:signatureId", ...auth, composer, p.updateSignature);
    r.delete("/:accountId/signatures/:signatureId", ...auth, composer, p.deleteSignature);
    r.post("/:accountId/images", ...auth, composer, p.imageUrl);
  }

  public getRouter() {
    return this.router;
  }

  public getTrackingRouter() {
    const router = Router();
    router.get("/o/:id", this.tracking.open.bind(this.tracking));
    router.get("/c/:id", this.tracking.click.bind(this.tracking));
    router.get("/u/:id", this.tracking.unsubscribePage.bind(this.tracking));
    router.post("/u/:id", this.tracking.unsubscribePage.bind(this.tracking));
    router.get("/track/open/:token", this.tracking.open.bind(this.tracking));
    router.get("/track/click/:token", this.tracking.click.bind(this.tracking));
    router.get("/unsubscribe/:token", this.tracking.unsubscribePage.bind(this.tracking));
    router.post("/unsubscribe/:token", this.tracking.unsubscribePage.bind(this.tracking));
    return router;
  }
}
