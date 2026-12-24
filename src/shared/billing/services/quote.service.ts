import { Organization } from "../../../models/organization.model.js";
import { Plan } from "../../../models/subscription.model.js";
import { UserModel } from "../../../models/user.model.js";
import { HttpError } from "../../../utils/http.error.js";
import { billingConfig } from "../billing.config.js";
import { ADDON_TYPE, TAX_MODE, type BillingInterval, type DiscountType, type TaxMode } from "../billing.constants.js";
import { BillingAddon } from "../models/addon.model.js";
import { BillingCoupon, couponProblem } from "../models/coupon.model.js";
import { buildQuote, resolveTaxMode, type QuoteAddon } from "../pricing/pricing.js";
import { periodEnd } from "./subscription-terms.service.js";

// Loads what the calculator needs from the database (plan, add-ons, offer, the client's address
// for GST) and runs the pure calculator. The admin dashboard shows its result live, and invoices
// are built from the same result.

export type QuoteRequest = {
  organizationId?: string;
  planId?: string | null;
  interval: BillingInterval;
  cycles: number;
  startAt?: Date;
  customPrice?: number | null;
  addons?: { addonId: string; quantity: number }[];
  extraLines?: { description: string; quantity: number; unitPrice: number }[];
  discount?: { type: DiscountType; value: number; label?: string } | null;
  couponCode?: string | null;
  taxMode?: TaxMode | "auto";
  pricesIncludeTax?: boolean | null;
  limitOverrides?: Record<string, number>;
  featureOverrides?: Record<string, boolean>;
};

export async function customerFromOrganization(organizationId: string) {
  const org = (await Organization.findById(organizationId).lean()) as any;
  if (!org) throw HttpError.notFound("Client not found.", undefined, "CLIENT_NOT_FOUND");
  const owner = org.createdBy
    ? ((await UserModel.findById(org.createdBy).select("email").lean()) as { email?: string } | null)
    : null;
  const a = org.address || {};
  return {
    organization: org,
    customer: {
      name: String(org.name || ""),
      email: String(org.billingEmail || org.email || owner?.email || ""),
      phone: String(org.phone || ""),
      gstin: String(org.taxId || ""),
      address: [a.line1, a.line2, a.city, a.state, a.pincode, a.country].filter(Boolean).join(", "),
      state: String(a.state || ""),
      country: String(a.country || "India"),
    },
  };
}

export async function quote(request: QuoteRequest) {
  const plan = request.planId ? await Plan.findById(request.planId).lean() : null;
  if (request.planId && !plan) throw HttpError.notFound("Plan not found.", [{ field: "planId", message: "Pick a plan." }], "PLAN_NOT_FOUND");
  if (plan && plan.isActive === false) throw HttpError.badRequest("This plan is archived. Restore it or pick another.", [{ field: "planId", message: "Archived plan." }], "PLAN_ARCHIVED");

  const wanted = (request.addons || []).filter((item) => Number(item.quantity) > 0);
  const addonDocs = wanted.length ? await BillingAddon.find({ _id: { $in: wanted.map((item) => item.addonId) } }).lean() : [];
  const addons: QuoteAddon[] = wanted.map((item) => {
    const doc = addonDocs.find((a) => String(a._id) === item.addonId);
    if (!doc) throw HttpError.badRequest("An add-on no longer exists.", [{ field: "addons", message: "Remove the missing add-on." }], "ADDON_NOT_FOUND");
    const oneTime = doc.type === ADDON_TYPE.ONE_TIME;
    return {
      id: String(doc._id),
      code: doc.code,
      name: doc.name,
      type: doc.type,
      unitLabel: doc.unitLabel,
      unitPrice: oneTime ? doc.price?.oneTime || 0 : request.interval === "yearly" ? doc.price?.yearly || 0 : doc.price?.monthly || 0,
      quantity: Number(item.quantity),
      limitIncrements: doc.limitIncrements || {},
      featureGrants: doc.featureGrants || [],
    };
  });

  let coupon: any = null;
  let discount = request.discount && Number(request.discount.value) > 0 ? request.discount : null;
  if (request.couponCode) {
    coupon = await BillingCoupon.findOne({ code: String(request.couponCode).trim().toUpperCase() }).lean();
    if (!coupon) throw HttpError.badRequest("No offer with this code.", [{ field: "couponCode", message: "Code not found." }], "COUPON_NOT_FOUND");
    const problem = couponProblem(coupon, plan ? String(plan._id) : null);
    if (problem) throw HttpError.badRequest(problem, [{ field: "couponCode", message: problem }], "COUPON_UNAVAILABLE");
    discount = { type: coupon.discountType, value: coupon.value, label: `${coupon.name} (${coupon.code})` };
  }

  let taxMode: TaxMode = TAX_MODE.INTRA;
  let customer = null as Awaited<ReturnType<typeof customerFromOrganization>>["customer"] | null;
  if (request.organizationId) customer = (await customerFromOrganization(request.organizationId)).customer;
  if (request.taxMode && request.taxMode !== "auto") taxMode = request.taxMode;
  else if (customer) taxMode = resolveTaxMode(customer, billingConfig.seller.state);

  const pricesIncludeTax = request.pricesIncludeTax ?? (plan ? plan.pricesIncludeTax !== false : true);

  const result = buildQuote({
    interval: request.interval,
    cycles: request.cycles,
    plan: plan
      ? {
          id: String(plan._id),
          code: plan.code || plan.name,
          name: plan.name,
          monthlyPrice: plan.price?.monthly ?? 0,
          yearlyPrice: plan.price?.annually ?? 0,
          limits: plan.limits || {},
          featureMap: plan.featureMap || {},
        }
      : null,
    customPrice: request.customPrice,
    addons,
    extraLines: request.extraLines,
    discount,
    taxMode,
    pricesIncludeTax,
    limitOverrides: request.limitOverrides,
    featureOverrides: request.featureOverrides,
  });

  const startAt = request.startAt || new Date();
  return {
    quote: result,
    plan,
    addons,
    coupon,
    customer,
    period: plan ? { startAt, endAt: periodEnd(startAt, result.interval, result.cycles) } : null,
  };
}
