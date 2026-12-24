import type { z } from "zod";

import { BillingCoupon, couponProblem } from "../../../shared/billing/models/coupon.model.js";
import { Invoice } from "../../../shared/billing/models/invoice.model.js";
import { HttpError } from "../../../utils/http.error.js";
import { audit, diff } from "../../core/admin-audit.js";
import type { AdminActor } from "../../core/admin-http.js";
import type { createCouponSchema, updateCouponSchema } from "./admin-coupons.dto.js";

// Offers (Zoho "Coupons"): DIWALI20 = 20% off, limited by dates, plans and number of uses.
// Used in the calculator; the discount is copied onto the invoice when it is issued, and the use
// is counted then (drafts don't use up an offer).

export const serializeCoupon = (coupon: any) => ({
  id: String(coupon._id),
  code: coupon.code,
  name: coupon.name,
  description: coupon.description || "",
  discountType: coupon.discountType,
  value: coupon.value,
  duration: coupon.duration,
  durationCycles: coupon.durationCycles || 1,
  validFrom: coupon.validFrom || null,
  validUntil: coupon.validUntil || null,
  planIds: (coupon.planIds || []).map(String),
  maxRedemptions: coupon.maxRedemptions || 0,
  redeemedCount: coupon.redeemedCount || 0,
  isActive: coupon.isActive !== false,
  problem: couponProblem(coupon, null) === "This offer doesn't apply to the chosen plan." ? null : couponProblem(coupon, null),
  createdAt: coupon.createdAt,
  updatedAt: coupon.updatedAt,
});

async function findCoupon(id: string) {
  const coupon = await BillingCoupon.findById(id);
  if (!coupon) throw HttpError.notFound("Offer not found.", undefined, "COUPON_NOT_FOUND");
  return coupon;
}

export const adminCouponsService = {
  async list(status: "all" | "active" | "archived") {
    const filter = status === "all" ? {} : { isActive: status === "active" };
    return { docs: (await BillingCoupon.find(filter).sort({ createdAt: -1 }).lean()).map(serializeCoupon) };
  },

  async create(actor: AdminActor, input: z.output<typeof createCouponSchema>) {
    if (await BillingCoupon.exists({ code: input.code })) {
      throw HttpError.conflict("Another offer uses this code.", [{ field: "code", message: "Already used." }], "COUPON_EXISTS");
    }
    const coupon = await BillingCoupon.create({ ...input, createdBy: actor.id, updatedBy: actor.id });
    await audit(actor, { action: "coupon.create", targetType: "coupon", targetId: String(coupon._id), targetLabel: coupon.code, summary: `Created offer ${coupon.code}`, after: serializeCoupon(coupon) });
    return serializeCoupon(coupon);
  },

  async update(actor: AdminActor, id: string, input: z.output<typeof updateCouponSchema>) {
    const coupon = await findCoupon(id);
    const before = serializeCoupon(coupon);
    if (input.code && input.code !== coupon.code) {
      if (coupon.redeemedCount > 0) throw HttpError.conflict("This offer has been used, so its code can't change.", [{ field: "code", message: "Already used on invoices." }], "COUPON_USED");
      if (await BillingCoupon.exists({ code: input.code, _id: { $ne: id } })) {
        throw HttpError.conflict("Another offer uses this code.", [{ field: "code", message: "Already used." }], "COUPON_EXISTS");
      }
    }
    for (const [key, value] of Object.entries(input)) if (value !== undefined) coupon.set(key, value);
    coupon.set("updatedBy", actor.id);
    await coupon.save();
    await audit(actor, { action: "coupon.update", targetType: "coupon", targetId: id, targetLabel: coupon.code, summary: `Updated offer ${coupon.code}`, ...diff(before, serializeCoupon(coupon)) });
    return serializeCoupon(coupon);
  },

  /** Unused offers are deleted; used ones are switched off (invoices keep their discount). */
  async remove(actor: AdminActor, id: string) {
    const coupon = await findCoupon(id);
    const used = coupon.redeemedCount > 0 || (await Invoice.exists({ "discount.couponId": coupon._id }));
    if (used) {
      coupon.isActive = false;
      await coupon.save();
    } else {
      await coupon.deleteOne();
    }
    await audit(actor, { action: used ? "coupon.archive" : "coupon.delete", targetType: "coupon", targetId: id, targetLabel: coupon.code, summary: `${used ? "Switched off" : "Deleted"} offer ${coupon.code}` });
    return { deleted: !used, archived: Boolean(used) };
  },

  /** Calculator check: can this code be used for this plan now? */
  async validate(code: string, planId?: string) {
    const coupon = await BillingCoupon.findOne({ code });
    if (!coupon) throw HttpError.notFound("No offer with this code.", [{ field: "couponCode", message: "Code not found." }], "COUPON_NOT_FOUND");
    const problem = couponProblem(coupon, planId || null);
    if (problem) throw HttpError.badRequest(problem, [{ field: "couponCode", message: problem }], "COUPON_UNAVAILABLE");
    return serializeCoupon(coupon);
  },
};
