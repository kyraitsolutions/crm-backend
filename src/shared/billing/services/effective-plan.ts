import { effectiveFeatures, effectiveLimits } from "../pricing/pricing.js";

type PlanLike = { limits?: Record<string, number>; featureMap?: Record<string, boolean>; toObject?: () => any } | null;
type SubscriptionLike = {
  addonItems?: { quantity: number; limitIncrements?: Record<string, number>; featureGrants?: string[] }[] | null;
  limitOverrides?: Record<string, number> | null;
  featureOverrides?: Record<string, boolean> | null;
};

const hasKeys = (value?: Record<string, unknown> | null) => Boolean(value && Object.keys(value).length);

/**
 * The plan as this client actually has it: plan limits + add-on increments + per-client overrides
 * set in the admin dashboard. With no custom terms, the plan itself is returned unchanged, so
 * self-serve clients behave exactly as before.
 */
export function withSubscriptionOverrides<T extends PlanLike>(plan: T, subscription: SubscriptionLike | null): T {
  if (!plan || !subscription) return plan;
  const addons = (subscription.addonItems || []).filter((item) => Number(item.quantity) > 0);
  if (!addons.length && !hasKeys(subscription.limitOverrides) && !hasKeys(subscription.featureOverrides)) return plan;

  const base = typeof plan.toObject === "function" ? plan.toObject() : { ...plan };
  return {
    ...base,
    limits: effectiveLimits(base.limits || {}, addons, subscription.limitOverrides || {}),
    featureMap: effectiveFeatures(base.featureMap || {}, addons, subscription.featureOverrides || {}),
  } as T;
}
