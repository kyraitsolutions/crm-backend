import { Router } from "express";
import { WhatsappAccountController } from "../account/controllers/whatsapp.controller.js";
import { AuthMiddleware } from "../../../middleware/auth.middleware.js";
import { requirePermission } from "../../../middleware/authorization.middleware.js";
import { accountGuard } from "../../integrations/middleware/account-guard.js";

// These had no sign-in check at all: anyone could register a PIN or start a contact sync on
// any workspace's number. Now: signed in, the workspace belongs to the caller's organisation
// (accountGuard: requirePermission lets owners through without checking that), and the right
// permission.
export class WhatsappAccountRouter {
  public router = Router();
  private whatsappAccountController = new WhatsappAccountController();

  constructor() {
    this.router = Router({
      mergeParams: true,
    });
    this.initializeRoutes();
  }

  private initializeRoutes() {
    const c = this.whatsappAccountController;

    this.router.get(
      "/overview",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission(["whatsapp.view", "integrations.view"]),
      c.overview,
    );

    this.router.post(
      "/webhook/subscribe",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission(["whatsapp.edit", "integrations.edit"]),
      c.resubscribeWebhook,
    );

    this.router.post(
      "/register-phone-number",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission(["whatsapp.edit", "integrations.edit"]),
      c.registerPhoneNumber.bind(c),
    );

    this.router.post(
      "/sync-contacts",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission(["whatsapp.edit", "contacts.create"]),
      c.syncContacts.bind(c),
    );
  }

  getRouter() {
    return this.router;
  }
}
