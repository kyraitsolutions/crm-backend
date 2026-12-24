import { Router } from "express";

import { requireAdminPermission } from "../../core/admin-auth.middleware.js";
import { adminCouponsController as c } from "./admin-coupons.controller.js";

// /api/admin/coupons (offers: discount codes used in the calculator)
//   GET    /            ?status=all|active|archived          plans.view
//   POST   /validate    { code, planId? } can it be used?     plans.view
//   POST   /            create                                plans.edit
//   PATCH  /:id         edit                                  plans.edit
//   DELETE /:id         delete if unused, else switch off     plans.edit

export function adminCouponsRoutes(): Router {
  const router = Router();
  const view = requireAdminPermission("plans.view");
  const edit = requireAdminPermission("plans.edit");
  router.get("/", view, c.list);
  router.post("/validate", view, c.validate);
  router.post("/", edit, c.create);
  router.patch("/:id", edit, c.update);
  router.delete("/:id", edit, c.remove);
  return router;
}
