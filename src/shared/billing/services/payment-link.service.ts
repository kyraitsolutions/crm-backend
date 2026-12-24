import { config } from "../../../config/index.js";
import { mapRazorpayError, razorpay } from "../../../config/razorpay.js";
import logger from "../../../utils/logger.js";
import { INVOICE_NOTE_KIND } from "../billing.constants.js";
import type { InvoiceDocument } from "../models/invoice.model.js";

// Razorpay Payment Links for invoices: the client opens the link, pays by UPI / card / netbanking,
// and Razorpay calls our webhook (payment_link.paid), which marks the invoice paid.
// Notes carry `kind: kyra_invoice` and no planId, so the older checkout webhook path ignores them.

export const isRazorpayConfigured = () => Boolean(config.razorpay.keyId && config.razorpay.keySecret);

const LINK_VALID_DAYS_AFTER_DUE = 30;

export async function createInvoicePaymentLink(invoice: InvoiceDocument) {
  const due = invoice.dueDate ? new Date(invoice.dueDate) : new Date();
  const expireBy = Math.max(Date.now() + 60 * 60_000, due.getTime() + LINK_VALID_DAYS_AFTER_DUE * 86_400_000);
  // reference_id must be unique per link at Razorpay; a resent link after a cancel gets a suffix.
  const attempt = invoice.payment?.razorpayReferenceId ? `-${Date.now().toString(36)}` : "";
  const referenceId = `${invoice.number}${attempt}`.slice(0, 40);
  const contact = String(invoice.customer?.phone || "").replace(/[^\d+]/g, "");

  try {
    const link = await razorpay.paymentLink.create({
      amount: invoice.totalPaise,
      currency: invoice.currency || "INR",
      accept_partial: false,
      reference_id: referenceId,
      description: `Invoice ${invoice.number} · Kyra CRM`.slice(0, 2048),
      expire_by: Math.floor(expireBy / 1000),
      customer: {
        name: invoice.customer?.name || undefined,
        email: invoice.customer?.email || undefined,
        ...(contact.length >= 8 ? { contact } : {}),
      },
      // Our own branded email goes out; Razorpay still sends payment reminders.
      notify: { email: false, sms: false },
      reminder_enable: true,
      notes: {
        kind: INVOICE_NOTE_KIND,
        invoiceId: String(invoice._id),
        invoiceNumber: String(invoice.number),
        organizationId: String(invoice.organizationId),
      },
    } as any);
    return { id: link.id, shortUrl: link.short_url, status: link.status, referenceId };
  } catch (error) {
    throw mapRazorpayError(error);
  }
}

export async function cancelInvoicePaymentLink(linkId?: string) {
  if (!linkId || !isRazorpayConfigured()) return;
  try {
    await razorpay.paymentLink.cancel(linkId);
  } catch (error) {
    // Already paid, expired or cancelled: nothing left to stop.
    logger.warn("Razorpay payment link cancel skipped", { linkId, error: (error as any)?.error?.description || (error as Error).message });
  }
}

export async function fetchInvoicePaymentLink(linkId: string) {
  try {
    return await razorpay.paymentLink.fetch(linkId);
  } catch (error) {
    throw mapRazorpayError(error);
  }
}
