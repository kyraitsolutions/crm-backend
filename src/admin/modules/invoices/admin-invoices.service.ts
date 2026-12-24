import { Types } from "mongoose";
import type { z } from "zod";

import { Organization } from "../../../models/organization.model.js";
import { SubscriptionPayment } from "../../../models/subscription-payment.model.js";
import { billingConfig } from "../../../shared/billing/billing.config.js";
import { INVOICE_STATUS, toRupees } from "../../../shared/billing/billing.constants.js";
import { serializeInvoice } from "../../../shared/billing/invoice-view.js";
import { sendInvoiceEmail } from "../../../shared/billing/mail/invoice-mail.js";
import { BillingCoupon } from "../../../shared/billing/models/coupon.model.js";
import { Invoice, type InvoiceDocument, type SubscriptionTerms } from "../../../shared/billing/models/invoice.model.js";
import type { Quote } from "../../../shared/billing/pricing/pricing.js";
import { addDays, invoiceMoneyFromQuote, sellerParty } from "../../../shared/billing/services/invoice-builder.js";
import { nextInvoiceNumber } from "../../../shared/billing/services/invoice-number.service.js";
import { markInvoicePaid } from "../../../shared/billing/services/invoice-payment.service.js";
import {
  cancelInvoicePaymentLink,
  createInvoicePaymentLink,
  fetchInvoicePaymentLink,
  isRazorpayConfigured,
} from "../../../shared/billing/services/payment-link.service.js";
import { customerFromOrganization, quote } from "../../../shared/billing/services/quote.service.js";
import { HttpError } from "../../../utils/http.error.js";
import logger from "../../../utils/logger.js";
import { audit } from "../../core/admin-audit.js";
import { escapeRegex, pagination, type AdminActor } from "../../core/admin-http.js";
import type { createInvoiceSchema, invoiceListSchema, markPaidSchema, paymentListSchema, updateInvoiceSchema } from "./admin-invoices.dto.js";

// Client invoices: draft → issued (numbered, Razorpay payment link, emailed) → paid | void.
// Subscription invoices are created by the subscriptions module through createDraft(); this
// module also takes one-off invoices (setup work, custom services).

async function findInvoice(id: string) {
  const invoice = await Invoice.findById(id);
  if (!invoice) throw HttpError.notFound("Invoice not found.", undefined, "INVOICE_NOT_FOUND");
  return invoice;
}

const label = (invoice: InvoiceDocument) => invoice.number || `Draft for ${invoice.customer?.name || "client"}`;

/** Creates a draft invoice from a calculator result. */
export async function createDraft(
  actor: AdminActor,
  input: { organizationId: string; quote: Quote; couponId?: string; couponCode?: string; dueInDays?: number; notes?: string; terms?: SubscriptionTerms | null },
) {
  const { customer } = await customerFromOrganization(input.organizationId);
  const money = invoiceMoneyFromQuote(input.quote);
  if (money.discount && input.couponId) Object.assign(money.discount, { couponId: input.couponId, couponCode: input.couponCode });
  const invoice = await Invoice.create({
    status: INVOICE_STATUS.DRAFT,
    organizationId: input.organizationId,
    customer,
    seller: sellerParty(),
    ...money,
    dueDate: addDays(new Date(), input.dueInDays ?? billingConfig.defaultDueDays),
    notes: input.notes || "",
    footer: billingConfig.invoiceFooter,
    subscriptionTerms: input.terms || null,
    createdBy: actor.id,
    updatedBy: actor.id,
  });
  await audit(actor, {
    action: "invoice.create",
    targetType: "invoice",
    targetId: String(invoice._id),
    targetLabel: label(invoice),
    organizationId: input.organizationId,
    summary: `Drafted an invoice of ${toRupees(invoice.totalPaise)} for ${customer.name}`,
  });
  return invoice;
}

