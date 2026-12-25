import { Types } from "mongoose";
import type { z } from "zod";

import { SUBSCRIPTION_STATUS } from "../../../constants/subscription.constant.js";
import { OrganizationSubscription } from "../../../models/organization-subscription.model.js";
import { Organization } from "../../../models/organization.model.js";
import { SubscriptionEvent } from "../../../models/subscription-event.model.js";
import { Plan } from "../../../models/subscription.model.js";
import { SubscriptionService } from "../../../services/subscription.service.js";
import { ACTIVATION, toRupees } from "../../../shared/billing/billing.constants.js";
import { serializeInvoice } from "../../../shared/billing/invoice-view.js";
import type { SubscriptionTerms } from "../../../shared/billing/models/invoice.model.js";
import type { Quote } from "../../../shared/billing/pricing/pricing.js";
import { quote } from "../../../shared/billing/services/quote.service.js";
import { SUBSCRIPTION_EVENT_ADMIN, applySubscriptionTerms } from "../../../shared/billing/services/subscription-terms.service.js";
import { HttpError } from "../../../utils/http.error.js";
import { assertFeatureKeys } from "../../../shared/billing/services/feature-catalog.service.js";
import { addDaysUtc } from "../../../utils/subscription-date.util.js";
import { audit, diff } from "../../core/admin-audit.js";
import { escapeRegex, pagination, type AdminActor } from "../../core/admin-http.js";
import { createDraft, sendInvoice } from "../invoices/admin-invoices.service.js";
import type { complimentarySchema, createSubscriptionSchema, extendSchema, quoteSchema, statusSchema, subscriptionListSchema, termsSchema } from "./admin-subscriptions.dto.js";

// Subscriptions sold by Kyra (Zoho / Razorpay style): pick a plan, interval and periods, add-ons,
// an offer or a custom rate, see the price live (calculator), then either
//   - activation "on_payment": an invoice with a Razorpay link goes out; the plan starts when paid, or
//   - activation "now": the plan starts at once (trusted client, paid offline, or complimentary).
// Per-client limits and features override the plan for this client only.

const subscriptions = new SubscriptionService();

/** The calculator result in rupees, as the dashboard shows it. */
export function quoteView(q: Quote) {
  return {
    interval: q.interval,
    cycles: q.cycles,
    currency: q.currency,
    lines: q.lines.map((line) => ({ ...line, unitPrice: toRupees(line.unitPaise), amount: toRupees(line.amountPaise) })),
    subtotal: toRupees(q.subtotalPaise),
    discount: q.discount ? { label: q.discount.label, type: q.discount.type, value: q.discount.value, amount: toRupees(q.discount.amountPaise) } : null,
    taxMode: q.taxMode,
    pricesIncludeTax: q.pricesIncludeTax,
    taxable: toRupees(q.taxablePaise),
    taxes: q.taxes.map((tax) => ({ label: tax.label, ratePercent: tax.ratePercent, amount: toRupees(tax.amountPaise) })),
    tax: toRupees(q.taxPaise),
    total: toRupees(q.totalPaise),
    listPrice: toRupees(q.listPricePaise),
    price: toRupees(q.pricePaise),
    recurringPerCycle: toRupees(q.recurringPerCyclePaise),
    monthlyEquivalent: toRupees(q.monthlyEquivalentPaise),
    limits: q.limits,
    features: q.features,
    warnings: q.warnings,
  };
}

async function findOrg(id: string) {
  const org = await Organization.findById(id).select("name").lean();
  if (!org) throw HttpError.notFound("Client not found.", undefined, "CLIENT_NOT_FOUND");
  return org as unknown as { _id: Types.ObjectId; name: string };
}

async function findSubscription(organizationId: string) {
  const sub = await OrganizationSubscription.findOne({ organizationId });
  if (!sub) throw HttpError.notFound("This client has no subscription yet. Set one up first.", undefined, "SUBSCRIPTION_NOT_FOUND");
  return sub;
}

const subSnapshot = (sub: any) => ({
  planCode: sub.planCode,
  status: sub.status,
  billingInterval: sub.billingInterval || null,
  currentPeriodStart: sub.currentPeriodStart,
  currentPeriodEnd: sub.currentPeriodEnd,
  trialEndAt: sub.trialEndAt || null,
  cancelAtPeriodEnd: Boolean(sub.cancelAtPeriodEnd),
  customPrice: sub.customPrice ?? null,
  limitOverrides: sub.limitOverrides || {},
  featureOverrides: sub.featureOverrides || {},
  adminNote: sub.adminNote || "",
  holdReason: sub.holdReason || null,
  complimentary: sub.complimentary ? { kind: sub.complimentary.kind, until: sub.complimentary.until || null, reason: sub.complimentary.reason || "" } : null,
});

