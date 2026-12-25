import { Router } from "express";

import { adminAuth } from "../../core/admin-auth.middleware.js";
import { adminAuthController as c } from "./admin-auth.controller.js";

// /api/admin/auth: sign in with Google, or with email + password.
//   GET   /config                                          → { googleClientId, allowedEmailDomains } (public)
//   POST  /google            { credential } (ID token)     → { token, admin, permissions }
//   POST  /login             { email, password }           → { token, admin, permissions }
//   POST  /password/forgot   { email }                     → always { sent: true }
//   POST  /password/reset    { token, password }           → { token, admin, permissions }
//   GET   /me                                              → { admin, permissions }
//   PATCH /me                { name?, phone?, jobTitle? }
//   POST  /password          { currentPassword?, newPassword } set or change; new token, other devices signed out
//   POST  /signout-all                                     ends every session of this admin

export function adminAuthRoutes(): Router {
  const router = Router();
  router.get("/config", c.config);
  router.post("/google", c.google);
  router.post("/login", c.login);
  router.post("/password/forgot", c.forgotPassword);
  router.post("/password/reset", c.resetPassword);

  router.get("/me", adminAuth, c.me);
  router.patch("/me", adminAuth, c.updateMe);
  router.post("/password", adminAuth, c.setPassword);
  router.post("/signout-all", adminAuth, c.signOutEverywhere);
  return router;
}
