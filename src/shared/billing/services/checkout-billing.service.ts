import { SubscriptionPayment } from "../../../models/subscription-payment.model.js";
import { Plan } from "../../../models/subscription.model.js";
import { HttpError } from "../../../utils/http.error.js";
import logger from "../../../utils/logger.js";
import { billingConfig } from "../billing.config.js";
import { INVOICE_STATUS, toRupees, type BillingInterval } from "../billing.constants.js";
import { sendInvoiceEmail } from "../mail/invoice-mail.js";
import { BillingCoupon } from "../models/coupon.model.js";
import { Invoice } from "../models/invoice.model.js";
import type { Quote } from "../pricing/pricing.js";
import { invoiceMoneyFromQuote, sellerParty } from "./invoice-builder.js";
import { nextInvoiceNumber } from "./invoice-number.service.js";
import { customerFromOrganization, quote } from "./quote.service.js";

// Self-serve checkout in the CRM uses the same calculator as the admin dashboard, so a plan's
// "prices include GST" setting, GST (CGST+SGST or IGST from the client's state) and the admin's
// offer codes apply to what the client pays. After payment the client gets a numbered, paid tax
// invoice by email, listed with the admin's invoices on their Billing page.

/** The price summary shown before paying, and the amount the Razorpay order is created for. */
export async function checkoutQuote(organizationId: string, planId: string, interval: BillingInterval, couponCode?: string | null) {
  const plan = await Plan.findById(planId).lean();
  if (!plan || plan.isActive === false || plan.isPublic === false || plan.isTrial) {
    throw HttpError.badRequest("Selected plan is not available", [{ field: "planId", message: "Pick another plan." }], "PLAN_NOT_AVAILABLE");
  }
  const listPrice = interval === "yearly" ? plan.price?.annually : plan.price?.monthly;
  if (!listPrice || listPrice <= 0) {
    throw HttpError.badRequest("This plan cannot be purchased", undefined, "PLAN_NOT_PURCHASABLE");
  }
  const code = couponCode ? String(couponCode).trim().toUpperCase().slice(0, 40) : "";
  const result = await quote({ organizationId, planId, interval, cycles: 1, couponCode: code || null });
  if (result.quote.totalPaise < 100) {
    throw HttpError.badRequest("With this offer the total is below ₹1, which can't be charged online. Contact Kyra to activate it.", [{ field: "couponCode", message: "Contact Kyra for this offer." }], "CHECKOUT_TOTAL_TOO_LOW");
  }
  return { result, coupon: result.coupon as { _id: unknown; code: string; name: string } | null };
}

/** What the CRM shows: rupees, plain labels. */
export function checkoutSummary(q: Quote, plan: { _id: unknown; name: string }, coupon: { code: string; name: string } | null) {
  return {
    planId: String(plan._id),
    planName: plan.name,
    interval: q.interval,
    currency: q.currency,
    lines: q.lines.map((line) => ({ description: line.description, quantity: line.quantity, amount: toRupees(line.amountPaise) })),
    subtotal: toRupees(q.subtotalPaise),
    discount: q.discount ? { label: q.discount.label, amount: toRupees(q.discount.amountPaise) } : null,
    coupon: coupon ? { code: coupon.code, name: coupon.name } : null,
    pricesIncludeTax: q.pricesIncludeTax,
    taxable: toRupees(q.taxablePaise),
    taxes: q.taxes.map((tax) => ({ label: tax.label, ratePercent: tax.ratePercent, amount: toRupees(tax.amountPaise) })),
    tax: toRupees(q.taxPaise),
    total: toRupees(q.totalPaise),
    totalPaise: q.totalPaise,
  };
}

export type CheckoutSnapshot = { quote: Quote; couponId?: string | null; couponCode?: string | null };

/**
 * Creates the paid invoice for a checkout payment and emails it. Verify and the webhook both call
 * it: the checkout's payment record (found by Razorpay order id) is claimed atomically first, so
 * there is one invoice per order and no gap in invoice numbers. Never throws: the plan is already
 * active, so a failure is logged for Kyra to issue the invoice by hand from the admin.
 */
export async function issueCheckoutInvoice(input: {
  organizationId: string;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  method?: string;
  paidAt?: Date;
}) {
  if (!input.razorpayOrderId) return null;
  let claimedId: unknown = null;
  try {
    const claimed = await SubscriptionPayment.findOneAndUpdate(
      { razorpayOrderId: input.razorpayOrderId, organizationId: input.organizationId, "metadata.checkout.quote": { $exists: true }, "metadata.invoiceId": { $exists: false }, "metadata.invoiceClaimedAt": { $exists: false } },
      { $set: { "metadata.invoiceClaimedAt": new Date() } },
      { new: true },
    ).lean<{ _id: unknown; metadata?: { checkout?: CheckoutSnapshot } }>();
    const snapshot = claimed?.metadata?.checkout;
    if (!claimed || !snapshot?.quote) return null;
    claimedId = claimed._id;

    const { customer } = await customerFromOrganization(input.organizationId);
    const money = invoiceMoneyFromQuote(snapshot.quote);
    if (money.discount && snapshot.couponId) {
      Object.assign(money.discount, { couponId: snapshot.couponId, couponCode: snapshot.couponCode || undefined });
    }
    const paidAt = input.paidAt || new Date();
    const invoice = await Invoice.create({
      status: INVOICE_STATUS.PAID,
      number: await nextInvoiceNumber(),
      organizationId: input.organizationId,
      customer,
      seller: sellerParty(),
      ...money,
      issueDate: paidAt,
      dueDate: paidAt,
      notes: "Paid online at checkout. Thank you!",
      footer: billingConfig.invoiceFooter,
      subscriptionTerms: null,
      payment: {
        razorpayPaymentId: input.razorpayPaymentId,
        reference: input.razorpayPaymentId || input.razorpayOrderId,
        method: input.method || "razorpay",
        linkStatus: "paid",
        paidAt,
      },
    });
    await SubscriptionPayment.updateOne({ _id: claimed._id }, { $set: { "metadata.invoiceId": String(invoice._id), "metadata.invoiceNumber": invoice.number } });
    if (snapshot.couponId) {
      await BillingCoupon.updateOne({ _id: snapshot.couponId }, { $inc: { redeemedCount: 1 } }).catch(() => undefined);
    }
    if (customer.email) {
      const mail = await sendInvoiceEmail(invoice, customer.email, billingConfig.seller.email);
      invoice.emailLog.push({ to: customer.email, sentAt: new Date(), by: null, ok: mail.status, ...(mail.error ? { error: String(mail.error).slice(0, 300) } : {}) });
      await invoice.save();
    }
    return invoice;
  } catch (error) {
    logger.error("Checkout invoice could not be created", { organizationId: input.organizationId, orderId: input.razorpayOrderId, error: (error as Error).message });
    // Let a later call (webhook retry) try again.
    if (claimedId) await SubscriptionPayment.updateOne({ _id: claimedId, "metadata.invoiceId": { $exists: false } }, { $unset: { "metadata.invoiceClaimedAt": "" } }).catch(() => undefined);
    return null;
  }
}
