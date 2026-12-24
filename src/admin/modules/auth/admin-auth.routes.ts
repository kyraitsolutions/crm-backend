import { Router } from "express";

import { adminAuth } from "../../core/admin-auth.middleware.js";
import { adminAuthController as c } from "./admin-auth.controller.js";

// /api/admin/auth: Google sign-in only, no passwords.
//   GET   /config                                         → { googleClientId } (public)
//   POST  /google       { credential }  (Google ID token)  → { token, admin, permissions }
//   GET   /me                                             → { admin, permissions }
//   PATCH /me           { name?, phone?, jobTitle? }
//   POST  /signout-all                                    ends every session of this admin

export function adminAuthRoutes(): Router {
  const router = Router();
  router.get("/config", c.config);
  router.post("/google", c.google);

  router.get("/me", adminAuth, c.me);
  router.patch("/me", adminAuth, c.updateMe);
  router.post("/signout-all", adminAuth, c.signOutEverywhere);
  return router;
}
