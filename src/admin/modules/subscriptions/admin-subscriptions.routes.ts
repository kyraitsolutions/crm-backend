import { Router } from "express";

import { requireAdminPermission } from "../../core/admin-auth.middleware.js";
import { adminSubscriptionsController as c } from "./admin-subscriptions.controller.js";

// /api/admin/subscriptions
//   POST /quote     calculator: plan, interval, periods, add-ons, offer, custom rate → price   plans.view
//   GET  /          ?status=&planCode=&interval=&managedBy=&renewingInDays=&search=              clients.view
// /api/admin/clients/:id/subscription
//   POST  /          set up / change: calculator input + activation (now | on_payment) + invoice   subscriptions.edit
//   POST  /extend    { days | until, reason? } trial or current period                           subscriptions.edit
//   PATCH /status    { status?, cancelAtPeriodEnd?, reason? }                                    subscriptions.edit
//   PATCH /terms     { customPrice?, limitOverrides?, featureOverrides?, adminNote? }            subscriptions.edit

export function adminSubscriptionsRoutes(): Router {
  const router = Router();
  router.post("/quote", requireAdminPermission("plans.view"), c.quote);
  router.get("/", requireAdminPermission("clients.view"), c.list);
  return router;
}

/** Mounted at /clients/:id/subscription (mergeParams keeps :id). */
export function adminClientSubscriptionRoutes(): Router {
  const router = Router({ mergeParams: true });
  const edit = requireAdminPermission("subscriptions.edit");
  router.post("/", edit, c.create);
  router.post("/extend", edit, c.extend);
  router.patch("/status", edit, c.setStatus);
  router.patch("/terms", edit, c.updateTerms);
  return router;
}
