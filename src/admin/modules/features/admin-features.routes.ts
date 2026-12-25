import { Router } from "express";

import { requireAdminPermission } from "../../core/admin-auth.middleware.js";
import { adminFeaturesController as c } from "./admin-features.controller.js";

// /api/admin/features (feature catalog: what plans can include, listed on plan cards)
//   GET    /          groups + every feature, with the plans / add-ons using it    plans.view
//   POST   /          add { key, label, description, group, status, showOnPricing } plans.edit
//   PATCH  /:id       edit (the key never changes; built-in features stay live)     plans.edit
//   DELETE /:id       only if nothing uses it; otherwise retire it                  plans.edit

export function adminFeaturesRoutes(): Router {
  const router = Router();
  const edit = requireAdminPermission("plans.edit");
  router.get("/", requireAdminPermission("plans.view"), c.list);
  router.post("/", edit, c.create);
  router.patch("/:id", edit, c.update);
  router.delete("/:id", edit, c.remove);
  return router;
}
