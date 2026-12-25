import { z } from "zod";

import { fields, listQuerySchema } from "../../core/admin-http.js";

export const clientListSchema = listQuerySchema.extend({
  status: z.enum(["trialing", "active", "past_due", "canceled", "expired", "paused", "none", "deleted", "complimentary"]).optional(),
  planCode: z.string().trim().max(60).optional(),
  sort: z.enum(["newest", "oldest", "name", "renewal"]).default("newest"),
});

/** The most clients one bulk action or email can touch. */
export const BULK_MAX = 500;

const objectIdText = z.string().regex(/^[a-f0-9]{24}$/i, "Not a valid client.");

/** Which clients: picked ones, or every client matching the list's filters. */
export const bulkTargetSchema = z.union([
  z.object({ ids: z.array(objectIdText).min(1, "Pick at least one client.").max(BULK_MAX, `Pick at most ${BULK_MAX} clients at a time.`) }),
  z.object({
    all: z.literal(true),
    filter: z.object({ search: z.string().trim().max(120).optional(), status: clientListSchema.shape.status, planCode: z.string().trim().max(60).optional() }).default({}),
  }),
]);

export const bulkActionSchema = z.object({
  action: z.enum(["pause", "resume", "end", "delete", "restore", "purge"]),
  target: bulkTargetSchema,
  /** For "end": stop now, or let the current period run out. */
  endMode: z.enum(["now", "period_end"]).default("now"),
  reason: z.string().trim().max(300).optional(),
});

export const announceSchema = z
  .object({
    target: bulkTargetSchema.optional(),
    subject: z.string().trim().min(3, "Add a subject.").max(150),
    message: z.string().trim().min(10, "Write a little more.").max(5000),
    buttonLabel: z.string().trim().max(40).optional(),
    buttonUrl: z.union([z.string().trim().url("Enter a full link, starting with https://").regex(/^https?:\/\//i, "Enter a full link, starting with https://").max(500), z.literal("")]).optional(),
    /** owners: each client's owner; owners_and_company: also the company / billing email. */
    audience: z.enum(["owners", "owners_and_company"]).default("owners"),
    /** Send only to yourself, to see how it looks. */
    test: z.boolean().default(false),
  })
  .refine((v) => v.test || v.target, { message: "Pick the clients to email.", path: ["target"] })
  .refine((v) => !v.buttonLabel || v.buttonUrl, { message: "Add the link for the button.", path: ["buttonUrl"] });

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
