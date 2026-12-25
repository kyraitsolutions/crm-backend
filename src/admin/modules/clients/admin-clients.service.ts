import { Types } from "mongoose";
import type { z } from "zod";

import { AccountModel } from "../../../models/accounts.model.js";
import { OrganizationSubscription } from "../../../models/organization-subscription.model.js";
import { Organization } from "../../../models/organization.model.js";
import { OrganizationMember } from "../../../models/organizationMember.model.js";
import { RoleModel } from "../../../models/role.model.js";
import { SubscriptionEvent } from "../../../models/subscription-event.model.js";
import { SubscriptionPayment } from "../../../models/subscription-payment.model.js";
import { Plan } from "../../../models/subscription.model.js";
import { UserModel } from "../../../models/user.model.js";
import { UserProfileModel } from "../../../models/userProfile.model.js";
import { SubscriptionService } from "../../../services/subscription.service.js";
import { userService } from "../../../container.js";
import { toRupees } from "../../../shared/billing/billing.constants.js";
import { Invoice } from "../../../shared/billing/models/invoice.model.js";
import { HttpError } from "../../../utils/http.error.js";
import logger from "../../../utils/logger.js";
import { audit, diff } from "../../core/admin-audit.js";
import { escapeRegex, pagination, type AdminActor } from "../../core/admin-http.js";
import { purgeDate } from "./admin-clients-purge.service.js";
import type { clientListSchema, updateOrganizationSchema, updateOwnerSchema } from "./admin-clients.dto.js";

// Clients = organizations (one per company that signed up). Kyra support reads everything about
// a client here and fixes their profile; billing changes live in the subscriptions module.

const subscriptions = new SubscriptionService();

const ownerName = (profile?: { firstName?: string; lastName?: string } | null) =>
  [profile?.firstName, profile?.lastName].filter(Boolean).join(" ").trim();

const ids = (values: unknown[]) => values.map((value) => new Types.ObjectId(String(value)));

async function findOrganization(id: string) {
  const organization = await Organization.findById(id);
  if (!organization) throw HttpError.notFound("Client not found.", undefined, "CLIENT_NOT_FOUND");
  return organization;
}

function serializeSubscription(sub: any, plan: any) {
  if (!sub) return null;
  return {
    id: String(sub._id),
    planId: String(sub.planId),
    planCode: sub.planCode,
    planName: plan?.name || sub.planCode,
    status: sub.status,
    billingInterval: sub.billingInterval || null,
    trialStartAt: sub.trialStartAt || null,
    trialEndAt: sub.trialEndAt || null,
    currentPeriodStart: sub.currentPeriodStart,
    currentPeriodEnd: sub.currentPeriodEnd,
    cancelAtPeriodEnd: Boolean(sub.cancelAtPeriodEnd),
    canceledAt: sub.canceledAt || null,
    customPrice: sub.customPrice ?? null,
    addonItems: sub.addonItems || [],
    limitOverrides: sub.limitOverrides || {},
    featureOverrides: sub.featureOverrides || {},
    managedBy: sub.managedBy || null,
    adminNote: sub.adminNote || "",
    pausedAt: sub.pausedAt || null,
    holdReason: sub.holdReason || null,
    complimentary: sub.complimentary ? { kind: sub.complimentary.kind, until: sub.complimentary.until || null, reason: sub.complimentary.reason || "", grantedAt: sub.complimentary.grantedAt || null } : null,
  };
}

type ClientFilterInput = { search?: string; status?: z.output<typeof clientListSchema>["status"]; planCode?: string };

/**
 * The organization filter for the list and for "every matching client" bulk actions. Deleted
 * clients only show under status "deleted"; every other view hides them.
 */
export async function clientFilter(query: ClientFilterInput) {
  const filter: Record<string, unknown> = { deletedAt: query.status === "deleted" ? { $ne: null } : null };

  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), "i");
    const owners = await UserModel.find({ email: rx }).select("_id").limit(200).lean();
    filter.$or = [{ name: rx }, { email: rx }, { slug: rx }, { phone: rx }, ...(owners.length ? [{ createdBy: { $in: owners.map((o) => o._id) } }] : [])];
  }

  const subStatus = query.status && !["none", "deleted", "complimentary"].includes(query.status) ? query.status : undefined;
  if (subStatus || query.planCode || query.status === "none" || query.status === "complimentary") {
    const subFilter: Record<string, unknown> = {};
    if (subStatus) subFilter.status = subStatus;
    // "Paying" (active) leaves out free plans; "complimentary" is only those.
    if (subStatus === "active") subFilter.complimentary = null;
    if (query.status === "complimentary") subFilter.complimentary = { $ne: null };
    if (query.planCode) subFilter.planCode = query.planCode;
    const orgIds = await OrganizationSubscription.distinct("organizationId", query.status === "none" ? {} : subFilter);
    filter._id = query.status === "none" ? { $nin: orgIds } : { $in: orgIds };
  }
  return filter;
}

