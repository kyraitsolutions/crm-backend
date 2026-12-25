import { z } from "zod";

import { DISCOUNT_TYPE, TAX_MODE } from "../../../shared/billing/billing.constants.js";
import { MAX_CYCLES } from "../../../shared/billing/pricing/pricing.js";
import { fields, listQuerySchema } from "../../core/admin-http.js";
import { featureMapSchema, limitsSchema } from "../plans/admin-plans.dto.js";

const objectIdString = z.string().regex(/^[a-f\d]{24}$/i, "Pick an item from the list.");

/** Calculator input: the same shape is used to preview a price and to create the subscription. */
export const quoteSchema = z.object({
  organizationId: objectIdString.optional(),
  planId: objectIdString.nullable().optional(),
  interval: z.enum(["monthly", "yearly"]).default("monthly"),
  cycles: z.coerce.number().int().min(1, "At least 1 period.").max(MAX_CYCLES, `At most ${MAX_CYCLES} periods.`).default(1),
  startAt: z.coerce.date().optional(),
  /** Custom rate for this client, rupees per interval. null / missing = plan list price. */
  customPrice: fields.rupees.nullable().optional(),
  addons: z.array(z.object({ addonId: objectIdString, quantity: z.coerce.number().int().min(0).max(100_000) })).max(30).default([]),
  extraLines: z
    .array(z.object({ description: z.string().trim().min(1, "Describe the line.").max(200), quantity: z.coerce.number().int().min(1).max(100_000).default(1), unitPrice: fields.rupees }))
    .max(30)
    .default([]),
  discount: z
    .object({ type: z.enum([DISCOUNT_TYPE.PERCENT, DISCOUNT_TYPE.FLAT]), value: z.coerce.number().min(0).max(10_000_000), label: z.string().trim().max(80).optional() })
    .refine((d) => d.type !== DISCOUNT_TYPE.PERCENT || d.value <= 100, { path: ["value"], message: "A percent discount can't be over 100." })
    .nullable()
    .optional(),
  couponCode: z.string().trim().toUpperCase().max(30).nullable().optional(),
  taxMode: z.enum(["auto", TAX_MODE.INTRA, TAX_MODE.INTER, TAX_MODE.NONE]).default("auto"),
  pricesIncludeTax: z.boolean().nullable().optional(),
  limitOverrides: limitsSchema.default({}),
  featureOverrides: featureMapSchema.default({}),
});

export const createSubscriptionSchema = quoteSchema
  .omit({ organizationId: true })
  .extend({
    planId: objectIdString,
    /** now: client gets the plan at once. on_payment: when the invoice is paid. */
    activation: z.enum(["now", "on_payment"]).default("on_payment"),
    invoice: z
      .object({
        create: z.boolean().default(true),
        send: z.boolean().default(true),
        dueInDays: z.coerce.number().int().min(0).max(90).optional(),
        notes: z.string().trim().max(1000).default(""),
        to: fields.email.optional(),
      })
      .default({ create: true, send: true, notes: "" }),
    adminNote: z.string().trim().max(500).optional(),
  })
  .refine((v) => v.activation === "now" || v.invoice.create, { path: ["activation"], message: "Without an invoice, the plan has to start now." });

export const extendSchema = z
  .object({ days: z.coerce.number().int().min(1).max(3650).optional(), until: z.coerce.date().optional(), reason: z.string().trim().max(300).optional() })
  .refine((v) => Boolean(v.days) !== Boolean(v.until), { path: ["days"], message: "Give either a number of days or an end date." });

export const statusSchema = z.object({
  status: z.enum(["active", "trialing", "past_due", "canceled", "expired"]).optional(),
  cancelAtPeriodEnd: z.boolean().optional(),
  reason: z.string().trim().max(300).optional(),
});

export const termsSchema = z.object({
  customPrice: fields.rupees.nullable().optional(),
  limitOverrides: limitsSchema.optional(),
  featureOverrides: featureMapSchema.optional(),
  adminNote: z.string().trim().max(500).optional(),
});

export const subscriptionListSchema = listQuerySchema.extend({
  status: z.enum(["trialing", "active", "past_due", "canceled", "expired"]).optional(),
  planCode: z.string().trim().max(60).optional(),
  interval: z.enum(["monthly", "yearly"]).optional(),
  managedBy: z.enum(["checkout", "admin"]).optional(),
  renewingInDays: z.coerce.number().int().min(1).max(365).optional(),
});

/** Free of charge: a test account, or a complimentary plan. until null = no end date. */
export const complimentarySchema = z.object({
  kind: z.enum(["test", "complimentary"]),
  planId: objectIdString,
  until: z.coerce.date().nullable().default(null).refine((d) => !d || d.getTime() > Date.now(), "Pick a date in the future, or no end date."),
  reason: z.string().trim().max(300).optional(),
});