/** "No end date" is stored as a far-off period end, so every date check in the CRM just works. */
const NO_END = new Date(Date.UTC(2099, 11, 31, 23, 59, 59));
const KIND_LABEL = { test: "test account", complimentary: "complimentary plan" } as const;

export const adminSubscriptionsService = {
  async quote(input: z.output<typeof quoteSchema>) {
    const result = await quote({ ...input, planId: input.planId || null });
    return {
      quote: quoteView(result.quote),
      period: result.period,
      plan: result.plan ? { id: String(result.plan._id), name: result.plan.name, code: result.plan.code } : null,
      coupon: result.coupon ? { id: String(result.coupon._id), code: result.coupon.code, name: result.coupon.name } : null,
      customer: result.customer,
    };
  },

  async createForClient(actor: AdminActor, organizationId: string, input: z.output<typeof createSubscriptionSchema>) {
    const org = await findOrg(organizationId);
    await assertFeatureKeys(input.featureOverrides, "featureOverrides");
    const result = await quote({ ...input, organizationId });
    if (!result.plan || !result.period) throw HttpError.badRequest("Pick a plan.", [{ field: "planId", message: "Pick a plan." }], "PLAN_REQUIRED");

    const terms: SubscriptionTerms = {
      planId: result.plan._id as any,
      planCode: result.plan.code || result.plan.name,
      planName: result.plan.name,
      interval: result.quote.interval,
      cycles: result.quote.cycles,
      startAt: result.period.startAt,
      endAt: result.period.endAt,
      customPrice: input.customPrice ?? null,
      addonItems: result.addons.map((a) => ({ addonId: a.id, code: a.code, name: a.name, quantity: a.quantity, unitPrice: a.unitPrice, type: a.type })),
      limitOverrides: input.limitOverrides || {},
      featureOverrides: input.featureOverrides || {},
      activation: input.activation,
      appliedAt: null,
    };

    const wantsInvoice = input.invoice.create && result.quote.totalPaise > 0;
    if (input.activation === ACTIVATION.ON_PAYMENT && !wantsInvoice) {
      throw HttpError.badRequest("Nothing to pay on this subscription, so start it now instead.", [{ field: "activation", message: "Start now." }], "SUBSCRIPTION_NOTHING_TO_PAY");
    }

    if (input.activation === ACTIVATION.NOW) {
      await applySubscriptionTerms(organizationId, terms, { source: "admin", adminId: actor.id, adminNote: input.adminNote });
      terms.appliedAt = new Date();
    }

    let invoice = null;
    let delivery: { emailSent: boolean; emailError: string | null; paymentLinkError: string | null } | null = null;
    if (wantsInvoice) {
      invoice = await createDraft(actor, {
        organizationId,
        quote: result.quote,
        couponId: result.coupon ? String(result.coupon._id) : undefined,
        couponCode: result.coupon?.code,
        dueInDays: input.invoice.dueInDays,
        notes: input.invoice.notes,
        terms,
      });
      if (input.invoice.send) {
        const sent = await sendInvoice(actor, invoice, input.invoice.to);
        invoice = sent.invoice;
        delivery = { emailSent: sent.emailSent, emailError: sent.emailError, paymentLinkError: sent.paymentLinkError };
      }
    }
    if (input.adminNote !== undefined && input.activation !== ACTIVATION.NOW) {
      await OrganizationSubscription.updateOne({ organizationId }, { $set: { adminNote: input.adminNote } });
    }

    await audit(actor, {
      action: "subscription.create",
      targetType: "subscription",
      targetId: organizationId,
      targetLabel: org.name,
      organizationId,
      summary: `${input.activation === ACTIVATION.NOW ? "Started" : "Set up (starts on payment)"} ${terms.planName} ${terms.interval} × ${terms.cycles} for ${org.name}${input.customPrice != null ? ` at a custom ₹${input.customPrice}` : ""}`,
      after: { planCode: terms.planCode, interval: terms.interval, cycles: terms.cycles, customPrice: terms.customPrice, total: toRupees(result.quote.totalPaise), invoiceId: invoice ? String(invoice._id) : null },
    });

    return {
      activated: input.activation === ACTIVATION.NOW,
      quote: quoteView(result.quote),
      invoice: invoice ? serializeInvoice(invoice.toObject()) : null,
      delivery,
    };
  },

  /**
   * Makes the client free of charge on a plan (test account or complimentary), or changes the
   * grant (plan, end date, reason). With an end date the plan simply ends then (expired, the
   * client can buy a plan); without one it never ends. Setting up paid terms later replaces it.
   */
  async setComplimentary(actor: AdminActor, organizationId: string, input: z.output<typeof complimentarySchema>) {
    const org = (await Organization.findById(organizationId).select("name deletedAt").lean()) as { _id: Types.ObjectId; name: string; deletedAt?: Date | null } | null;
    if (!org) throw HttpError.notFound("Client not found.", undefined, "CLIENT_NOT_FOUND");
    if (org.deletedAt) throw HttpError.conflict("This client is deleted. Restore it first.", undefined, "CLIENT_DELETED");
    const plan = await Plan.findById(input.planId).select("name code isTrial").lean();
    if (!plan) throw HttpError.badRequest("Pick a plan.", [{ field: "planId", message: "That plan no longer exists." }], "PLAN_NOT_FOUND");
    if (plan.isTrial) throw HttpError.badRequest("Pick a full plan, not the trial.", [{ field: "planId", message: "Pick a full plan." }], "PLAN_IS_TRIAL");

    const existing = await OrganizationSubscription.findOne({ organizationId });
    const before = existing ? subSnapshot(existing) : null;
    const now = new Date();
    const sub = existing || new OrganizationSubscription({ organizationId, planId: plan._id, planCode: plan.code || plan.name, currentPeriodStart: now, currentPeriodEnd: now });
    const keepsStart = Boolean(existing?.complimentary);
    sub.planId = plan._id as Types.ObjectId;
    sub.planCode = plan.code || plan.name;
    sub.status = SUBSCRIPTION_STATUS.ACTIVE;
    if (!keepsStart) sub.currentPeriodStart = now;
    sub.currentPeriodEnd = input.until || NO_END;
    // With an end date it ends cleanly ("expired"), not as an unpaid renewal ("payment due").
    sub.cancelAtPeriodEnd = Boolean(input.until);
    sub.canceledAt = undefined;
    sub.billingInterval = undefined;
    sub.customPrice = 0;
    sub.managedBy = "admin";
    sub.pausedAt = undefined;
    sub.holdReason = undefined;
    sub.statusBeforePause = undefined;
    sub.complimentary = { kind: input.kind, reason: input.reason || "", until: input.until, grantedBy: actor.id, grantedAt: keepsStart ? existing!.complimentary!.grantedAt : now };
    await sub.save();

    await SubscriptionEvent.create({ subscriptionId: sub._id, organizationId, eventType: "ADMIN_COMPLIMENTARY_SET", metadata: { kind: input.kind, planCode: sub.planCode, until: input.until, reason: input.reason, adminId: actor.id } });
    await audit(actor, {
      action: "subscription.complimentary",
      targetType: "subscription",
      targetId: organizationId,
      targetLabel: org.name,
      organizationId,
      summary: `${keepsStart ? "Changed" : "Made"} ${org.name} a ${KIND_LABEL[input.kind]} on ${plan.name}, ${input.until ? `until ${input.until.toISOString().slice(0, 10)}` : "with no end date"}${input.reason ? ` (${input.reason})` : ""}`,
      ...(before ? diff(before, subSnapshot(sub)) : { after: subSnapshot(sub) }),
    });
    return subSnapshot(sub);
  },

  /** Ends a free grant now: the plan expires and the client can buy one (or you set up paid terms). */
  async endComplimentary(actor: AdminActor, organizationId: string) {
    const org = await findOrg(organizationId);
    const sub = await findSubscription(organizationId);
    if (!sub.complimentary) throw HttpError.conflict("This client isn't on a free plan.", undefined, "NOT_COMPLIMENTARY");
    const before = subSnapshot(sub);
    const kind = sub.complimentary.kind;
    sub.complimentary = undefined;
    sub.status = SUBSCRIPTION_STATUS.EXPIRED;
    sub.currentPeriodEnd = new Date();
    sub.cancelAtPeriodEnd = false;
    sub.customPrice = null;
    await sub.save();
    await SubscriptionEvent.create({ subscriptionId: sub._id, organizationId, eventType: "ADMIN_COMPLIMENTARY_ENDED", metadata: { kind, adminId: actor.id } });
    await audit(actor, {
      action: "subscription.complimentary.end",
      targetType: "subscription",
      targetId: organizationId,
      targetLabel: org.name,
      organizationId,
      summary: `Ended the ${KIND_LABEL[kind as keyof typeof KIND_LABEL] || "free plan"} of ${org.name}`,
      ...diff(before, subSnapshot(sub)),
    });
    return subSnapshot(sub);
  },

  async extend(actor: AdminActor, organizationId: string, input: z.output<typeof extendSchema>) {
    const org = await findOrg(organizationId);
    const sub = await findSubscription(organizationId);
    const before = subSnapshot(sub);
    const onTrial = subscriptions.resolveEffectiveStatus(sub) === SUBSCRIPTION_STATUS.TRIALING || (sub.status === SUBSCRIPTION_STATUS.TRIALING && sub.trialEndAt);
    const field = onTrial ? "trialEndAt" : "currentPeriodEnd";
    const current = (onTrial ? sub.trialEndAt : sub.currentPeriodEnd) || new Date();
    // Extending an ended period starts from today, so the client actually gets the days.
    const base = current.getTime() < Date.now() ? new Date() : current;
    const next = input.until || addDaysUtc(base, Number(input.days));
    if (next.getTime() <= Date.now()) throw HttpError.badRequest("The new end date must be in the future.", [{ field: "until", message: "Pick a future date." }], "SUBSCRIPTION_DATE_PAST");

    sub.set(field, next);
    if (onTrial) {
      sub.currentPeriodEnd = next.getTime() > sub.currentPeriodEnd.getTime() ? next : sub.currentPeriodEnd;
      sub.status = SUBSCRIPTION_STATUS.TRIALING;
    } else if (sub.status === SUBSCRIPTION_STATUS.EXPIRED || sub.status === SUBSCRIPTION_STATUS.PAST_DUE) {
      sub.status = SUBSCRIPTION_STATUS.ACTIVE;
    }
    await sub.save();
    await SubscriptionEvent.create({ subscriptionId: sub._id, organizationId, eventType: SUBSCRIPTION_EVENT_ADMIN.EXTENDED, metadata: { field, from: current, to: next, adminId: actor.id, reason: input.reason } });
    await audit(actor, {
      action: "subscription.extend",
      targetType: "subscription",
      targetId: organizationId,
      targetLabel: org.name,
      organizationId,
      summary: `Extended ${onTrial ? "the trial" : "the plan"} of ${org.name} to ${next.toISOString().slice(0, 10)}${input.reason ? ` (${input.reason})` : ""}`,
      ...diff(before, subSnapshot(sub)),
    });
    return subSnapshot(sub);
  },

  async setStatus(actor: AdminActor, organizationId: string, input: z.output<typeof statusSchema>) {
    const org = await findOrg(organizationId);
    const sub = await findSubscription(organizationId);
    const before = subSnapshot(sub);
    if (input.status) {
      sub.status = input.status;
      // A status picked by hand replaces any pause (use Resume to go back to the status before it).
      sub.pausedAt = undefined;
      sub.holdReason = undefined;
      sub.statusBeforePause = undefined;
      if (input.status === SUBSCRIPTION_STATUS.CANCELED) sub.canceledAt = new Date();
      // The client app re-checks dates: an "active" period that already ended would expire again.
      if (input.status === SUBSCRIPTION_STATUS.ACTIVE && sub.currentPeriodEnd.getTime() < Date.now()) {
        throw HttpError.badRequest("The period has ended. Extend it to reactivate the client.", [{ field: "status", message: "Extend first." }], "SUBSCRIPTION_PERIOD_ENDED");
      }
    }
    if (input.cancelAtPeriodEnd !== undefined) {
      sub.cancelAtPeriodEnd = input.cancelAtPeriodEnd;
      sub.canceledAt = input.cancelAtPeriodEnd ? new Date() : undefined;
    }
    await sub.save();
    await SubscriptionEvent.create({ subscriptionId: sub._id, organizationId, eventType: SUBSCRIPTION_EVENT_ADMIN.STATUS_CHANGED, metadata: { ...input, adminId: actor.id } });
    await audit(actor, {
      action: "subscription.status",
      targetType: "subscription",
      targetId: organizationId,
      targetLabel: org.name,
      organizationId,
      summary: `Changed the subscription of ${org.name}${input.status ? ` to ${input.status}` : ""}${input.cancelAtPeriodEnd !== undefined ? (input.cancelAtPeriodEnd ? ", ends at period end" : ", renews") : ""}${input.reason ? ` (${input.reason})` : ""}`,
      ...diff(before, subSnapshot(sub)),
    });
    return subSnapshot(sub);
  },

  /** Custom rate and per-client limits on the current subscription, without a new invoice. */
  async updateTerms(actor: AdminActor, organizationId: string, input: z.output<typeof termsSchema>) {
    const org = await findOrg(organizationId);
    const sub = await findSubscription(organizationId);
    await assertFeatureKeys(input.featureOverrides, "featureOverrides", sub.featureOverrides as Record<string, boolean>);
    const before = subSnapshot(sub);
    if (input.customPrice !== undefined) sub.customPrice = input.customPrice;
    if (input.limitOverrides !== undefined) sub.limitOverrides = input.limitOverrides as Record<string, number>;
    if (input.featureOverrides !== undefined) sub.featureOverrides = input.featureOverrides as Record<string, boolean>;
    if (input.adminNote !== undefined) sub.adminNote = input.adminNote;
    sub.managedBy = "admin";
    sub.markModified("limitOverrides");
    sub.markModified("featureOverrides");
    await sub.save();
    await SubscriptionEvent.create({ subscriptionId: sub._id, organizationId, eventType: SUBSCRIPTION_EVENT_ADMIN.TERMS_UPDATED, metadata: { adminId: actor.id } });
    await audit(actor, {
      action: "subscription.terms",
      targetType: "subscription",
      targetId: organizationId,
      targetLabel: org.name,
      organizationId,
      summary: `Changed custom terms for ${org.name}`,
      ...diff(before, subSnapshot(sub)),
    });
    return subSnapshot(sub);
  },

  async list(query: z.output<typeof subscriptionListSchema>) {
    const filter: Record<string, unknown> = {};
    if (query.status) filter.status = query.status;
    if (query.planCode) filter.planCode = query.planCode;
    if (query.interval) filter.billingInterval = query.interval;
    if (query.managedBy === "admin") filter.managedBy = "admin";
    if (query.managedBy === "checkout") filter.managedBy = { $ne: "admin" };
    if (query.renewingInDays) filter.currentPeriodEnd = { $gte: new Date(), $lte: addDaysUtc(new Date(), query.renewingInDays) };
    if (query.search) {
      const orgs = await Organization.find({ name: new RegExp(escapeRegex(query.search), "i") }).select("_id").limit(500).lean();
      filter.organizationId = { $in: orgs.map((o) => o._id) };
    }
    const [docs, total] = await Promise.all([
      OrganizationSubscription.find(filter).sort({ currentPeriodEnd: 1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
      OrganizationSubscription.countDocuments(filter),
    ]);
    const [orgs, plans] = await Promise.all([
      Organization.find({ _id: { $in: docs.map((d) => d.organizationId) } }).select("name email").lean(),
      Plan.find({ _id: { $in: docs.map((d) => d.planId) } }).select("name price").lean(),
    ]);
    return {
      docs: docs.map((sub) => {
        const org = orgs.find((o) => String(o._id) === String(sub.organizationId)) as any;
        const plan = plans.find((p) => String(p._id) === String(sub.planId));
        const listPrice = sub.billingInterval === "yearly" ? plan?.price?.annually ?? 0 : plan?.price?.monthly ?? 0;
        return {
          id: String(sub._id),
          organizationId: String(sub.organizationId),
          organizationName: org?.name || "",
          organizationEmail: org?.email || "",
          planCode: sub.planCode,
          planName: plan?.name || sub.planCode,
          status: subscriptions.resolveEffectiveStatus(sub as any),
          billingInterval: sub.billingInterval || null,
          price: sub.customPrice ?? listPrice,
          customPrice: sub.customPrice ?? null,
          managedBy: sub.managedBy || "checkout",
          trialEndAt: sub.trialEndAt || null,
          currentPeriodStart: sub.currentPeriodStart,
          currentPeriodEnd: sub.currentPeriodEnd,
          cancelAtPeriodEnd: Boolean(sub.cancelAtPeriodEnd),
        };
      }),
      pagination: pagination(query.page, query.limit, total, docs.length),
    };
  },
};
