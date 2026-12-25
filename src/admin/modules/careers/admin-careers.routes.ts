import { Router } from "express";

import { requireAdminPermission } from "../../core/admin-auth.middleware.js";
import { actorOf, adminRoute, objectId, ok, parse } from "../../core/admin-http.js";
import { adminCareersService, careersAccessSchema, careersListSchema } from "./admin-careers.service.js";

// Careers & hiring access
//   GET /api/admin/careers?search=&page=&limit=                  workspaces with Careers on   clients.view
//   GET /api/admin/clients/:id/careers                           a client's workspaces        clients.view
//   PUT /api/admin/clients/:id/careers/:accountId  { enabled?, linkedinAllowed? }             clients.edit

export function adminCareersRoutes(): Router {
  const router = Router();
  router.get(
    "/",
    requireAdminPermission("clients.view"),
    adminRoute("careers.list", async (req, res) => {
      ok(req, res, "Careers", await adminCareersService.list(parse(careersListSchema, req.query)));
    }),
  );
  return router;
}

export function adminClientCareersRoutes(): Router {
  const router = Router({ mergeParams: true });
  router.get(
    "/",
    requireAdminPermission("clients.view"),
    adminRoute("careers.forClient", async (req, res) => {
      ok(req, res, "Careers", { doc: await adminCareersService.forClient(objectId(req.params.id, "Client")) });
    }),
  );
  router.put(
    "/:accountId",
    requireAdminPermission("clients.edit"),
    adminRoute("careers.setAccess", async (req, res) => {
      const doc = await adminCareersService.setAccess(actorOf(req), objectId(req.params.id, "Client"), objectId(req.params.accountId, "Workspace"), parse(careersAccessSchema, req.body));
      ok(req, res, doc.enabled ? "Careers is on for this workspace" : "Careers is off for this workspace", { doc });
    }),
  );
  return router;
}
