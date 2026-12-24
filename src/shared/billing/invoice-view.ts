import { INVOICE_STATUS, toRupees } from "./billing.constants.js";

// How an invoice is shown by the API: rupees instead of paise, and "overdue" worked out from the
// due date. Shared so the client app can list a company's own invoices the same way later.

export function invoiceDisplayStatus(invoice: { status: string; dueDate?: Date | null }) {
  if (invoice.status === INVOICE_STATUS.ISSUED && invoice.dueDate && new Date(invoice.dueDate).getTime() < Date.now()) return "overdue";
  return invoice.status;
}

export function serializeInvoice(invoice: any) {
  return {
    id: String(invoice._id),
    number: invoice.number || null,
    status: invoice.status,
    displayStatus: invoiceDisplayStatus(invoice),
    organizationId: String(invoice.organizationId),
    customer: invoice.customer || {},
    seller: invoice.seller || {},
    currency: invoice.currency || "INR",
    lines: (invoice.lines || []).map((line: any) => ({
      kind: line.kind,
      refId: line.refId,
      code: line.code,
      description: line.description,
      sac: line.sac,
      quantity: line.quantity,
      unitPrice: toRupees(line.unitPaise),
      amount: toRupees(line.amountPaise),
      recurring: Boolean(line.recurring),
    })),
    subtotal: toRupees(invoice.subtotalPaise),
    discount: invoice.discount
      ? { label: invoice.discount.label, type: invoice.discount.type, value: invoice.discount.value, amount: toRupees(invoice.discount.amountPaise), couponCode: invoice.discount.couponCode || null }
      : null,
    taxMode: invoice.taxMode,
    pricesIncludeTax: invoice.pricesIncludeTax !== false,
    taxable: toRupees(invoice.taxablePaise),
    taxes: (invoice.taxes || []).map((tax: any) => ({ label: tax.label, ratePercent: tax.ratePercent, amount: toRupees(tax.amountPaise) })),
    tax: toRupees(invoice.taxPaise),
    total: toRupees(invoice.totalPaise),
    issueDate: invoice.issueDate || null,
    dueDate: invoice.dueDate || null,
    notes: invoice.notes || "",
    footer: invoice.footer || "",
    subscriptionTerms: invoice.subscriptionTerms
      ? {
          ...invoice.subscriptionTerms,
          planId: String(invoice.subscriptionTerms.planId),
        }
      : null,
    payment: {
      shortUrl: invoice.payment?.shortUrl || null,
      linkStatus: invoice.payment?.linkStatus || null,
      razorpayPaymentLinkId: invoice.payment?.razorpayPaymentLinkId || null,
      razorpayPaymentId: invoice.payment?.razorpayPaymentId || null,
      method: invoice.payment?.method || null,
      reference: invoice.payment?.reference || null,
      paidAt: invoice.payment?.paidAt || null,
    },
    emailLog: (invoice.emailLog || []).map((entry: any) => ({ to: entry.to, sentAt: entry.sentAt, ok: entry.ok, error: entry.error || null })),
    voidReason: invoice.voidReason || null,
    voidedAt: invoice.voidedAt || null,
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt,
  };
}
