import type { z } from "zod";

import { BillingAddon } from "../../../shared/billing/models/addon.model.js";
import { HttpError } from "../../../utils/http.error.js";
import { assertFeatureKeys } from "../../../shared/billing/services/feature-catalog.service.js";
import { audit, diff } from "../../core/admin-audit.js";
import type { AdminActor } from "../../core/admin-http.js";
import { invalidatePublicPlans } from "../../../shared/billing/services/public-plans.service.js";
import type { createAddonSchema, updateAddonSchema } from "./admin-addons.dto.js";

// Add-on catalog (Zoho "Addons"): extra seats, message packs, a one-time setup fee. Picked in the
// calculator when a subscription is set up for a client. Archived, never deleted: old invoices
// and subscriptions still name them.

export const serializeAddon = (addon: any) => ({
  id: String(addon._id),
  code: addon.code,
  name: addon.name,
  description: addon.description || "",
  type: addon.type,
  unitLabel: addon.unitLabel || "",
  currency: addon.currency || "INR",
  price: { monthly: addon.price?.monthly ?? 0, yearly: addon.price?.yearly ?? 0, oneTime: addon.price?.oneTime ?? 0 },
  limitIncrements: addon.limitIncrements || {},
  featureGrants: addon.featureGrants || [],
  isActive: addon.isActive !== false,
  showOnPricing: Boolean(addon.showOnPricing),
  sortOrder: addon.sortOrder ?? 0,
  createdAt: addon.createdAt,
  updatedAt: addon.updatedAt,
});

async function findAddon(id: string) {
  const addon = await BillingAddon.findById(id);
  if (!addon) throw HttpError.notFound("Add-on not found.", undefined, "ADDON_NOT_FOUND");
  return addon;
}

async function assertCodeFree(code: string, exceptId?: string) {
  if (await BillingAddon.exists({ code, ...(exceptId ? { _id: { $ne: exceptId } } : {}) })) {
    throw HttpError.conflict("Another add-on uses this code.", [{ field: "code", message: "Already used." }], "ADDON_EXISTS");
  }
}

export const adminAddonsService = {
  async list(status: "all" | "active" | "archived") {
    const filter = status === "all" ? {} : { isActive: status === "active" };
    return { docs: (await BillingAddon.find(filter).sort({ sortOrder: 1, name: 1 }).lean()).map(serializeAddon) };
  },

  async create(actor: AdminActor, input: z.output<typeof createAddonSchema>) {
    await assertCodeFree(input.code);
    await assertFeatureKeys(input.featureGrants, "featureGrants");
    const addon = await BillingAddon.create({ ...input, createdBy: actor.id, updatedBy: actor.id });
    invalidatePublicPlans();
    await audit(actor, { action: "addon.create", targetType: "addon", targetId: String(addon._id), targetLabel: addon.name, summary: `Created add-on ${addon.name}`, after: serializeAddon(addon) });
    return serializeAddon(addon);
  },

  async update(actor: AdminActor, id: string, input: z.output<typeof updateAddonSchema>) {
    const addon = await findAddon(id);
    const before = serializeAddon(addon);
    if (input.code && input.code !== addon.code) await assertCodeFree(input.code, id);
    await assertFeatureKeys(input.featureGrants, "featureGrants", addon.featureGrants);
    for (const [key, value] of Object.entries(input)) if (value !== undefined) addon.set(key, value);
    addon.set("updatedBy", actor.id);
    addon.markModified("limitIncrements");
    await addon.save();
    invalidatePublicPlans();
    await audit(actor, { action: "addon.update", targetType: "addon", targetId: id, targetLabel: addon.name, summary: `Updated add-on ${addon.name}`, ...diff(before, serializeAddon(addon)) });
    return serializeAddon(addon);
  },

  async archive(actor: AdminActor, id: string) {
    const addon = await findAddon(id);
    addon.isActive = false;
    addon.set("updatedBy", actor.id);
    await addon.save();
    invalidatePublicPlans();
    await audit(actor, { action: "addon.archive", targetType: "addon", targetId: id, targetLabel: addon.name, summary: `Archived add-on ${addon.name}` });
    return serializeAddon(addon);
  },
};
