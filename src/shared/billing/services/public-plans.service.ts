import { Plan } from "../../../models/subscription.model.js";
import { FEATURE_GROUPS } from "../models/plan-feature.model.js";
import { BillingAddon } from "../models/addon.model.js";
import { LIMIT_CATALOG, listFeatures, type CatalogFeature } from "./feature-catalog.service.js";

// Plan cards for the marketing website (GET /api/public/plans, no sign-in): active, public plans in
// the admin's order (Plans › sort order, then price), with the catalog's features and the plan's
// limits in words. A public trial plan comes back with `trial: { days }`: the website shows it as a
// "free trial" card that leads to sign-up. (The CRM's own plan list never includes the trial.)
// Add or edit a plan in the admin and every pricing page shows it within a few minutes.

const nf = new Intl.NumberFormat("en-IN");

/** "Unlimited", "5 team members", "1,000 leads per month". */
function limitText(value: number, label: string) {
  if (value === -1) return `Unlimited ${label.toLowerCase()}`;
  return `${nf.format(value)} ${label.toLowerCase()}`;
}

export type PlanFeatureLine = { key: string; label: string; group: string; included: boolean; comingSoon: boolean };

/** Every catalog feature shown on pricing, marked included or not for this plan. */
export function featureLinesFor(plan: any, catalog: CatalogFeature[]): PlanFeatureLine[] {
  const map = plan.featureMap || {};
  return catalog
    .filter((f) => f.showOnPricing && f.status !== "retired")
    .map((f) => ({ key: f.key, label: f.label, group: f.group, included: Boolean(map[f.key]), comingSoon: f.status === "coming_soon" }));
}

export function limitLinesFor(plan: any) {
  const limits = plan.limits || {};
  return LIMIT_CATALOG.filter((l) => typeof limits[l.key] === "number" && limits[l.key] !== 0).map((l) => ({
    key: l.key,
    label: l.label,
    value: limits[l.key] as number,
    text: limitText(limits[l.key], l.label),
  }));
}

/** Rounded % saved by paying yearly instead of 12 months (0 when there's no saving). */
export function yearlySaving(monthly: number, annually: number) {
  if (!monthly || !annually) return 0;
  return Math.max(0, Math.round((1 - annually / (monthly * 12)) * 100));
}

export const PUBLIC_PLAN_QUERY = { isActive: { $ne: false }, isPublic: { $ne: false } };
export const PUBLIC_PLAN_SORT = { sortOrder: 1, "price.monthly": 1, createdAt: 1 } as const;

const CACHE_MS = 60_000;
let cache: { at: number; doc: unknown } | null = null;

export async function publicPlanCards() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.doc;
  const [plans, catalog, addons] = await Promise.all([
    Plan.find(PUBLIC_PLAN_QUERY).sort(PUBLIC_PLAN_SORT).lean(),
    listFeatures(),
    BillingAddon.find({ isActive: true, showOnPricing: true }).sort({ sortOrder: 1, name: 1 }).lean(),
  ]);
  const pricing = catalog.filter((f) => f.showOnPricing && f.status !== "retired");
  const doc = {
    currency: "INR",
    plans: (plans as any[]).map((plan) => {
      const monthly = plan.price?.monthly ?? 0;
      const annually = plan.price?.annually ?? 0;
      return {
        id: String(plan._id),
        code: plan.code || "",
        name: plan.name,
        description: plan.description || "",
        featured: Boolean(plan.featured),
        button: plan.button || (plan.isTrial ? "Start free trial" : monthly === 0 ? "Start free" : "Get started"),
        /** A free trial (sign-up), not something to buy: no price, "N days free". */
        trial: plan.isTrial ? { days: plan.trialDays || 14 } : null,
        price: { monthly, annually, annualPerMonth: annually ? Math.round(annually / 12) : 0 },
        yearlySavingPercent: yearlySaving(monthly, annually),
        pricesIncludeTax: plan.pricesIncludeTax !== false,
        /** Free-text bullets written on the plan in the admin ("Priority support"). */
        highlights: (plan.features || []) as string[],
        limits: limitLinesFor(plan),
        features: featureLinesFor(plan, catalog),
      };
    }),
    /** For a comparison table: the features in display order, with their groups. */
    features: pricing.map((f) => ({ key: f.key, label: f.label, description: f.description, group: f.group, comingSoon: f.status === "coming_soon" })),
    groups: FEATURE_GROUPS.filter((g) => pricing.some((f) => f.group === g.key)),
    /** Add-ons the admin marked "Show on pricing": a "Paid add-ons" block under every plan. */
    addons: (addons as any[]).map((addon) => ({
      code: addon.code,
      name: addon.name,
      description: addon.description || "",
      type: addon.type,
      unitLabel: addon.unitLabel || "",
      price: { monthly: addon.price?.monthly ?? 0, yearly: addon.price?.yearly ?? 0, oneTime: addon.price?.oneTime ?? 0 },
    })),
  };
  cache = { at: Date.now(), doc };
  return doc;
}

/** Call after a plan or the feature catalog changes, so pricing pages update straight away here. */
export const invalidatePublicPlans = () => {
  cache = null;
};
