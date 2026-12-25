import type { z } from "zod";

import { PLAN_CODE } from "../../../constants/subscription.constant.js";
import { OrganizationSubscription } from "../../../models/organization-subscription.model.js";
import { Plan } from "../../../models/subscription.model.js";
import { Invoice } from "../../../shared/billing/models/invoice.model.js";
import { assertFeatureKeys } from "../../../shared/billing/services/feature-catalog.service.js";
import { invalidatePublicPlans } from "../../../shared/billing/services/public-plans.service.js";
import { HttpError } from "../../../utils/http.error.js";
import { audit, diff } from "../../core/admin-audit.js";
import type { AdminActor } from "../../core/admin-http.js";
import type { createPlanSchema, planListSchema, updatePlanSchema } from "./admin-plans.dto.js";

// Plan catalog (Zoho "Plans"): price per month and per year, features switched on, limits,
// whether it shows on the pricing page (public) or is for custom deals only (private).
// Changing a plan changes it for every client on it; a one-client deal is a custom rate or
// limit override on that client's subscription instead.

/** Codes the server itself relies on (trial for new sign-ups, legacy for old accounts). */
const SYSTEM_CODES = new Set<string>(Object.values(PLAN_CODE));

const serialize = (plan: any, counts?: { total: number; active: number; trialing: number }) => ({
  id: String(plan._id),
  code: plan.code || "",
  name: plan.name,
  description: plan.description || "",
  featured: Boolean(plan.featured),
  isActive: plan.isActive !== false,
  isPublic: plan.isPublic !== false,
  isTrial: Boolean(plan.isTrial),
  isSystem: SYSTEM_CODES.has(plan.code),
  trialDays: plan.trialDays || 0,
  currency: plan.currency || "INR",
  price: { monthly: plan.price?.monthly ?? 0, annually: plan.price?.annually ?? 0 },
  button: plan.button || "",
  features: plan.features || [],
  featureMap: plan.featureMap || {},
  limits: plan.limits || {},
  sortOrder: plan.sortOrder ?? 0,
  pricesIncludeTax: plan.pricesIncludeTax !== false,
  durationDays: plan.durationDays || 30,
  subscribers: counts || { total: 0, active: 0, trialing: 0 },
  createdAt: plan.createdAt,
  updatedAt: plan.updatedAt,
});

async function subscriberCounts() {
  const rows = await OrganizationSubscription.aggregate([{ $group: { _id: { planId: "$planId", status: "$status" }, count: { $sum: 1 } } }]);
  const map = new Map<string, { total: number; active: number; trialing: number }>();
  for (const row of rows) {
    const key = String(row._id.planId);
    const entry = map.get(key) || { total: 0, active: 0, trialing: 0 };
    entry.total += row.count;
    if (row._id.status === "active") entry.active += row.count;
    if (row._id.status === "trialing") entry.trialing += row.count;
    map.set(key, entry);
  }
  return map;
}

async function findPlan(id: string) {
  const plan = await Plan.findById(id);
  if (!plan) throw HttpError.notFound("Plan not found.", undefined, "PLAN_NOT_FOUND");
  return plan;
}

