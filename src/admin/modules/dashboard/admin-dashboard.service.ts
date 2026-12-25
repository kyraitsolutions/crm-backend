import { OrganizationSubscription } from "../../../models/organization-subscription.model.js";
import { Organization } from "../../../models/organization.model.js";
import { SubscriptionPayment } from "../../../models/subscription-payment.model.js";
import { Plan } from "../../../models/subscription.model.js";
import { INVOICE_STATUS, toRupees } from "../../../shared/billing/billing.constants.js";
import { Invoice } from "../../../shared/billing/models/invoice.model.js";
import { addDaysUtc } from "../../../utils/subscription-date.util.js";

// The admin home page: how many clients, on what, how much money comes in, and who needs
// attention (trials ending, overdue invoices). One call, all counts in parallel.

const monthKey = (date: Date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;

export const adminDashboardService = {
  async overview() {
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const sixMonthsAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));

    const [totalClients, newClients30d, byStatus, activeSubs, plans, revenueByMonth, outstanding, overdue, trialsEnding, recentClients, recentPayments, signupsByMonth] =
      await Promise.all([
        Organization.countDocuments({ deletedAt: null }),
        Organization.countDocuments({ deletedAt: null, createdAt: { $gte: addDaysUtc(now, -30) } }),
        // Free plans (test / complimentary) are counted on their own, never as paying or revenue.
        OrganizationSubscription.aggregate([{ $group: { _id: { $cond: [{ $and: [{ $eq: ["$status", "active"] }, { $gt: ["$complimentary", null] }] }, "complimentary", "$status"] }, count: { $sum: 1 } } }]),
        OrganizationSubscription.find({ status: "active", currentPeriodEnd: { $gte: now }, complimentary: null }).select("planId billingInterval customPrice").lean(),
        Plan.find({}).select("name code price").lean(),
        SubscriptionPayment.aggregate([
          { $match: { status: "captured", paidAt: { $gte: sixMonthsAgo } } },
          { $group: { _id: { y: { $year: "$paidAt" }, m: { $month: "$paidAt" } }, total: { $sum: "$amountPaise" }, count: { $sum: 1 } } },
        ]),
        Invoice.aggregate([{ $match: { status: INVOICE_STATUS.ISSUED } }, { $group: { _id: null, total: { $sum: "$totalPaise" }, count: { $sum: 1 } } }]),
        Invoice.aggregate([{ $match: { status: INVOICE_STATUS.ISSUED, dueDate: { $lt: now } } }, { $group: { _id: null, total: { $sum: "$totalPaise" }, count: { $sum: 1 } } }]),
        OrganizationSubscription.find({ status: "trialing", trialEndAt: { $gte: now, $lte: addDaysUtc(now, 7) } }).sort({ trialEndAt: 1 }).limit(8).lean(),
        Organization.find({ deletedAt: null }).sort({ createdAt: -1 }).limit(6).select("name email createdAt").lean(),
        SubscriptionPayment.find({ status: "captured" }).sort({ paidAt: -1 }).limit(6).lean(),
        Organization.aggregate([
          { $match: { createdAt: { $gte: sixMonthsAgo } } },
          { $group: { _id: { y: { $year: "$createdAt" }, m: { $month: "$createdAt" } }, count: { $sum: 1 } } },
        ]),
      ]);

    // Estimated monthly recurring revenue: active paid subscriptions at their custom or list price.
    let mrr = 0;
    const planCounts = new Map<string, number>();
    for (const sub of activeSubs) {
      const plan = plans.find((p) => String(p._id) === String(sub.planId));
      const yearly = sub.billingInterval === "yearly";
      const price = sub.customPrice ?? (yearly ? plan?.price?.annually ?? 0 : plan?.price?.monthly ?? 0);
      mrr += yearly ? price / 12 : price;
    }
    const allSubs = await OrganizationSubscription.aggregate([{ $group: { _id: "$planId", count: { $sum: 1 } } }]);
    for (const row of allSubs) planCounts.set(String(row._id), row.count);

    const months: { month: string; revenue: number; payments: number; signups: number }[] = [];
    for (let i = 5; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const key = monthKey(d);
      const rev = revenueByMonth.find((r) => `${r._id.y}-${String(r._id.m).padStart(2, "0")}` === key);
      const sign = signupsByMonth.find((r) => `${r._id.y}-${String(r._id.m).padStart(2, "0")}` === key);
      months.push({ month: key, revenue: toRupees(rev?.total || 0), payments: rev?.count || 0, signups: sign?.count || 0 });
    }

    const trialOrgs = await Organization.find({ _id: { $in: trialsEnding.map((t) => t.organizationId) } }).select("name").lean();
    const paymentOrgs = await Organization.find({ _id: { $in: recentPayments.map((p) => p.organizationId) } }).select("name").lean();
    const counts = Object.fromEntries(byStatus.map((row) => [row._id, row.count])) as Record<string, number>;

    return {
      clients: {
        total: totalClients,
        new30d: newClients30d,
        trialing: counts.trialing || 0,
        active: counts.active || 0,
        pastDue: counts.past_due || 0,
        canceled: counts.canceled || 0,
        expired: counts.expired || 0,
        paused: counts.paused || 0,
        complimentary: counts.complimentary || 0,
      },
      revenue: {
        mrr: Math.round(mrr),
        thisMonth: months[months.length - 1]?.revenue || 0,
        outstanding: toRupees(outstanding[0]?.total || 0),
        outstandingCount: outstanding[0]?.count || 0,
        overdue: toRupees(overdue[0]?.total || 0),
        overdueCount: overdue[0]?.count || 0,
        since: monthStart,
      },
      months,
      plans: plans
        .map((p) => ({ id: String(p._id), name: p.name, code: p.code, clients: planCounts.get(String(p._id)) || 0 }))
        .filter((p) => p.clients > 0)
        .sort((a, b) => b.clients - a.clients),
      trialsEnding: trialsEnding.map((t) => ({
        organizationId: String(t.organizationId),
        name: (trialOrgs.find((o) => String(o._id) === String(t.organizationId)) as any)?.name || "",
        trialEndAt: t.trialEndAt,
      })),
      recentClients: recentClients.map((o: any) => ({ id: String(o._id), name: o.name, email: o.email || "", createdAt: o.createdAt })),
      recentPayments: recentPayments.map((p) => ({
        id: String(p._id),
        organizationId: String(p.organizationId),
        name: (paymentOrgs.find((o) => String(o._id) === String(p.organizationId)) as any)?.name || "",
        amount: p.amount,
        planName: p.planName || "",
        paidAt: p.paidAt,
      })),
    };
  },
};
