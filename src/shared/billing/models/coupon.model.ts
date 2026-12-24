import { Schema, model, type Document, type Types } from "mongoose";

import { COUPON_DURATION, DISCOUNT_TYPE, type CouponDuration, type DiscountType } from "../billing.constants.js";

// Offers (Zoho "Coupons"): a code like DIWALI20 for 20% off, limited by date, plans and uses.
// Applied in the calculator; the discount is copied onto the invoice, so later edits to the
// coupon never change an invoice already issued.

export interface CouponDocument extends Document {
  code: string;
  name: string;
  description: string;
  discountType: DiscountType;
  value: number;
  duration: CouponDuration;
  /** For "repeating": how many billing periods the discount lasts. */
  durationCycles: number;
  validFrom?: Date | null;
  validUntil?: Date | null;
  /** Empty = every plan. */
  planIds: Types.ObjectId[];
  maxRedemptions: number; // 0 = unlimited
  redeemedCount: number;
  isActive: boolean;
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const couponSchema = new Schema<CouponDocument>(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    discountType: { type: String, enum: Object.values(DISCOUNT_TYPE), required: true },
    value: { type: Number, required: true, min: 0 },
    duration: { type: String, enum: Object.values(COUPON_DURATION), default: COUPON_DURATION.ONCE },
    durationCycles: { type: Number, default: 1 },
    validFrom: { type: Date, default: null },
    validUntil: { type: Date, default: null },
    planIds: [{ type: Schema.Types.ObjectId, ref: "Plan" }],
    maxRedemptions: { type: Number, default: 0 },
    redeemedCount: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true, index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "AdminUser" },
    updatedBy: { type: Schema.Types.ObjectId, ref: "AdminUser" },
  },
  { timestamps: true, versionKey: false },
);

export const BillingCoupon = model<CouponDocument>("BillingCoupon", couponSchema);

/** Why a coupon can't be used right now, or null when it can. */
export function couponProblem(
  coupon: Pick<CouponDocument, "isActive" | "validFrom" | "validUntil" | "maxRedemptions" | "redeemedCount" | "planIds">,
  planId: string | null,
  now = new Date(),
): string | null {
  if (!coupon.isActive) return "This offer is switched off.";
  if (coupon.validFrom && now < coupon.validFrom) return "This offer hasn't started yet.";
  if (coupon.validUntil && now > coupon.validUntil) return "This offer has ended.";
  if (coupon.maxRedemptions > 0 && coupon.redeemedCount >= coupon.maxRedemptions) return "This offer has been used up.";
  if (coupon.planIds?.length && (!planId || !coupon.planIds.some((id) => String(id) === planId))) {
    return "This offer doesn't apply to the chosen plan.";
  }
  return null;
}