/** Issues (if still a draft), makes sure there is a payment link, and emails the invoice. */
export async function sendInvoice(actor: AdminActor, invoice: InvoiceDocument, to?: string) {
  if (invoice.status === INVOICE_STATUS.VOID) throw HttpError.conflict("This invoice is cancelled.", undefined, "INVOICE_VOID");
  if (invoice.status === INVOICE_STATUS.PAID) throw HttpError.conflict("This invoice is already paid.", undefined, "INVOICE_PAID");

  if (invoice.status === INVOICE_STATUS.DRAFT) {
    // Fresh customer details at the moment of issue; the invoice keeps this copy from now on.
    const { customer } = await customerFromOrganization(String(invoice.organizationId));
    const recipient = to || customer.email;
    if (!recipient) {
      throw HttpError.badRequest("This client has no email. Add a billing email to the client first.", [{ field: "to", message: "Enter an email." }], "INVOICE_NO_EMAIL");
    }
    if (invoice.totalPaise <= 0) throw HttpError.badRequest("A ₹0 invoice has nothing to collect.", undefined, "INVOICE_ZERO");
    invoice.customer = customer;
    invoice.seller = sellerParty();
    invoice.number = await nextInvoiceNumber();
    invoice.issueDate = new Date();
    if (!invoice.dueDate || invoice.dueDate.getTime() < Date.now()) invoice.dueDate = addDays(new Date(), billingConfig.defaultDueDays);
    invoice.status = INVOICE_STATUS.ISSUED;
    invoice.updatedBy = actor.id as any;
    await invoice.save();
    if (invoice.discount?.couponId) await BillingCoupon.updateOne({ _id: invoice.discount.couponId }, { $inc: { redeemedCount: 1 } });
    await audit(actor, { action: "invoice.issue", targetType: "invoice", targetId: String(invoice._id), targetLabel: invoice.number, organizationId: String(invoice.organizationId), summary: `Issued invoice ${invoice.number}` });
  }

  let linkError: string | null = null;
  const linkUsable = invoice.payment?.shortUrl && !["cancelled", "expired"].includes(String(invoice.payment?.linkStatus));
  if (!linkUsable && isRazorpayConfigured()) {
    try {
      const link = await createInvoicePaymentLink(invoice);
      invoice.set("payment.razorpayPaymentLinkId", link.id);
      invoice.set("payment.razorpayReferenceId", link.referenceId);
      invoice.set("payment.shortUrl", link.shortUrl);
      invoice.set("payment.linkStatus", link.status);
      await invoice.save();
    } catch (error) {
      linkError = (error as Error).message;
      logger.error("Invoice payment link failed", { invoiceId: String(invoice._id), error: linkError });
    }
  } else if (!isRazorpayConfigured()) {
    linkError = "Razorpay isn't set up on this server, so the email has no Pay button.";
  }

  const recipient = to || invoice.customer?.email || "";
  const mail = await sendInvoiceEmail(invoice, recipient, billingConfig.seller.email);
  invoice.emailLog.push({ to: recipient, sentAt: new Date(), by: actor.id as any, ok: mail.status, ...(mail.error ? { error: mail.error.slice(0, 300) } : {}) });
  await invoice.save();
  await audit(actor, {
    action: "invoice.send",
    targetType: "invoice",
    targetId: String(invoice._id),
    targetLabel: invoice.number,
    organizationId: String(invoice.organizationId),
    summary: `${mail.status ? "Emailed" : "Tried to email"} invoice ${invoice.number} to ${recipient}`,
  });
  return { invoice, emailSent: mail.status, emailError: mail.error || null, paymentLinkError: linkError };
}

