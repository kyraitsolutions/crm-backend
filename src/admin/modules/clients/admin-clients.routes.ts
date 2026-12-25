import { Router } from "express";

import { requireAdminPermission } from "../../core/admin-auth.middleware.js";
import { adminClientsController as c } from "./admin-clients.controller.js";

// /api/admin/clients (client companies = organizations)
//   GET   /            ?search=&status=&planCode=&sort=newest|oldest|name|renewal&page=&limit=   clients.view
//                      status: trialing|active|past_due|canceled|expired|paused|none|deleted (deleted are hidden otherwise)
//   POST  /bulk        { action: pause|resume|end|delete|restore|purge, target: { ids } | { all: true, filter },
//                        endMode?: now|period_end, reason? }  → { total, done, skipped[], failed[] }
//                      subscriptions.edit (pause, resume, end) · clients.delete (delete, restore, purge)
//                      purge erases a deleted client for good (invoices and payments are kept)
//   POST  /announce    { target?, subject, message, buttonLabel?, buttonUrl?, audience?, test? }   clients.message
//   GET   /summary     counts per subscription status                                          clients.view
//   GET   /:id         company, owner, subscription, usage, members, workspaces, invoices      clients.view
//   PATCH /:id         company details                                                         clients.edit
//   PATCH /:id/owner   owner's name, phone, job title                                          clients.edit
//   POST  /:id/owner/password-reset   emails the owner the CRM's reset link                    clients.edit
// Subscriptions (plan, custom rate, limits) are under /:id/subscription, see admin-subscriptions.routes.ts.

export function adminClientsRoutes(): Router {
  const router = Router();
  const view = requireAdminPermission("clients.view");
  const edit = requireAdminPermission("clients.edit");
  router.get("/", view, c.list);
  router.get("/summary", view, c.summary);
  router.post("/bulk", view, c.bulk);
  router.post("/announce", requireAdminPermission("clients.message"), c.announce);
  router.get("/:id", view, c.detail);
  router.patch("/:id", edit, c.updateOrganization);
  router.patch("/:id/owner", edit, c.updateOwner);
  router.post("/:id/owner/password-reset", edit, c.sendOwnerPasswordReset);
  return router;
}
