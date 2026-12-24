// Billing rules shared by the client app (checkout, webhooks) and the Kyra admin dashboard.
// Money is stored and computed in paise (integers); rupees only at the edges (API input, display).

export const BILLING_INTERVAL = { MONTHLY: "monthly", YEARLY: "yearly" } as const;
export type BillingInterval = (typeof BILLING_INTERVAL)[keyof typeof BILLING_INTERVAL];

/** GST on software services in India. */
export const GST_RATE_PERCENT = 18;

/**
 * How GST is charged on an invoice:
 * - intra: customer in the seller's state  → CGST 9% + SGST 9%
 * - inter: customer in another Indian state → IGST 18%
 * - none:  export of services (customer outside India, under LUT) or no GST
 */
export const TAX_MODE = { INTRA: "intra", INTER: "inter", NONE: "none" } as const;
export type TaxMode = (typeof TAX_MODE)[keyof typeof TAX_MODE];

export const INVOICE_STATUS = {
  DRAFT: "draft",
  ISSUED: "issued",
  PAID: "paid",
  VOID: "void",
} as const;
export type InvoiceStatus = (typeof INVOICE_STATUS)[keyof typeof INVOICE_STATUS];

export const ADDON_TYPE = { RECURRING: "recurring", ONE_TIME: "one_time" } as const;
export type AddonType = (typeof ADDON_TYPE)[keyof typeof ADDON_TYPE];

export const DISCOUNT_TYPE = { PERCENT: "percent", FLAT: "flat" } as const;
export type DiscountType = (typeof DISCOUNT_TYPE)[keyof typeof DISCOUNT_TYPE];

export const COUPON_DURATION = { ONCE: "once", REPEATING: "repeating", FOREVER: "forever" } as const;
export type CouponDuration = (typeof COUPON_DURATION)[keyof typeof COUPON_DURATION];

/** When a subscription sold through an invoice starts. */
export const ACTIVATION = { NOW: "now", ON_PAYMENT: "on_payment" } as const;
export type Activation = (typeof ACTIVATION)[keyof typeof ACTIVATION];

/** Razorpay payment-link notes mark our invoices with this, so other webhook paths skip them. */
export const INVOICE_NOTE_KIND = "kyra_invoice";

export const toPaise = (rupees: number) => Math.round(Number(rupees || 0) * 100);
export const toRupees = (paise: number) => Number((Number(paise || 0) / 100).toFixed(2));
