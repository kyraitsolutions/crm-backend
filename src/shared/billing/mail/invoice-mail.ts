import { emailButton, emailFrame, esc, sendBrandedEmail } from "../../email/branded-email.js";
import { toRupees } from "../billing.constants.js";
import type { InvoiceDocument } from "../models/invoice.model.js";

// The invoice email: the whole invoice in the body (works without a PDF) and a "Pay now" button
// for the Razorpay payment link.

const money = (paise: number, currency = "INR") =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: 2 }).format(toRupees(paise));

const day = (date?: Date | null) => (date ? new Date(date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "—");

export function invoiceEmailHtml(invoice: InvoiceDocument) {
  const c = invoice.currency || "INR";
  const row = (label: string, value: string, strong = false) =>
    `<tr><td style="padding:6px 0;font-size:13px;color:#4b5563">${esc(label)}</td><td align="right" style="padding:6px 0;font-size:13px;${strong ? "font-weight:700;color:#111827" : "color:#111827"}">${esc(value)}</td></tr>`;

  const lines = invoice.lines
    .map(
      (line) =>
        `<tr><td style="padding:8px 0;border-bottom:1px solid #f0f0f3;font-size:13px">${esc(line.description)}${line.quantity > 1 ? ` <span style="color:#6b7280">× ${line.quantity}</span>` : ""}</td><td align="right" style="padding:8px 0;border-bottom:1px solid #f0f0f3;font-size:13px">${esc(money(line.amountPaise, c))}</td></tr>`,
    )
    .join("");

  const totals = [
    row("Subtotal", money(invoice.subtotalPaise, c)),
    invoice.discount ? row(invoice.discount.label, `− ${money(invoice.discount.amountPaise, c)}`) : "",
    invoice.pricesIncludeTax && invoice.taxes.length ? row("Taxable value", money(invoice.taxablePaise, c)) : "",
    ...invoice.taxes.map((tax) => row(tax.label, money(tax.amountPaise, c))),
    row("Total", money(invoice.totalPaise, c), true),
  ].join("");

  const paid = invoice.status === "paid";
  const payUrl = paid ? null : invoice.payment?.shortUrl;
  const bodyHtml = `<p style="margin:0 0 14px;font-size:14px;line-height:1.6">Hi ${esc(invoice.customer?.name)}, here is your ${paid ? "paid invoice" : "invoice"} from ${esc(invoice.seller?.name)}.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px;font-size:13px;color:#4b5563">
<tr><td>Invoice <strong style="color:#111827">${esc(invoice.number)}</strong></td><td align="right">Issued ${esc(day(invoice.issueDate))}</td></tr>
${paid
  ? `<tr><td>Amount paid <strong style="color:#111827">${esc(money(invoice.totalPaise, c))}</strong></td><td align="right">Paid ${esc(day(invoice.payment?.paidAt || invoice.issueDate))}</td></tr>`
  : `<tr><td>Amount due <strong style="color:#111827">${esc(money(invoice.totalPaise, c))}</strong></td><td align="right">Due ${esc(day(invoice.dueDate))}</td></tr>`}
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${lines}</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px">${totals}</table>
${paid
  ? `<p style="margin:18px 0;font-size:13px;color:#15803d;font-weight:600">Paid in full. Thank you!</p>`
  : payUrl
    ? emailButton(payUrl, `Pay ${money(invoice.totalPaise, c)}`)
    : `<p style="margin:18px 0;font-size:13px;color:#4b5563">Reply to this email for payment details.</p>`}
${invoice.notes ? `<p style="margin:0 0 10px;font-size:13px;color:#4b5563;white-space:pre-line">${esc(invoice.notes)}</p>` : ""}
<p style="margin:14px 0 0;font-size:12px;color:#6b7280">${esc(invoice.seller?.name)}${invoice.seller?.gstin ? ` · GSTIN ${esc(invoice.seller.gstin)}` : ""}${invoice.seller?.address ? ` · ${esc(invoice.seller.address)}` : ""}</p>`;

  return emailFrame({ title: `Invoice ${invoice.number}`, bodyHtml, footer: invoice.footer || "Kyra IT Solutions · Noida, India" });
}

export async function sendInvoiceEmail(invoice: InvoiceDocument, to: string, replyTo?: string) {
  return sendBrandedEmail({
    to,
    subject: `Invoice ${invoice.number} from Kyra CRM · ${money(invoice.totalPaise, invoice.currency || "INR")}`,
    html: invoiceEmailHtml(invoice),
    fromName: "Kyra Billing",
    replyTo,
  });
}
