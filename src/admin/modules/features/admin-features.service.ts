import type { z } from "zod";

import { OrganizationSubscription } from "../../../models/organization-subscription.model.js";
import { Plan } from "../../../models/subscription.model.js";
import { BillingAddon as Addon } from "../../../shared/billing/models/addon.model.js";
import { FEATURE_GROUPS, PlanFeature } from "../../../shared/billing/models/plan-feature.model.js";
import { invalidateFeatureCatalog, isEnforced, listFeatures } from "../../../shared/billing/services/feature-catalog.service.js";
import { invalidatePublicPlans } from "../../../shared/billing/services/public-plans.service.js";
import { HttpError } from "../../../utils/http.error.js";
import { audit, diff } from "../../core/admin-audit.js";
import type { AdminActor } from "../../core/admin-http.js";
import type { createFeatureSchema, updateFeatureSchema } from "./admin-features.dto.js";

// Feature catalog in the admin (Billing › Features): add what plans can include (Google Analytics,
// Meta Ads, Exotel calling…), group it, mark it live / coming soon / retired, and choose whether
// plan cards list it. Plans then switch it on in their editor.

const snapshot = (f: any) => ({
  key: f.key,
  label: f.label,
  description: f.description || "",
  group: f.group,
  status: f.status,
  showOnPricing: f.showOnPricing !== false,
  sortOrder: f.sortOrder ?? 100,
});

async function usage() {
  const [plans, addons] = await Promise.all([Plan.find().select("featureMap name isActive").lean(), Addon.find().select("featureGrants").lean()]);
  const count = new Map<string, { plans: string[]; addons: number }>();
  const entry = (key: string) => count.get(key) || count.set(key, { plans: [], addons: 0 }).get(key)!;
  for (const plan of plans as any[]) for (const [key, on] of Object.entries(plan.featureMap || {})) if (on) entry(key).plans.push(plan.name);
  for (const addon of addons as any[]) for (const key of addon.featureGrants || []) entry(key).addons += 1;
  return count;
}

async function findFeature(id: string) {
  const feature = await PlanFeature.findById(id);
  if (!feature) throw HttpError.notFound("Feature not found.", undefined, "FEATURE_NOT_FOUND");
  return feature;
}

export const adminFeaturesService = {
  async list() {
    const [docs, used] = await Promise.all([listFeatures(), usage()]);
    return {
      groups: FEATURE_GROUPS,
      docs: docs.map((f) => ({ ...f, usedBy: { plans: used.get(f.key)?.plans || [], addons: used.get(f.key)?.addons || 0 } })),
    };
  },

  async create(actor: AdminActor, input: z.output<typeof createFeatureSchema>) {
    if (await PlanFeature.exists({ key: input.key })) {
      throw HttpError.conflict("A feature with this key already exists.", [{ field: "key", message: "Already used." }], "FEATURE_EXISTS");
    }
    const feature = await PlanFeature.create({ ...input, isSystem: false });
    invalidateFeatureCatalog();
    invalidatePublicPlans();
    await audit(actor, { action: "feature.create", targetType: "feature", targetId: String(feature._id), targetLabel: feature.label, summary: `Added feature ${feature.label} (${feature.key})`, after: snapshot(feature) });
    return { ...snapshot(feature), id: String(feature._id), isSystem: false, enforced: isEnforced(feature.key) };
  },

  async update(actor: AdminActor, id: string, input: z.output<typeof updateFeatureSchema>) {
    const feature = await findFeature(id);
    if (feature.isSystem && input.status && input.status !== "live") {
      throw HttpError.badRequest("Built-in features are used by the CRM and stay live.", [{ field: "status", message: "Built-in features stay live." }], "FEATURE_SYSTEM");
    }
    const before = snapshot(feature);
    for (const [key, value] of Object.entries(input)) if (value !== undefined) feature.set(key, value);
    await feature.save();
    invalidateFeatureCatalog();
    invalidatePublicPlans();
    await audit(actor, { action: "feature.update", targetType: "feature", targetId: id, targetLabel: feature.label, summary: `Updated feature ${feature.label}`, ...diff(before, snapshot(feature)) });
    return { ...snapshot(feature), id, isSystem: feature.isSystem, enforced: isEnforced(feature.key) };
  },

  /** Only a feature nothing uses can be deleted; otherwise retire it. */
  async remove(actor: AdminActor, id: string) {
    const feature = await findFeature(id);
    if (feature.isSystem) throw HttpError.conflict("Built-in features can't be deleted.", undefined, "FEATURE_SYSTEM");
    const key = feature.key;
    const [onPlan, onAddon, onSub] = await Promise.all([
      Plan.exists({ [`featureMap.${key}`]: { $exists: true } }),
      Addon.exists({ featureGrants: key }),
      OrganizationSubscription.exists({ [`featureOverrides.${key}`]: { $exists: true } }),
    ]);
    if (onPlan || onAddon || onSub) {
      throw HttpError.conflict("Plans, add-ons or clients use this feature, so it can't be deleted. Retire it instead.", undefined, "FEATURE_IN_USE");
    }
    await feature.deleteOne();
    invalidateFeatureCatalog();
    invalidatePublicPlans();
    await audit(actor, { action: "feature.delete", targetType: "feature", targetId: id, targetLabel: feature.label, summary: `Deleted feature ${feature.label} (${key})`, before: snapshot(feature) });
    return { deleted: true };
  },
};
