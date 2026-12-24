import { z } from "zod";

import { COUPON_DURATION, DISCOUNT_TYPE } from "../../../shared/billing/billing.constants.js";
import { fields } from "../../core/admin-http.js";

const date = z.union([z.coerce.date(), z.null()]).optional();

// No defaults here: an edit only touches what it sends (zod applies defaults even in .partial()).
const couponFields = {
  code: z.string().trim().toUpperCase().min(3, "Use at least 3 characters.").max(30).regex(/^[A-Z0-9_-]+$/, "Capital letters, numbers, - and _ only."),
  name: fields.name,
  description: z.string().trim().max(300),
  discountType: z.enum([DISCOUNT_TYPE.PERCENT, DISCOUNT_TYPE.FLAT]),
  value: z.coerce.number().positive("Enter a discount above 0.").max(10_000_000),
  duration: z.enum([COUPON_DURATION.ONCE, COUPON_DURATION.REPEATING, COUPON_DURATION.FOREVER]),
  durationCycles: z.coerce.number().int().min(1).max(60),
  validFrom: date,
  validUntil: date,
  planIds: z.array(z.string().regex(/^[a-f\d]{24}$/i, "Pick plans from the list.")).max(50),
  maxRedemptions: z.coerce.number().int().min(0).max(1_000_000),
  isActive: z.boolean(),
};

const createFields = {
  ...couponFields,
  description: couponFields.description.default(""),
  duration: couponFields.duration.default(COUPON_DURATION.ONCE),
  durationCycles: couponFields.durationCycles.default(1),
  planIds: couponFields.planIds.default([]),
  maxRedemptions: couponFields.maxRedemptions.default(0),
  isActive: couponFields.isActive.default(true),
};

const checks = <T extends z.ZodTypeAny>(schema: T) =>
  schema
    .refine((v: any) => v.discountType !== DISCOUNT_TYPE.PERCENT || v.value === undefined || v.value <= 100, { path: ["value"], message: "A percent discount can't be over 100." })
    .refine((v: any) => !v.validFrom || !v.validUntil || v.validUntil > v.validFrom, { path: ["validUntil"], message: "End date must be after the start date." });

export const createCouponSchema = checks(z.object(createFields));
export const updateCouponSchema = checks(z.object(couponFields).partial());
export const couponListSchema = z.object({ status: z.enum(["all", "active", "archived"]).default("active") });
export const validateCouponSchema = z.object({ code: z.string().trim().toUpperCase().min(1).max(30), planId: z.string().optional() });
