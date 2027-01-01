import { Router } from "express";

import { AuthMiddleware } from "../../middleware/auth.middleware.js";
import { requirePermission } from "../../middleware/authorization.middleware.js";
import { accountGuard } from "../integrations/middleware/account-guard.js";
import { GoogleController } from "./google.controller.js";

// Channels › Google (dashboard, signed in):
//   GET    /google/:accountId                          connection: account, which products are allowed (no tokens)
//   POST   /google/:accountId/connect                  { products?: ["ads", …] } → { url } Google consent address
//   DELETE /google/:accountId                          disconnect (also removes Kyra's access on Google's side)
//   GET    /google/:accountId/lead-forms               Google Ads lead form webhook: URL, on/off, last lead, last test
//   GET    /google/:accountId/lead-forms/key           the key to paste into Google Ads (edit only)
//   POST   /google/:accountId/lead-forms/key           turn on with a new key / replace the key (old one stops)
//   DELETE /google/:accountId/lead-forms               turn off
//
// Public (no Kyra sign-in):
//   GET  /public/google/callback                      Google's return after sign-in (signed state)
//   POST /public/google/ads-leads/:accountId          Google Ads lead form webhook (checked with google_key)

export class GoogleRouter {
  public router = Router();
  private c = new GoogleController();

  constructor() {
    const c = this.c;
    const view = [AuthMiddleware.authenticate, requirePermission("google.view"), accountGuard("params")];
    const edit = [AuthMiddleware.authenticate, requirePermission("google.edit"), accountGuard("params")];

    this.router.get("/:accountId", ...view, c.status);
    this.router.post("/:accountId/connect", ...edit, c.connect);
    this.router.delete("/:accountId", ...edit, c.disconnect);

    this.router.get("/:accountId/lead-forms", ...view, c.leadForms);
    this.router.get("/:accountId/lead-forms/key", ...edit, c.leadFormsKey);
    this.router.post("/:accountId/lead-forms/key", ...edit, c.rotateLeadFormsKey);
    this.router.delete("/:accountId/lead-forms", ...edit, c.disableLeadForms);
  }

  public getRouter(): Router {
    return this.router;
  }
}

export class PublicGoogleRouter {
  public router = Router();
  private c = new GoogleController();

  constructor() {
    this.router.get("/callback", this.c.callback);
    this.router.post("/ads-leads/:accountId", this.c.receiveLead);
  }

  public getRouter(): Router {
    return this.router;
  }
}
