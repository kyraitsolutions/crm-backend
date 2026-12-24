import { Router } from "express";

import { requireAdminPermission } from "../../core/admin-auth.middleware.js";
import { adminPlansController as c } from "./admin-plans.controller.js";

// /api/admin/plans (plan catalog shared with the client pricing page)
//   GET    /catalog          feature and limit keys with labels                 plans.view
//   GET    /                 ?status=all|active|archived&visibility=all|public|private   plans.view
//   GET    /:id                                                                  plans.view
//   POST   /                 create                                              plans.edit
//   PATCH  /:id              edit (affects every client on the plan)             plans.edit
//   PATCH  /:id/status       { isActive } archive / restore                      plans.edit
//   POST   /:id/duplicate    private, archived copy to edit                      plans.edit
//   DELETE /:id              only if never used; otherwise archive               plans.edit

export function adminPlansRoutes(): Router {
  const router = Router();
  const view = requireAdminPermission("plans.view");
  const edit = requireAdminPermission("plans.edit");
  router.get("/catalog", view, c.catalog);
  router.get("/", view, c.list);
  router.get("/:id", view, c.get);
  router.post("/", edit, c.create);
  router.patch("/:id", edit, c.update);
  router.patch("/:id/status", edit, c.setStatus);
  router.post("/:id/duplicate", edit, c.duplicate);
  router.delete("/:id", edit, c.remove);
  return router;
}
