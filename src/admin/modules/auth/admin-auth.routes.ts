import { Router } from "express";

import { adminAuth } from "../../core/admin-auth.middleware.js";
import { adminAuthController as c } from "./admin-auth.controller.js";

// /api/admin/auth
//   POST  /login              { email, password }            → { token, admin, permissions }
//   POST  /invite/inspect     { token }                      → { email, name, role }
//   POST  /invite/accept      { token, password, name? }     → { token, admin, permissions }
//   POST  /password/forgot    { email }                      → always { sent: true }
//   POST  /password/reset     { token, password }            → { token, admin, permissions }
//   GET   /me                                                → { admin, permissions }
//   PATCH /me                 { name?, phone?, jobTitle? }
//   POST  /password/change    { currentPassword, newPassword } → new token (other devices signed out)
//   POST  /signout-all

export function adminAuthRoutes(): Router {
  const router = Router();
  router.post("/login", c.login);
  router.post("/invite/inspect", c.inspectInvite);
  router.post("/invite/accept", c.acceptInvite);
  router.post("/password/forgot", c.forgotPassword);
  router.post("/password/reset", c.resetPassword);

  router.get("/me", adminAuth, c.me);
  router.patch("/me", adminAuth, c.updateMe);
  router.post("/password/change", adminAuth, c.changePassword);
  router.post("/signout-all", adminAuth, c.signOutEverywhere);
  return router;
}