export const adminInvoicesService = {
  async list(query: z.output<typeof invoiceListSchema>) {
    const filter: Record<string, unknown> = {};
    if (query.status === "overdue") {
      filter.status = INVOICE_STATUS.ISSUED;
      filter.dueDate = { $lt: new Date() };
    } else if (query.status) filter.status = query.status;
    if (query.organizationId) filter.organizationId = new Types.ObjectId(query.organizationId);
    if (query.from || query.to) filter.createdAt = { ...(query.from ? { $gte: query.from } : {}), ...(query.to ? { $lte: query.to } : {}) };
    if (query.search) {
      const rx = new RegExp(escapeRegex(query.search), "i");
      filter.$or = [{ number: rx }, { "customer.name": rx }, { "customer.email": rx }];
    }
    const [docs, total] = await Promise.all([
      Invoice.find(filter).sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
      Invoice.countDocuments(filter),
    ]);
    return { docs: docs.map(serializeInvoice), pagination: pagination(query.page, query.limit, total, docs.length) };
  },

  /** Money at a glance: due, overdue, collected this month (paise summed, returned in rupees). */
  async summary() {
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [due, overdue, paidThisMonth, drafts] = await Promise.all([
      Invoice.aggregate([{ $match: { status: INVOICE_STATUS.ISSUED } }, { $group: { _id: null, total: { $sum: "$totalPaise" }, count: { $sum: 1 } } }]),
      Invoice.aggregate([{ $match: { status: INVOICE_STATUS.ISSUED, dueDate: { $lt: now } } }, { $group: { _id: null, total: { $sum: "$totalPaise" }, count: { $sum: 1 } } }]),
      Invoice.aggregate([{ $match: { status: INVOICE_STATUS.PAID, "payment.paidAt": { $gte: monthStart } } }, { $group: { _id: null, total: { $sum: "$totalPaise" }, count: { $sum: 1 } } }]),
      Invoice.countDocuments({ status: INVOICE_STATUS.DRAFT }),
    ]);
    const pick = (rows: any[]) => ({ amount: toRupees(rows[0]?.total || 0), count: rows[0]?.count || 0 });
    return { outstanding: pick(due), overdue: pick(overdue), paidThisMonth: pick(paidThisMonth), drafts };
  },

  async get(id: string) {
    const invoice = await findInvoice(id);
    const org = (await Organization.findById(invoice.organizationId).select("name").lean()) as { name?: string } | null;
    return { ...serializeInvoice(invoice.toObject()), organizationName: org?.name || invoice.customer?.name || "" };
  },

  async create(actor: AdminActor, input: z.output<typeof createInvoiceSchema>) {
    const result = await quote({
      organizationId: input.organizationId,
      planId: null,
      interval: "monthly",
      cycles: 1,
      extraLines: input.lines,
      discount: input.discount,
      couponCode: input.couponCode,
      taxMode: input.taxMode,
      pricesIncludeTax: input.pricesIncludeTax,
    });
    const invoice = await createDraft(actor, {
      organizationId: input.organizationId,
      quote: result.quote,
      couponId: result.coupon ? String(result.coupon._id) : undefined,
      couponCode: result.coupon?.code,
      dueInDays: input.dueInDays,
      notes: input.notes,
    });
    return this.get(String(invoice._id));
  },

  async update(actor: AdminActor, id: string, input: z.output<typeof updateInvoiceSchema>) {
    const invoice = await findInvoice(id);
    const moneyChange = input.lines || input.discount !== undefined || input.couponCode !== undefined || input.taxMode || input.pricesIncludeTax !== undefined;
    if (invoice.status === INVOICE_STATUS.PAID || invoice.status === INVOICE_STATUS.VOID) {
      throw HttpError.conflict(`A ${invoice.status} invoice can't be edited.`, undefined, "INVOICE_LOCKED");
    }
    if (moneyChange && invoice.status !== INVOICE_STATUS.DRAFT) {
      throw HttpError.conflict("Amounts can't change after an invoice is sent. Cancel it and send a new one.", undefined, "INVOICE_LOCKED");
    }
    if (moneyChange && invoice.subscriptionTerms) {
      throw HttpError.conflict("This invoice comes from a subscription. Change the subscription instead.", undefined, "INVOICE_FROM_SUBSCRIPTION");
    }

    if (moneyChange) {
      const lines = input.lines || invoice.lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: toRupees(l.unitPaise) }));
      const keepDiscount = input.discount === undefined && input.couponCode === undefined && invoice.discount && !invoice.discount.couponCode;
      const result = await quote({
        organizationId: String(invoice.organizationId),
        interval: "monthly",
        cycles: 1,
        extraLines: lines,
        discount: input.discount !== undefined ? input.discount : keepDiscount ? { type: invoice.discount!.type as any, value: invoice.discount!.value, label: invoice.discount!.label } : null,
        couponCode: input.couponCode !== undefined ? input.couponCode : invoice.discount?.couponCode || null,
        taxMode: input.taxMode || invoice.taxMode,
        pricesIncludeTax: input.pricesIncludeTax ?? invoice.pricesIncludeTax,
      });
      const money = invoiceMoneyFromQuote(result.quote);
      if (money.discount && result.coupon) Object.assign(money.discount, { couponId: result.coupon._id, couponCode: result.coupon.code });
      invoice.set(money);
    }
    if (input.dueDate) invoice.dueDate = input.dueDate;
    if (input.notes !== undefined) invoice.notes = input.notes;
    invoice.updatedBy = actor.id as any;
    await invoice.save();
    await audit(actor, { action: "invoice.update", targetType: "invoice", targetId: id, targetLabel: label(invoice), organizationId: String(invoice.organizationId), summary: `Edited ${label(invoice)}` });
    return this.get(id);
  },

  async remove(actor: AdminActor, id: string) {
    const invoice = await findInvoice(id);
    if (invoice.status !== INVOICE_STATUS.DRAFT) {
      throw HttpError.conflict("Only drafts can be deleted. Cancel a sent invoice instead (its number stays used).", undefined, "INVOICE_NOT_DRAFT");
    }
    await invoice.deleteOne();
    await audit(actor, { action: "invoice.delete", targetType: "invoice", targetId: id, targetLabel: label(invoice), organizationId: String(invoice.organizationId), summary: `Deleted ${label(invoice)}` });
    return { deleted: true };
  },

  async send(actor: AdminActor, id: string, to?: string) {
    const result = await sendInvoice(actor, await findInvoice(id), to);
    return { doc: await this.get(id), emailSent: result.emailSent, emailError: result.emailError, paymentLinkError: result.paymentLinkError };
  },

  async void(actor: AdminActor, id: string, reason: string) {
    const invoice = await findInvoice(id);
    if (invoice.status !== INVOICE_STATUS.ISSUED) {
      throw HttpError.conflict(invoice.status === INVOICE_STATUS.DRAFT ? "Delete the draft instead." : `A ${invoice.status} invoice can't be cancelled.`, undefined, "INVOICE_NOT_VOIDABLE");
    }
    await cancelInvoicePaymentLink(invoice.payment?.razorpayPaymentLinkId);
    invoice.status = INVOICE_STATUS.VOID;
    invoice.voidReason = reason;
    invoice.voidedAt = new Date();
    invoice.set("payment.linkStatus", invoice.payment?.razorpayPaymentLinkId ? "cancelled" : invoice.payment?.linkStatus);
    invoice.updatedBy = actor.id as any;
    await invoice.save();
    await audit(actor, { action: "invoice.void", targetType: "invoice", targetId: id, targetLabel: label(invoice), organizationId: String(invoice.organizationId), summary: `Cancelled ${label(invoice)}: ${reason}` });
    return this.get(id);
  },

  async markPaid(actor: AdminActor, id: string, input: z.output<typeof markPaidSchema>) {
    const invoice = await findInvoice(id);
    const result = await markInvoicePaid(invoice, { source: "admin_manual", method: input.method, reference: input.reference, paidAt: input.paidAt, recordedBy: actor.id });
    if (!result.alreadyPaid) await cancelInvoicePaymentLink(invoice.payment?.razorpayPaymentLinkId);
    await audit(actor, {
      action: "invoice.mark_paid",
      targetType: "invoice",
      targetId: id,
      targetLabel: label(invoice),
      organizationId: String(invoice.organizationId),
      summary: `Marked ${label(invoice)} paid (${input.method}${input.reference ? `, ${input.reference}` : ""})`,
    });
    return this.get(id);
  },

  /** Asks Razorpay for the payment link's state, in case a webhook was missed. */
  async syncPayment(actor: AdminActor, id: string) {
    const invoice = await findInvoice(id);
    const linkId = invoice.payment?.razorpayPaymentLinkId;
    if (!linkId) throw HttpError.badRequest("This invoice has no Razorpay payment link.", undefined, "INVOICE_NO_LINK");
    const link: any = await fetchInvoicePaymentLink(linkId);
    invoice.set("payment.linkStatus", link.status);
    await invoice.save();
    if (link.status === "paid" && invoice.status === INVOICE_STATUS.ISSUED) {
      const payment = Array.isArray(link.payments) ? link.payments[link.payments.length - 1] : null;
      await markInvoicePaid(invoice, {
        source: "razorpay_sync",
        razorpayPaymentId: payment?.payment_id,
        method: payment?.method,
        paidAt: payment?.created_at ? new Date(Number(payment.created_at) * 1000) : new Date(),
        recordedBy: actor.id,
      });
      await audit(actor, { action: "invoice.sync_paid", targetType: "invoice", targetId: id, targetLabel: label(invoice), organizationId: String(invoice.organizationId), summary: `Razorpay shows ${label(invoice)} paid` });
    }
    return this.get(id);
  },

  /** Every payment (self-serve checkout and invoices), newest first. */
  async payments(query: z.output<typeof paymentListSchema>) {
    const filter: Record<string, unknown> = {};
    if (query.status) filter.status = query.status;
    if (query.organizationId) filter.organizationId = new Types.ObjectId(query.organizationId);
    if (query.search) {
      const rx = new RegExp(escapeRegex(query.search), "i");
      const orgs = await Organization.find({ name: rx }).select("_id").limit(200).lean();
      filter.$or = [{ planName: rx }, { razorpayPaymentId: rx }, { razorpayOrderId: rx }, ...(orgs.length ? [{ organizationId: { $in: orgs.map((o) => o._id) } }] : [])];
    }
    const [docs, total] = await Promise.all([
      SubscriptionPayment.find(filter).sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
      SubscriptionPayment.countDocuments(filter),
    ]);
    const orgs = await Organization.find({ _id: { $in: docs.map((d) => d.organizationId) } }).select("name").lean();
    return {
      docs: docs.map((p) => ({
        id: String(p._id),
        organizationId: String(p.organizationId),
        organizationName: (orgs.find((o) => String(o._id) === String(p.organizationId)) as any)?.name || "",
        planName: p.planName || "",
        planCode: p.planCode || "",
        interval: p.interval || null,
        amount: p.amount,
        currency: p.currency,
        status: p.status,
        provider: p.provider,
        source: p.source,
        method: p.method || null,
        razorpayPaymentId: p.razorpayPaymentId || null,
        razorpayOrderId: p.razorpayOrderId || null,
        failureReason: p.failureReason || null,
        invoiceId: (p.metadata as any)?.invoiceId || null,
        paidAt: p.paidAt || null,
        createdAt: p.createdAt,
      })),
      pagination: pagination(query.page, query.limit, total, docs.length),
    };
  },
};