export const adminClientsService = {
  async list(query: z.output<typeof clientListSchema>) {
    const filter = await clientFilter(query);

    const sort: Record<string, 1 | -1> =
      query.sort === "oldest" ? { createdAt: 1 } : query.sort === "name" ? { name: 1 } : { createdAt: -1 };

    let pageOrgs: any[];
    const total = await Organization.countDocuments(filter);
    if (query.sort === "renewal") {
      // Soonest renewal first: order by the subscription's period end, then page.
      const orgIdsInFilter = await Organization.distinct("_id", filter);
      const subs = await OrganizationSubscription.find({ organizationId: { $in: orgIdsInFilter } })
        .sort({ currentPeriodEnd: 1 })
        .select("organizationId")
        .lean();
      const ordered = [...subs.map((s) => String(s.organizationId)), ...orgIdsInFilter.map(String).filter((id) => !subs.some((s) => String(s.organizationId) === id))];
      const slice = ordered.slice((query.page - 1) * query.limit, query.page * query.limit);
      const docs = await Organization.find({ _id: { $in: ids(slice) } }).lean();
      pageOrgs = slice.map((id) => docs.find((doc) => String(doc._id) === id)).filter(Boolean);
    } else {
      pageOrgs = await Organization.find(filter).sort(sort).skip((query.page - 1) * query.limit).limit(query.limit).lean();
    }

    const orgIds = pageOrgs.map((org) => org._id);
    const ownerIds = pageOrgs.map((org) => org.createdBy).filter(Boolean);
    const [owners, profiles, subs, memberCounts, accountCounts] = await Promise.all([
      UserModel.find({ _id: { $in: ownerIds } }).select("email").lean(),
      UserProfileModel.find({ userId: { $in: ownerIds } }).select("userId firstName lastName phone").lean(),
      OrganizationSubscription.find({ organizationId: { $in: orgIds } }).lean(),
      OrganizationMember.aggregate([{ $match: { organizationId: { $in: orgIds } } }, { $group: { _id: "$organizationId", count: { $sum: 1 } } }]),
      AccountModel.aggregate([{ $match: { organizationId: { $in: orgIds } } }, { $group: { _id: "$organizationId", count: { $sum: 1 } } }]),
    ]);
    const plans = await Plan.find({ _id: { $in: subs.map((sub) => sub.planId) } }).select("name code price").lean();

    const docs = pageOrgs.map((org) => {
      const owner = owners.find((user) => String(user._id) === String(org.createdBy));
      const profile = profiles.find((p: any) => String(p.userId) === String(org.createdBy)) as any;
      const sub = subs.find((s) => String(s.organizationId) === String(org._id));
      const plan = sub ? plans.find((p) => String(p._id) === String(sub.planId)) : null;
      return {
        id: String(org._id),
        name: org.name,
        email: org.email || "",
        slug: org.slug,
        phone: org.phone || "",
        logoUrl: org.logoUrl || "",
        industry: org.industry || "",
        createdAt: org.createdAt,
        deletedAt: org.deletedAt || null,
        purgeAt: purgeDate(org.deletedAt),
        owner: owner ? { id: String(owner._id), email: owner.email, name: ownerName(profile), phone: profile?.phone || "" } : null,
        memberCount: memberCounts.find((m) => String(m._id) === String(org._id))?.count || 0,
        accountCount: accountCounts.find((a) => String(a._id) === String(org._id))?.count || 0,
        subscription: sub
          ? {
              id: String(sub._id),
              status: subscriptions.resolveEffectiveStatus(sub as any),
              planCode: sub.planCode,
              planName: plan?.name || sub.planCode,
              billingInterval: sub.billingInterval || null,
              trialEndAt: sub.trialEndAt || null,
              currentPeriodEnd: sub.currentPeriodEnd,
              customPrice: sub.customPrice ?? null,
              managedBy: sub.managedBy || null,
              complimentary: sub.complimentary ? { kind: sub.complimentary.kind, until: sub.complimentary.until || null } : null,
            }
          : null,
      };
    });

    return { docs, pagination: pagination(query.page, query.limit, total, docs.length) };
  },

  /** Status counts for the filter chips above the list. */
  async summary() {
    const deletedIds = await Organization.distinct("_id", { deletedAt: { $ne: null } });
    const [total, byStatus, complimentary] = await Promise.all([
      Organization.countDocuments({ deletedAt: null }),
      OrganizationSubscription.aggregate([{ $match: { organizationId: { $nin: deletedIds } } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
      OrganizationSubscription.countDocuments({ organizationId: { $nin: deletedIds }, status: "active", complimentary: { $ne: null } }),
    ]);
    const counts = Object.fromEntries(byStatus.map((row) => [row._id, row.count])) as Record<string, number>;
    const withSub = byStatus.reduce((sum, row) => sum + row.count, 0);
    // "active" = paying: free (test / complimentary) plans are counted on their own.
    return { total, ...counts, active: Math.max(0, (counts.active || 0) - complimentary), complimentary, none: Math.max(0, total - withSub), deleted: deletedIds.length };
  },

  async detail(id: string) {
    const organization = await findOrganization(id);
    const [owner, profile, sub, members, accounts, invoices, payments, events] = await Promise.all([
      UserModel.findById(organization.createdBy).select("email googleId createdAt").lean(),
      UserProfileModel.findOne({ userId: organization.createdBy }).lean(),
      OrganizationSubscription.findOne({ organizationId: organization._id }).lean(),
      OrganizationMember.find({ organizationId: organization._id }).lean(),
      AccountModel.find({ organizationId: organization._id }).select("accountName email status createdAt").sort({ createdAt: 1 }).lean(),
      Invoice.find({ organizationId: organization._id }).sort({ createdAt: -1 }).limit(10).lean(),
      SubscriptionPayment.find({ organizationId: organization._id }).sort({ createdAt: -1 }).limit(10).lean(),
      SubscriptionEvent.find({ organizationId: organization._id }).sort({ createdAt: -1 }).limit(15).lean(),
    ]);

    const memberUserIds = members.map((m: any) => m.userId);
    const [memberUsers, memberProfiles, roles] = await Promise.all([
      UserModel.find({ _id: { $in: memberUserIds } }).select("email").lean(),
      UserProfileModel.find({ userId: { $in: memberUserIds } }).select("userId firstName lastName phone").lean(),
      RoleModel.find({ _id: { $in: members.map((m: any) => m.roleId).filter(Boolean) } }).select("name").lean(),
    ]);

    const plan = sub ? await Plan.findById(sub.planId).lean() : null;
    let usage: unknown = null;
    if (sub) {
      try {
        const snapshot = await subscriptions.getSnapshot(String(organization._id));
        usage = { limits: snapshot.limits, usage: snapshot.usage, features: snapshot.features, status: snapshot.status };
      } catch (error) {
        logger.warn("Admin client detail: usage snapshot failed", { organizationId: id, error: (error as Error).message });
      }
    }

    const org = organization.toJSON() as Record<string, any>;
    return {
      organization: {
        id: String(organization._id),
        name: org.name,
        email: org.email || "",
        slug: org.slug,
        deletedAt: org.deletedAt || null,
        deleteReason: org.deleteReason || "",
        purgeAt: purgeDate(org.deletedAt),
        logoUrl: org.logoUrl || "",
        website: org.website || "",
        industry: org.industry || "",
        size: org.size || "",
        phone: org.phone || "",
        billingEmail: org.billingEmail || "",
        taxId: org.taxId || "",
        currency: org.currency || "INR",
        address: org.address || null,
        useCases: org.useCases || [],
        isActive: org.isActive !== false,
        createdAt: org.createdAt,
        updatedAt: org.updatedAt,
      },
      owner: owner
        ? {
            id: String(owner._id),
            email: owner.email,
            firstName: profile?.firstName || "",
            lastName: profile?.lastName || "",
            phone: profile?.phone || "",
            jobTitle: (profile as any)?.jobTitle || "",
            signInMethod: owner.googleId ? "google" : "password",
            createdAt: (owner as any).createdAt,
          }
        : null,
      subscription: serializeSubscription(sub, plan),
      plan: plan ? { id: String(plan._id), name: plan.name, code: plan.code, currency: plan.currency, price: plan.price, limits: plan.limits || {}, featureMap: plan.featureMap || {} } : null,
      usage,
      members: members.map((m: any) => {
        const user = memberUsers.find((u) => String(u._id) === String(m.userId));
        const p = memberProfiles.find((x: any) => String(x.userId) === String(m.userId)) as any;
        return {
          id: String(m._id),
          userId: String(m.userId),
          email: user?.email || "",
          name: ownerName(p),
          phone: p?.phone || "",
          role: roles.find((r: any) => String(r._id) === String(m.roleId))?.name || "",
          accountId: m.accountId ? String(m.accountId) : null,
          accountName: accounts.find((a: any) => String(a._id) === String(m.accountId))?.accountName || "",
          isOwner: String(m.userId) === String(organization.createdBy),
          isActive: m.isActive !== false,
          inviteStatus: m.inviteStatus || null,
          createdAt: m.createdAt,
        };
      }),
      accounts: accounts.map((a: any) => ({ id: String(a._id), name: a.accountName, email: a.email || "", status: a.status, createdAt: a.createdAt })),
      invoices: invoices.map((inv) => ({
        id: String(inv._id),
        number: inv.number || null,
        status: inv.status,
        total: toRupees(inv.totalPaise),
        dueDate: inv.dueDate,
        issueDate: inv.issueDate,
        createdAt: inv.createdAt,
      })),
      payments: payments.map((p) => ({
        id: String(p._id),
        amount: p.amount,
        currency: p.currency,
        status: p.status,
        planName: p.planName,
        method: p.method,
        source: p.source,
        paidAt: p.paidAt,
        createdAt: p.createdAt,
      })),
      events: events.map((e) => ({ id: String(e._id), eventType: e.eventType, metadata: e.metadata, createdAt: e.createdAt })),
    };
  },

  async updateOrganization(actor: AdminActor, id: string, input: z.output<typeof updateOrganizationSchema>) {
    const organization = await findOrganization(id);
    const pick = (o: any) => ({
      name: o.name,
      email: o.email,
      phone: o.phone,
      website: o.website,
      industry: o.industry,
      size: o.size,
      billingEmail: o.billingEmail,
      taxId: o.taxId,
      currency: o.currency,
      address: o.address ? { ...o.address } : null,
    });
    const before = pick(organization.toObject());

    if (input.email && input.email !== organization.email && (await Organization.exists({ email: input.email, _id: { $ne: organization._id } }))) {
      throw HttpError.conflict("Another client already uses this email.", [{ field: "email", message: "Already used by another client." }], "CLIENT_EMAIL_TAKEN");
    }

    const { address, ...rest } = input;
    for (const [key, value] of Object.entries(rest)) {
      if (value !== undefined) organization.set(key, value);
    }
    if (address) organization.set("address", { ...(organization.toObject().address || {}), ...address });
    await organization.save();

    const changes = diff(before, pick(organization.toObject()));
    await audit(actor, {
      action: "client.profile.update",
      targetType: "client",
      targetId: id,
      targetLabel: String(organization.name),
      organizationId: id,
      summary: `Updated company details of ${organization.name}`,
      ...changes,
    });
    return this.detail(id);
  },

  async updateOwner(actor: AdminActor, id: string, input: z.output<typeof updateOwnerSchema>) {
    const organization = await findOrganization(id);
    const profile = (await UserProfileModel.findOne({ userId: organization.createdBy })) || new UserProfileModel({ userId: organization.createdBy });
    const pick = (p: any) => ({ firstName: p.firstName || "", lastName: p.lastName || "", phone: p.phone || "", jobTitle: p.jobTitle || "" });
    const before = pick(profile);
    for (const [key, value] of Object.entries(input)) {
      if (value !== undefined) profile.set(key, value);
    }
    await profile.save();
    await audit(actor, {
      action: "client.owner.update",
      targetType: "client",
      targetId: id,
      targetLabel: String(organization.name),
      organizationId: id,
      summary: `Updated the owner's profile for ${organization.name}`,
      ...diff(before, pick(profile)),
    });
    return this.detail(id);
  },

  /** Emails the owner the normal "reset your password" message (same as the CRM's Forgot password). */
  async sendOwnerPasswordReset(actor: AdminActor, id: string) {
    const organization = await findOrganization(id);
    const owner = (await UserModel.findById(organization.createdBy).select("email").lean()) as { email?: string } | null;
    if (!owner?.email) throw HttpError.notFound("This client has no owner account.", undefined, "CLIENT_NO_OWNER");
    await userService.forgotPassword(String(owner.email));
    await audit(actor, {
      action: "client.owner.password_reset",
      targetType: "client",
      targetId: id,
      targetLabel: String(organization.name),
      organizationId: id,
      summary: `Sent a password reset email to ${owner.email}`,
    });
    return { sent: true, email: owner.email };
  },
};
