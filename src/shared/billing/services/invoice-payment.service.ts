import { SubscriptionEvent } from "../../../models/subscription-event.model.js";
import { SubscriptionPayment } from "../../../models/subscription-payment.model.js";
import { HttpError } from "../../../utils/http.error.js";
import logger from "../../../utils/logger.js";
import { ACTIVATION, INVOICE_NOTE_KIND, INVOICE_STATUS, toRupees } from "../billing.constants.js";
import { Invoice, type InvoiceDocument } from "../models/invoice.model.js";
import { applySubscriptionTerms } from "./subscription-terms.service.js";

// Marks an invoice paid (from Razorpay's webhook or by an admin for a bank transfer / cash),
// records the payment where the client's Billing page already reads payments, and switches on
// the subscription when it was waiting for this payment. Safe to call twice: a paid invoice is
// left as it is.

export type PaymentRecord = {
  method?: string;
  reference?: string;
  razorpayPaymentId?: string;
  razorpayOrderId?: string;
  paidAt?: Date;
  recordedBy?: string | null;
  source: "razorpay_webhook" | "razorpay_sync" | "admin_manual";
};

export async function markInvoicePaid(invoice: InvoiceDocument, record: PaymentRecord) {
  if (invoice.status === INVOICE_STATUS.PAID) return { invoice, alreadyPaid: true };
  if (invoice.status !== INVOICE_STATUS.ISSUED) {
    throw HttpError.conflict(`A ${invoice.status} invoice can't be marked paid.`, undefined, "INVOICE_NOT_PAYABLE");
  }

  // Claim the invoice atomically so a webhook and an admin click can't both record a payment.
  const paidAt = record.paidAt || new Date();
  const claimed = await Invoice.findOneAndUpdate(
    { _id: invoice._id, status: INVOICE_STATUS.ISSUED },
    {
      $set: {
        status: INVOICE_STATUS.PAID,
        "payment.paidAt": paidAt,
        "payment.method": record.method || (record.razorpayPaymentId ? "razorpay" : "manual"),
        "payment.reference": record.reference || record.razorpayPaymentId || "",
        "payment.razorpayPaymentId": record.razorpayPaymentId || invoice.payment?.razorpayPaymentId,
        "payment.recordedBy": record.recordedBy || null,
        ...(record.source !== "admin_manual" ? { "payment.linkStatus": "paid" } : {}),
      },
    },
    { new: true },
  );
  if (!claimed) {
    const fresh = await Invoice.findById(invoice._id);
    return { invoice: fresh || invoice, alreadyPaid: true };
  }

  const terms = claimed.subscriptionTerms;
  try {
    await SubscriptionPayment.create({
      organizationId: claimed.organizationId,
      planId: terms?.planId,
      planCode: terms?.planCode,
      planName: terms?.planName || `Invoice ${claimed.number}`,
      interval: terms?.interval,
      amount: toRupees(claimed.totalPaise),
      amountPaise: claimed.totalPaise,
      currency: claimed.currency || "INR",
      status: "captured",
      provider: record.source === "admin_manual" ? "manual" : "razorpay",
      source: record.source === "admin_manual" ? "admin_invoice_manual" : "admin_invoice",
      ...(record.razorpayPaymentId ? { razorpayPaymentId: record.razorpayPaymentId } : {}),
      ...(record.razorpayOrderId ? { razorpayOrderId: record.razorpayOrderId } : {}),
      method: record.method,
      paidAt,
      metadata: { invoiceId: String(claimed._id), invoiceNumber: claimed.number, reference: record.reference },
    });
  } catch (error) {
    // A duplicate Razorpay payment id means the payment is already recorded; anything else is logged.
    if ((error as any)?.code !== 11000) logger.error("Invoice payment record failed", { invoiceId: String(claimed._id), error: (error as Error).message });
  }

  if (terms && terms.activation === ACTIVATION.ON_PAYMENT && !terms.appliedAt) {
    await applySubscriptionTerms(String(claimed.organizationId), terms, { source: "invoice_payment", invoiceId: String(claimed._id) });
    claimed.set("subscriptionTerms.appliedAt", new Date());
    await claimed.save();
  }

  await SubscriptionEvent.create({
    organizationId: claimed.organizationId,
    eventType: "INVOICE_PAID",
    metadata: { invoiceId: String(claimed._id), invoiceNumber: claimed.number, source: record.source, amountPaise: claimed.totalPaise },
  }).catch(() => undefined);

  return { invoice: claimed, alreadyPaid: false };
}

/**
 * Razorpay webhook events for invoice payment links. Returns null when the event isn't ours, so
 * the caller carries on with its other handling.
 */
export async function handleInvoicePaymentLinkEvent(event: { event?: string; payload?: any }) {
  const type = String(event.event || "");
  if (!type.startsWith("payment_link.")) return null;
  const link = event.payload?.payment_link?.entity || {};
  const notes = link.notes || {};
  const invoice =
    (link.id && (await Invoice.findOne({ "payment.razorpayPaymentLinkId": link.id }))) ||
    (notes.kind === INVOICE_NOTE_KIND && notes.invoiceId ? await Invoice.findById(notes.invoiceId).catch(() => null) : null);
  if (!invoice) return { handled: false, reason: "no matching invoice" };

  if (type === "payment_link.paid") {
    const payment = event.payload?.payment?.entity || {};
    const result = await markInvoicePaid(invoice, {
      source: "razorpay_webhook",
      razorpayPaymentId: payment.id,
      razorpayOrderId: payment.order_id || event.payload?.order?.entity?.id,
      method: payment.method,
      paidAt: payment.created_at ? new Date(Number(payment.created_at) * 1000) : new Date(),
    });
    return { handled: true, invoiceId: String(invoice._id), alreadyPaid: result.alreadyPaid };
  }

  if (type === "payment_link.expired" || type === "payment_link.cancelled") {
    await Invoice.updateOne({ _id: invoice._id }, { $set: { "payment.linkStatus": type.split(".")[1] } });
    return { handled: true, invoiceId: String(invoice._id) };
  }
  return { handled: true, ignored: type };
}
