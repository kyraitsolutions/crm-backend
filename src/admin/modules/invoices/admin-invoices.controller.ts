import { actorOf, adminRoute, objectId, ok, parse } from "../../core/admin-http.js";
import {
  createInvoiceSchema,
  invoiceListSchema,
  markPaidSchema,
  paymentListSchema,
  sendInvoiceSchema,
  updateInvoiceSchema,
  voidInvoiceSchema,
} from "./admin-invoices.dto.js";
import { adminInvoicesService as service } from "./admin-invoices.service.js";

const id = (req: { params: Record<string, unknown> }) => objectId(req.params.id, "Invoice");

export const adminInvoicesController = {
  list: adminRoute("invoices.list", async (req, res) => ok(req, res, "Invoices", await service.list(parse(invoiceListSchema, req.query)))),
  summary: adminRoute("invoices.summary", async (req, res) => ok(req, res, "Invoice totals", { doc: await service.summary() })),
  get: adminRoute("invoices.get", async (req, res) => ok(req, res, "Invoice", { doc: await service.get(id(req)) })),
  create: adminRoute("invoices.create", async (req, res) => ok(req, res, "Draft saved", { doc: await service.create(actorOf(req), parse(createInvoiceSchema, req.body)) }, 201)),
  update: adminRoute("invoices.update", async (req, res) => ok(req, res, "Invoice saved", { doc: await service.update(actorOf(req), id(req), parse(updateInvoiceSchema, req.body)) })),
  remove: adminRoute("invoices.remove", async (req, res) => ok(req, res, "Draft deleted", await service.remove(actorOf(req), id(req)))),
  send: adminRoute("invoices.send", async (req, res) => {
    const result = await service.send(actorOf(req), id(req), parse(sendInvoiceSchema, req.body).to);
    ok(req, res, result.emailSent ? "Invoice sent" : "Invoice issued, but the email didn't go out", result);
  }),
  void: adminRoute("invoices.void", async (req, res) => ok(req, res, "Invoice cancelled", { doc: await service.void(actorOf(req), id(req), parse(voidInvoiceSchema, req.body).reason) })),
  markPaid: adminRoute("invoices.markPaid", async (req, res) => ok(req, res, "Marked as paid", { doc: await service.markPaid(actorOf(req), id(req), parse(markPaidSchema, req.body)) })),
  syncPayment: adminRoute("invoices.syncPayment", async (req, res) => ok(req, res, "Payment status checked", { doc: await service.syncPayment(actorOf(req), id(req)) })),
  payments: adminRoute("invoices.payments", async (req, res) => ok(req, res, "Payments", await service.payments(parse(paymentListSchema, req.query)))),
};
