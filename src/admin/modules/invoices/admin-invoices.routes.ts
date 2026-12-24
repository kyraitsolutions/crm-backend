import { Router } from "express";

import { requireAdminPermission } from "../../core/admin-auth.middleware.js";
import { adminInvoicesController as c } from "./admin-invoices.controller.js";

// /api/admin/invoices
//   GET    /                  ?status=draft|issued|paid|void|overdue&organizationId=&search=&from=&to=   invoices.view
//   GET    /summary           outstanding, overdue, paid this month, drafts                             invoices.view
//   GET    /:id                                                                                         invoices.view
//   POST   /                  one-off invoice (draft)                                                   invoices.edit
//   PATCH  /:id               draft: anything; sent: due date and notes                                 invoices.edit
//   DELETE /:id               drafts only                                                               invoices.edit
//   POST   /:id/send          { to? } issue + Razorpay link + email; again = resend                     invoices.edit
//   POST   /:id/void          { reason } cancels the payment link                                       invoices.edit
//   POST   /:id/mark-paid     { method, reference, paidAt? } bank transfer, cash …                      invoices.edit
//   POST   /:id/sync-payment  ask Razorpay if the link was paid (missed webhook)                        invoices.edit
// /api/admin/payments
//   GET    /                  every payment, checkout and invoices                                      invoices.view

export function adminInvoicesRoutes(): Router {
  const router = Router();
  const view = requireAdminPermission("invoices.view");
  const edit = requireAdminPermission("invoices.edit");
  router.get("/", view, c.list);
  router.get("/summary", view, c.summary);
  router.get("/:id", view, c.get);
  router.post("/", edit, c.create);
  router.patch("/:id", edit, c.update);
  router.delete("/:id", edit, c.remove);
  router.post("/:id/send", edit, c.send);
  router.post("/:id/void", edit, c.void);
  router.post("/:id/mark-paid", edit, c.markPaid);
  router.post("/:id/sync-payment", edit, c.syncPayment);
  return router;
}

export function adminPaymentsRoutes(): Router {
  const router = Router();
  router.get("/", requireAdminPermission("invoices.view"), c.payments);
  return router;
}
