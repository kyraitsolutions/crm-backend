import { z } from "zod";

import { FEATURE_GROUPS, FEATURE_STATUS } from "../../../shared/billing/models/plan-feature.model.js";

const groupKeys = FEATURE_GROUPS.map((g) => g.key) as [string, ...string[]];

/** UPPER_SNAKE, e.g. GOOGLE_ANALYTICS. Typed in any case; stored upper-case. */
export const featureKeySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9_]{1,47}$/, "Letters, numbers and _ only, starting with a letter (e.g. GOOGLE_ANALYTICS).");

const fields = {
  label: z.string().trim().min(2, "Use at least 2 characters.").max(60),
  description: z.string().trim().max(200),
  group: z.enum(groupKeys),
  status: z.enum(FEATURE_STATUS),
  showOnPricing: z.boolean(),
  sortOrder: z.coerce.number().int().min(0).max(1000),
};

export const createFeatureSchema = z.object({
  key: featureKeySchema,
  label: fields.label,
  description: fields.description.default(""),
  group: fields.group.default("core"),
  // A new feature has no code behind it yet, so it starts as "coming soon".
  status: z.enum(["live", "coming_soon"]).default("coming_soon"),
  showOnPricing: fields.showOnPricing.default(true),
  sortOrder: fields.sortOrder.default(100),
});

/** The key never changes: plans and subscriptions store it. */
export const updateFeatureSchema = z.object(fields).partial();