async function assertUnique(code: string | undefined, name: string | undefined, exceptId?: string) {
  const or: Record<string, unknown>[] = [];
  if (code) or.push({ code });
  if (name) or.push({ name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") });
  if (!or.length) return;
  const clash = await Plan.findOne({ $or: or, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select("code name").lean();
  if (!clash) return;
  const field = code && clash.code === code ? "code" : "name";
  throw HttpError.conflict(`Another plan already uses this ${field}.`, [{ field, message: `Already used by "${clash.name}".` }], "PLAN_EXISTS");
}

const auditable = (plan: any) => {
  const s = serialize(plan);
  const { subscribers: _s, createdAt: _c, updatedAt: _u, ...rest } = s;
  return rest as Record<string, unknown>;
};

export const adminPlansService = {
  async list(query: z.output<typeof planListSchema>) {
    const filter: Record<string, unknown> = {};
    if (query.status === "active") filter.isActive = { $ne: false };
    if (query.status === "archived") filter.isActive = false;
    if (query.visibility === "public") filter.isPublic = { $ne: false };
    if (query.visibility === "private") filter.isPublic = false;
    const [plans, counts] = await Promise.all([Plan.find(filter).sort({ sortOrder: 1, "price.monthly": 1, createdAt: 1 }).lean(), subscriberCounts()]);
    return { docs: plans.map((plan) => serialize(plan, counts.get(String(plan._id)))) };
  },

  async get(id: string) {
    const [plan, counts] = await Promise.all([findPlan(id), subscriberCounts()]);
    return serialize(plan.toObject(), counts.get(id));
  },

  async create(actor: AdminActor, input: z.output<typeof createPlanSchema>) {
    await assertUnique(input.code, input.name);
    await assertFeatureKeys(input.featureMap, "featureMap");
    if (input.isTrial && input.isPublic) {
      throw HttpError.badRequest("A trial plan can't be on the pricing page.", [{ field: "isPublic", message: "Trial plans stay private." }], "PLAN_INVALID");
    }
    const plan = await Plan.create({
      ...input,
      period: "month",
      maxAccounts: input.limits?.accounts ?? 1,
      maxChatbots: input.limits?.chatbots ?? 1,
      maxWebforms: input.limits?.webhooks ?? 1,
    });
    invalidatePublicPlans();
    await audit(actor, { action: "plan.create", targetType: "plan", targetId: String(plan._id), targetLabel: plan.name, summary: `Created plan ${plan.name}`, after: auditable(plan.toObject()) });
    return serialize(plan.toObject());
  },

  async update(actor: AdminActor, id: string, input: z.output<typeof updatePlanSchema>) {
    const plan = await findPlan(id);
    const before = auditable(plan.toObject());
    if (input.code !== undefined && input.code !== plan.code && SYSTEM_CODES.has(String(plan.code))) {
      throw HttpError.badRequest("This plan's code is used by the server and can't change.", [{ field: "code", message: "Built-in plan code." }], "PLAN_SYSTEM_CODE");
    }
    await assertUnique(input.code !== plan.code ? input.code : undefined, input.name !== plan.name ? input.name : undefined, id);
    await assertFeatureKeys(input.featureMap, "featureMap", plan.featureMap as Record<string, boolean>);
    const isTrial = input.isTrial ?? plan.isTrial;
    const isPublic = input.isPublic ?? plan.isPublic;
    if (isTrial && isPublic) {
      throw HttpError.badRequest("A trial plan can't be on the pricing page.", [{ field: "isPublic", message: "Trial plans stay private." }], "PLAN_INVALID");
    }

    const { limits, featureMap, price, ...rest } = input;
    for (const [key, value] of Object.entries(rest)) {
      if (value !== undefined) plan.set(key, value);
    }
    if (price) plan.set("price", price);
    if (featureMap) plan.set("featureMap", featureMap);
    if (limits) {
      plan.set("limits", limits);
      plan.set("maxAccounts", limits.accounts ?? plan.maxAccounts);
      plan.set("maxChatbots", limits.chatbots ?? plan.maxChatbots);
      plan.set("maxWebforms", limits.webhooks ?? plan.maxWebforms);
    }
    plan.markModified("limits");
    plan.markModified("featureMap");
    await plan.save();

    // Keep the plan code copied on subscriptions in step with the plan.
    if (input.code && input.code !== before.code) {
      await OrganizationSubscription.updateMany({ planId: plan._id }, { $set: { planCode: input.code } });
    }
    invalidatePublicPlans();
    await audit(actor, { action: "plan.update", targetType: "plan", targetId: id, targetLabel: plan.name, summary: `Updated plan ${plan.name}`, ...diff(before, auditable(plan.toObject())) });
    return this.get(id);
  },

  async setStatus(actor: AdminActor, id: string, isActive: boolean) {
    const plan = await findPlan(id);
    if (!isActive && plan.code === PLAN_CODE.TRIAL) {
      throw HttpError.conflict("The trial plan gives new sign-ups their free trial and can't be archived.", undefined, "PLAN_SYSTEM");
    }
    plan.isActive = isActive;
    await plan.save();
    invalidatePublicPlans();
    await audit(actor, {
      action: isActive ? "plan.restore" : "plan.archive",
      targetType: "plan",
      targetId: id,
      targetLabel: plan.name,
      summary: `${isActive ? "Restored" : "Archived"} plan ${plan.name}`,
    });
    return this.get(id);
  },

  async duplicate(actor: AdminActor, id: string) {
    const plan = await findPlan(id);
    const source = plan.toObject() as any;
    let code = `${source.code || "plan"}-copy`;
    let name = `${source.name} (copy)`;
    for (let n = 2; await Plan.exists({ $or: [{ code }, { name }] }); n += 1) {
      code = `${source.code || "plan"}-copy-${n}`;
      name = `${source.name} (copy ${n})`;
    }
    const { _id, createdAt, updatedAt, ...rest } = source;
    const copy = await Plan.create({ ...rest, code, name, isActive: false, isPublic: false, featured: false });
    invalidatePublicPlans();
    await audit(actor, { action: "plan.duplicate", targetType: "plan", targetId: String(copy._id), targetLabel: copy.name, summary: `Copied plan ${source.name} as ${copy.name}` });
    return serialize(copy.toObject());
  },

  /** Only a plan nobody has ever been on can be deleted; others are archived. */
  async remove(actor: AdminActor, id: string) {
    const plan = await findPlan(id);
    if (SYSTEM_CODES.has(String(plan.code))) throw HttpError.conflict("Built-in plans can't be deleted. Archive it instead.", undefined, "PLAN_SYSTEM");
    const [inUse, invoiced] = await Promise.all([
      OrganizationSubscription.exists({ planId: plan._id }),
      Invoice.exists({ "subscriptionTerms.planId": plan._id }),
    ]);
    if (inUse || invoiced) {
      throw HttpError.conflict("Clients have used this plan, so it can't be deleted. Archive it instead.", undefined, "PLAN_IN_USE");
    }
    await plan.deleteOne();
    invalidatePublicPlans();
    await audit(actor, { action: "plan.delete", targetType: "plan", targetId: id, targetLabel: plan.name, summary: `Deleted plan ${plan.name}`, before: auditable(plan.toObject()) });
    return { deleted: true };
  },
};
