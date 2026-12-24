import { Router } from "express";

import { requireAdminPermission } from "../../core/admin-auth.middleware.js";
import { adminClientsController as c } from "./admin-clients.controller.js";

// /api/admin/clients (client companies = organizations)
//   GET   /            ?search=&status=&planCode=&sort=newest|oldest|name|renewal&page=&limit=   clients.view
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
  router.get("/:id", view, c.detail);
  router.patch("/:id", edit, c.updateOrganization);
  router.patch("/:id/owner", edit, c.updateOwner);
  router.post("/:id/owner/password-reset", edit, c.sendOwnerPasswordReset);
  return router;
}
