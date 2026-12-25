import { z } from "zod";

import { LIMIT_CATALOG } from "../../../shared/billing/services/feature-catalog.service.js";
import { fields } from "../../core/admin-http.js";

// The limits a plan can set, with the words the dashboard shows. Features live in the catalog
// (`planfeatures`, Billing › Features): see shared/billing/services/feature-catalog.service.ts.
export const PLAN_CATALOG = { limits: LIMIT_CATALOG } as const;

const limitKeys = PLAN_CATALOG.limits.map((l) => l.key) as [string, ...string[]];

/** -1 = unlimited. */
export const limitValue = z.coerce.number().int("Use a whole number.").min(-1, "Use -1 for unlimited.").max(100_000_000);
/** Only known keys; values without a key are dropped, so the result is a plain record. */
export const limitsSchema = z.partialRecord(z.enum(limitKeys), limitValue).transform((v) => v as Record<string, number>);
/**
 * Feature key -> on/off. Keys come from the feature catalog (Billing › Features, `planfeatures`), so
 * the shape is checked here and the keys by `assertFeatureKeys` in the services.
 */
export const featureKeyString = z.string().regex(/^[A-Z][A-Z0-9_]{1,47}$/, "Unknown feature.");
export const featureMapSchema = z.record(featureKeyString, z.boolean()).refine((v) => Object.keys(v).length <= 100, "Too many features.");

// Field rules without defaults: an edit only touches the fields it sends. (zod applies .default()
// even inside .partial(), which would reset every field left out of an edit.)
const planFields = {
  code: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, "Use at least 2 characters.")
    .max(40)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, "Lowercase letters, numbers, - and _ only."),
  name: fields.name,
  description: z.string().trim().max(500),
  featured: z.boolean(),
  isActive: z.boolean(),
  isPublic: z.boolean(),
  isTrial: z.boolean(),
  trialDays: z.coerce.number().int().min(0).max(365),
  currency: z.literal("INR"),
  price: z.object({ monthly: fields.rupees, annually: fields.rupees }),
  button: z.string().trim().max(40),
  features: z.array(z.string().trim().min(1).max(120)).max(30),
  featureMap: featureMapSchema,
  limits: limitsSchema,
  sortOrder: z.coerce.number().int().min(0).max(1000),
  pricesIncludeTax: z.boolean(),
  durationDays: z.coerce.number().int().min(1).max(3660),
};

export const createPlanSchema = z.object({
  ...planFields,
  description: planFields.description.default(""),
  featured: planFields.featured.default(false),
  isActive: planFields.isActive.default(true),
  isPublic: planFields.isPublic.default(false),
  isTrial: planFields.isTrial.default(false),
  trialDays: planFields.trialDays.default(0),
  currency: planFields.currency.default("INR"),
  button: planFields.button.optional(),
  features: planFields.features.default([]),
  featureMap: planFields.featureMap.default({}),
  limits: planFields.limits.default({}),
  sortOrder: planFields.sortOrder.default(0),
  pricesIncludeTax: planFields.pricesIncludeTax.default(true),
  durationDays: planFields.durationDays.default(30),
});
export const updatePlanSchema = z.object(planFields).partial();
export const planStatusSchema = z.object({ isActive: z.boolean() });
export const planListSchema = z.object({
  status: z.enum(["all", "active", "archived"]).default("all"),
  visibility: z.enum(["all", "public", "private"]).default("all"),
});
