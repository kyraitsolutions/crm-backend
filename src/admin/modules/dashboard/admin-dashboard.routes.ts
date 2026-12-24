import { Router } from "express";

import { requireAdminPermission } from "../../core/admin-auth.middleware.js";
import { adminRoute, ok } from "../../core/admin-http.js";
import { adminDashboardService } from "./admin-dashboard.service.js";

// /api/admin/dashboard
//   GET /overview   clients by status, MRR, revenue by month, trials ending, recent sign-ups   dashboard.view

export function adminDashboardRoutes(): Router {
  const router = Router();
  router.get(
    "/overview",
    requireAdminPermission("dashboard.view"),
    adminRoute("dashboard.overview", async (req, res) => ok(req, res, "Overview", { doc: await adminDashboardService.overview() })),
  );
  return router;
}
