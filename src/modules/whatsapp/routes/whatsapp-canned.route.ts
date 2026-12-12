import { Router } from "express";
import { AuthMiddleware } from "../../../middleware/auth.middleware.js";
import { requirePermission } from "../../../middleware/authorization.middleware.js";
import { accountGuard } from "../../integrations/middleware/account-guard.js";
import { WhatsAppCannedMessageController } from "../canned/controllers/whatsapp-canned-message.controller.js";

// Saved replies. These only checked sign-in: any signed-in user could read or change another
// workspace's replies by its id. Now the workspace must belong to the caller's organisation,
// and reading / using needs WhatsApp or inbox access, changing needs WhatsApp edit.
const READ = ["whatsapp.view", "liveChat.view"];
const WRITE = ["whatsapp.edit"];

export class WhatsappCannedMessageRouter {
  public router = Router({ mergeParams: true });
  private controller = new WhatsAppCannedMessageController();

  constructor() {
    this.initializeRoutes();
  }

  private initializeRoutes() {
    const base = [AuthMiddleware.authenticate, accountGuard("params")];
    const c = this.controller;

    this.router.get("/", ...base, requirePermission(READ), c.list);
    this.router.get("/published", ...base, requirePermission(READ), c.listPublished);
    this.router.post("/", ...base, requirePermission(WRITE), c.create);
    this.router.put("/:id", ...base, requirePermission(WRITE), c.update);
    this.router.delete("/:id", ...base, requirePermission(WRITE), c.remove);
    this.router.post("/:id/favourite", ...base, requirePermission(READ), c.toggleFavourite);
    this.router.post("/:id/use", ...base, requirePermission(READ), c.markUsed);
  }

  getRouter() {
    return this.router;
  }
}
