import { z } from "zod";

import { DISCOUNT_TYPE, TAX_MODE } from "../../../shared/billing/billing.constants.js";
import { fields, listQuerySchema } from "../../core/admin-http.js";

const objectIdString = z.string().regex(/^[a-f\d]{24}$/i, "Pick an item from the list.");

const line = z.object({
  description: z.string().trim().min(1, "Describe the line.").max(200),
  quantity: z.coerce.number().int().min(1).max(100_000).default(1),
  unitPrice: fields.rupees,
});

const discount = z
  .object({ type: z.enum([DISCOUNT_TYPE.PERCENT, DISCOUNT_TYPE.FLAT]), value: z.coerce.number().min(0).max(10_000_000), label: z.string().trim().max(80).optional() })
  .refine((d) => d.type !== DISCOUNT_TYPE.PERCENT || d.value <= 100, { path: ["value"], message: "A percent discount can't be over 100." })
  .nullable()
  .optional();

export const invoiceListSchema = listQuerySchema.extend({
  status: z.enum(["draft", "issued", "paid", "void", "overdue"]).optional(),
  organizationId: objectIdString.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

/** A one-off invoice (setup work, a custom service). Subscriptions create their own invoices. */
export const createInvoiceSchema = z.object({
  organizationId: objectIdString,
  lines: z.array(line).min(1, "Add at least one line.").max(50),
  discount,
  couponCode: z.string().trim().toUpperCase().max(30).nullable().optional(),
  taxMode: z.enum(["auto", TAX_MODE.INTRA, TAX_MODE.INTER, TAX_MODE.NONE]).default("auto"),
  pricesIncludeTax: z.boolean().default(false),
  dueInDays: z.coerce.number().int().min(0).max(90).optional(),
  notes: z.string().trim().max(1000).default(""),
});

export const updateInvoiceSchema = z.object({
  lines: z.array(line).min(1).max(50).optional(),
  discount,
  couponCode: z.string().trim().toUpperCase().max(30).nullable().optional(),
  taxMode: z.enum(["auto", TAX_MODE.INTRA, TAX_MODE.INTER, TAX_MODE.NONE]).optional(),
  pricesIncludeTax: z.boolean().optional(),
  dueDate: z.coerce.date().optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const sendInvoiceSchema = z.object({ to: fields.email.optional() });

export const voidInvoiceSchema = z.object({ reason: z.string().trim().min(3, "Say why it's cancelled.").max(300) });

export const markPaidSchema = z.object({
  method: z.enum(["bank_transfer", "upi", "cash", "cheque", "razorpay", "other"]),
  reference: z.string().trim().max(120).default(""),
  paidAt: z.coerce.date().optional(),
});

export const paymentListSchema = listQuerySchema.extend({
  status: z.enum(["pending", "captured", "failed", "refunded"]).optional(),
  organizationId: objectIdString.optional(),
});
