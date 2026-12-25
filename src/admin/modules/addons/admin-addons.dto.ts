import { z } from "zod";

import { ADDON_TYPE } from "../../../shared/billing/billing.constants.js";
import { fields } from "../../core/admin-http.js";
import { featureKeyString, limitsSchema } from "../plans/admin-plans.dto.js";

// No defaults here: an edit only touches what it sends (zod applies defaults even in .partial()).
const addonFields = {
  code: z.string().trim().toUpperCase().min(2).max(40).regex(/^[A-Z0-9_-]+$/, "Capital letters, numbers, - and _ only."),
  name: fields.name,
  description: z.string().trim().max(300),
  type: z.enum([ADDON_TYPE.RECURRING, ADDON_TYPE.ONE_TIME]),
  unitLabel: z.string().trim().max(40),
  price: z.object({ monthly: fields.rupees.default(0), yearly: fields.rupees.default(0), oneTime: fields.rupees.default(0) }),
  /** Each unit raises these plan limits, e.g. { teamMembers: 1 } for an extra seat. */
  limitIncrements: limitsSchema,
  /** Each unit switches these features on. */
  featureGrants: z.array(featureKeyString).max(10),
  isActive: z.boolean(),
  showOnPricing: z.boolean(),
  sortOrder: z.coerce.number().int().min(0).max(1000),
};

export const createAddonSchema = z.object({
  ...addonFields,
  description: addonFields.description.default(""),
  type: addonFields.type.default(ADDON_TYPE.RECURRING),
  unitLabel: addonFields.unitLabel.default(""),
  limitIncrements: addonFields.limitIncrements.default({}),
  featureGrants: addonFields.featureGrants.default([]),
  isActive: addonFields.isActive.default(true),
  showOnPricing: addonFields.showOnPricing.default(false),
  sortOrder: addonFields.sortOrder.default(0),
});
export const updateAddonSchema = z.object(addonFields).partial();
export const addonListSchema = z.object({ status: z.enum(["all", "active", "archived"]).default("active") });
