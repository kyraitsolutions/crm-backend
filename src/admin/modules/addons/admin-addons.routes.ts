import { Router } from "express";

import { requireAdminPermission } from "../../core/admin-auth.middleware.js";
import { adminAddonsController as c } from "./admin-addons.controller.js";

// /api/admin/addons (sold on top of a plan: extra seats, message packs, setup fees)
//   GET    /          ?status=all|active|archived     plans.view
//   POST   /          create                           plans.edit
//   PATCH  /:id       edit                             plans.edit
//   DELETE /:id       archive (kept on old invoices)   plans.edit

export function adminAddonsRoutes(): Router {
  const router = Router();
  const edit = requireAdminPermission("plans.edit");
  router.get("/", requireAdminPermission("plans.view"), c.list);
  router.post("/", edit, c.create);
  router.patch("/:id", edit, c.update);
  router.delete("/:id", edit, c.archive);
  return router;
}
