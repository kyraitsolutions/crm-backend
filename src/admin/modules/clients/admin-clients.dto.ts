import { z } from "zod";

import { fields, listQuerySchema } from "../../core/admin-http.js";

export const clientListSchema = listQuerySchema.extend({
  status: z.enum(["trialing", "active", "past_due", "canceled", "expired", "none"]).optional(),
  planCode: z.string().trim().max(60).optional(),
  sort: z.enum(["newest", "oldest", "name", "renewal"]).default("newest"),
});

const optionalText = (max: number) => z.string().trim().max(max).optional();

export const updateOrganizationSchema = z.object({
  name: fields.name.optional(),
  email: fields.email.optional(),
  phone: fields.phone,
  website: optionalText(200),
  industry: optionalText(80),
  size: z.enum(["1-10", "11-50", "51-200", "201-500", "500+"]).optional(),
  billingEmail: z.union([fields.email, z.literal("")]).optional(),
  taxId: z
    .string()
    .trim()
    .toUpperCase()
    .max(20)
    .regex(/^$|^[0-9]{2}[A-Z0-9]{13}$/, "Enter a 15-character GSTIN, or leave it empty.")
    .optional(),
  currency: z.string().trim().toUpperCase().length(3).optional(),
  address: z
    .object({
      line1: optionalText(160),
      line2: optionalText(160),
      city: optionalText(80),
      state: optionalText(80),
      country: optionalText(80),
      pincode: optionalText(12),
    })
    .optional(),
});

export const updateOwnerSchema = z.object({
  firstName: z.string().trim().min(1, "Enter a first name.").max(60).optional(),
  lastName: z.string().trim().max(60).optional(),
  phone: fields.phone,
  jobTitle: optionalText(80),
});
