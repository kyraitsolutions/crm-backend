import { Router } from "express";
import { WebhookController } from "../controller/webhook.controller.js";
import { AuthMiddleware } from "../../../middleware/auth.middleware.js";
import { requirePermission } from "../../../middleware/authorization.middleware.js";
import { WebhookMiddleware } from "../middleware/webhook.middleware.js";

// /webhook/:accountId/tokens            GET list (+ plan usage) · POST create {name, description?}
// /webhook/:accountId/tokens/:tokenId   PATCH {name?, description?, isActive?} · DELETE
// /webhook/:accountId/tokens/reveal-code   POST: email a code to the signed-in user
// /webhook/:accountId/tokens/:tokenId/reveal  POST {otp?}: the full token
// /webhook/:accountId/lead              POST with "Authorization: Bearer <token>" (public)
// Replaces GET/POST /:accountId/token (one token per workspace, overwritten on every POST).

export class WebhookRouter {
  public router: Router;
  private webhookController = new WebhookController();

  constructor() {
    this.router = Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    const c = this.webhookController;
    const view = [AuthMiddleware.authenticate, requirePermission("webhooks.view")];
    const edit = [AuthMiddleware.authenticate, requirePermission("webhooks.edit")];

    this.router.get("/:accountId/tokens", ...view, c.listTokens);
    this.router.post("/:accountId/tokens", ...edit, c.createToken);
    this.router.post("/:accountId/tokens/reveal-code", ...edit, c.sendRevealCode);
    this.router.post("/:accountId/tokens/:tokenId/reveal", ...edit, c.revealToken);
    this.router.patch("/:accountId/tokens/:tokenId", ...edit, c.updateToken);
    this.router.delete("/:accountId/tokens/:tokenId", ...edit, c.deleteToken);

    this.router.post("/:accountId/lead", WebhookMiddleware.authenticate, c.createWebhookLead);
  }

  public getRouter(): Router {
    return this.router;
  }
}
