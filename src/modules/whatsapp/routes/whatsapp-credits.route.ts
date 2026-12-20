import { Router } from "express";

import { AuthMiddleware } from "../../../middleware/auth.middleware.js";
import { requirePermission } from "../../../middleware/authorization.middleware.js";
import { accountGuard } from "../../integrations/middleware/account-guard.js";
import { WhatsAppCreditsController } from "../credits/controllers/whatsapp-credits.controller.js";

// Settings › WhatsApp › Credits & spend. Signed in, the workspace belongs to the caller's
// organisation (accountGuard), reading needs WhatsApp or integrations view, changing the
// balance entries needs edit.
const READ = ["whatsapp.view", "integrations.view"];
const WRITE = ["whatsapp.edit", "integrations.edit"];

export class WhatsappCreditsRouter {
  public router = Router({ mergeParams: true });
  private controller = new WhatsAppCreditsController();

  constructor() {
    const base = [AuthMiddleware.authenticate, accountGuard("params")];
    const c = this.controller;
    this.router.get("/", ...base, requirePermission(READ), c.overview);
    this.router.post("/entries", ...base, requirePermission(WRITE), c.addEntry);
    this.router.delete("/entries/:entryId", ...base, requirePermission(WRITE), c.removeEntry);
  }

  getRouter() {
    return this.router;
  }
}
