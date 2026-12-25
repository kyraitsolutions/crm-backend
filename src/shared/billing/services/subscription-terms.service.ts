import { SUBSCRIPTION_STATUS } from "../../../constants/subscription.constant.js";
import { OrganizationSubscription } from "../../../models/organization-subscription.model.js";
import { SubscriptionEvent } from "../../../models/subscription-event.model.js";
import { Plan } from "../../../models/subscription.model.js";
import { HttpError } from "../../../utils/http.error.js";
import { addMonthsUtc } from "../../../utils/subscription-date.util.js";
import type { BillingInterval } from "../billing.constants.js";
import { BillingAddon } from "../models/addon.model.js";
import type { SubscriptionTerms } from "../models/invoice.model.js";

// Puts a client on a plan with the terms Kyra agreed (custom rate, add-ons, limit overrides).
// Used by the admin dashboard ("activate now") and by invoice payment ("activate on payment").
// One subscription per organization, as the client app expects: it is updated in place.

export const SUBSCRIPTION_EVENT_ADMIN = {
  TERMS_APPLIED: "ADMIN_TERMS_APPLIED",
  TERMS_UPDATED: "ADMIN_TERMS_UPDATED",
  EXTENDED: "ADMIN_EXTENDED",
  STATUS_CHANGED: "ADMIN_STATUS_CHANGED",
} as const;

/** End of `cycles` billing periods from `start`. */
export function periodEnd(start: Date, interval: BillingInterval, cycles: number): Date {
  return addMonthsUtc(start, (interval === "yearly" ? 12 : 1) * Math.max(1, cycles));
}

export async function applySubscriptionTerms(
  organizationId: string,
  termsInput: Omit<SubscriptionTerms, "appliedAt">,
  meta: { source: "admin" | "invoice_payment"; invoiceId?: string; adminId?: string; adminNote?: string },
) {
  // Terms read from an invoice are Mongoose sub-documents; spreading those copies internals, not
  // fields, so work on a plain copy.
  const terms = (typeof (termsInput as any)?.toObject === "function" ? (termsInput as any).toObject() : termsInput) as Omit<SubscriptionTerms, "appliedAt">;
  const plan = await Plan.findById(terms.planId);
  if (!plan) throw HttpError.notFound("The plan for these terms no longer exists.", undefined, "PLAN_NOT_FOUND");

  // Copy each add-on's limit increments and feature grants, so later catalog edits don't change
  // what this client already bought.
  const addonDocs = terms.addonItems?.length
    ? await BillingAddon.find({ _id: { $in: terms.addonItems.map((item) => item.addonId) } }).lean()
    : [];
  const addonItems = (terms.addonItems || []).map((item) => {
    const doc = addonDocs.find((a) => String(a._id) === item.addonId);
    return { ...item, limitIncrements: doc?.limitIncrements || {}, featureGrants: doc?.featureGrants || [] };
  });

  const set = {
    planId: plan._id,
    planCode: plan.code || plan.name,
    status: SUBSCRIPTION_STATUS.ACTIVE,
    currentPeriodStart: terms.startAt,
    currentPeriodEnd: terms.endAt,
    billingInterval: terms.interval,
    cancelAtPeriodEnd: false,
    customPrice: terms.customPrice ?? null,
    addonItems,
    limitOverrides: terms.limitOverrides || {},
    featureOverrides: terms.featureOverrides || {},
    managedBy: "admin" as const,
    ...(meta.adminNote !== undefined ? { adminNote: meta.adminNote } : {}),
  };

  const subscription = await OrganizationSubscription.findOneAndUpdate(
    { organizationId },
    // New terms (an admin change or a paid invoice) also lift a pause and end a free (complimentary) grant.
    { $set: set, $unset: { canceledAt: 1, expirationPromptShownAt: 1, expirationPromptDismissedAt: 1, pausedAt: 1, holdReason: 1, statusBeforePause: 1, complimentary: 1 } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  );

  await SubscriptionEvent.create({
    subscriptionId: subscription._id,
    organizationId,
    eventType: SUBSCRIPTION_EVENT_ADMIN.TERMS_APPLIED,
    metadata: {
      source: meta.source,
      invoiceId: meta.invoiceId,
      adminId: meta.adminId,
      planCode: set.planCode,
      interval: terms.interval,
      cycles: terms.cycles,
      customPrice: set.customPrice,
      periodEnd: terms.endAt,
    },
  });

  return subscription;
}
