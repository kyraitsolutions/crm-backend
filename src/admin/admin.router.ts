import { Router } from "express";

import { adminAuth } from "./core/admin-auth.middleware.js";
import { adminAddonsRoutes } from "./modules/addons/admin-addons.routes.js";
import { adminAuditRoutes } from "./modules/audit/admin-audit.routes.js";
import { adminAuthRoutes } from "./modules/auth/admin-auth.routes.js";
import { adminClientsRoutes } from "./modules/clients/admin-clients.routes.js";
import { adminCouponsRoutes } from "./modules/coupons/admin-coupons.routes.js";
import { adminDashboardRoutes } from "./modules/dashboard/admin-dashboard.routes.js";
import { adminFeaturesRoutes } from "./modules/features/admin-features.routes.js";
import { adminInvoicesRoutes, adminPaymentsRoutes } from "./modules/invoices/admin-invoices.routes.js";
import { adminPlansRoutes } from "./modules/plans/admin-plans.routes.js";
import { adminClientSubscriptionRoutes, adminSubscriptionsRoutes } from "./modules/subscriptions/admin-subscriptions.routes.js";
import { adminTeamRoutes } from "./modules/team/admin-team.routes.js";
import { adminCareersRoutes, adminClientCareersRoutes } from "./modules/careers/admin-careers.routes.js";

// ┌──────────────────────────────────────────────────────────────────────────┐
// │ KYRA ADMIN API: everything under /api/admin, used only by the Kyra team's │
// │ admin dashboard (kyra-admin-frontend). Client CRM routes are in            │
// │ src/routes/index.ts. See src/admin/README.md for the map.                  │
// └──────────────────────────────────────────────────────────────────────────┘
//
// /auth is open (sign-in, invite, password links); every other route needs an admin token
// (adminAuth) and a permission per route (requireAdminPermission, see core/admin-permissions.ts).

export function adminRouter(): Router {
  const router = Router();

  router.use("/auth", adminAuthRoutes());

  router.use(adminAuth);
  router.use("/dashboard", adminDashboardRoutes());
  router.use("/clients/:id/subscription", adminClientSubscriptionRoutes());
  router.use("/clients/:id/careers", adminClientCareersRoutes());
  router.use("/careers", adminCareersRoutes());
  router.use("/clients", adminClientsRoutes());
  router.use("/plans", adminPlansRoutes());
  router.use("/features", adminFeaturesRoutes());
  router.use("/addons", adminAddonsRoutes());
  router.use("/coupons", adminCouponsRoutes());
  router.use("/subscriptions", adminSubscriptionsRoutes());
  router.use("/invoices", adminInvoicesRoutes());
  router.use("/payments", adminPaymentsRoutes());
  router.use("/team", adminTeamRoutes());
  router.use("/audit", adminAuditRoutes());

  return router;
}
