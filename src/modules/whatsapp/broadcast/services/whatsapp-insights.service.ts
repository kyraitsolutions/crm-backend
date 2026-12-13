import { Types } from "mongoose";

import { WHATSAPP_MARKETING_RATE, WHATSAPP_RATE_CURRENCY } from "../constants/broadcast.constant.js";
import { WhatsAppCampaignModel } from "../models/whatsapp-campaign.model.js";
import { WhatsAppCampaignRecipientModel } from "../models/whatsapp-campaign-recipient.model.js";
import { FAILURE_GROUPS, failureGroup, type TFailureGroup } from "../utils/failure-reason.util.js";

/**
 * WhatsApp marketing overview for a period (7 / 30 / 90 days): totals with the change against the
 * previous period, funnel, per-day activity, when people read and reply, how fast, why messages
 * failed, best campaigns and templates, and what is sending or scheduled now. Messages count in the
 * period they were queued (recipient createdAt).
 */

export const INSIGHT_RANGES = { "7d": 7, "30d": 30, "90d": 90 } as const;
export type TInsightRange = keyof typeof INSIGHT_RANGES;

const has = (field: string) => ({ $cond: [{ $gt: [`$${field}`, null] }, 1, 0] });
const pct = (num: number, den: number) => (den > 0 ? Number(((num / den) * 100).toFixed(1)) : 0);

type TTotals = { sent: number; delivered: number; read: number; replied: number; failed: number; optedOut: number; queued: number };
const EMPTY: TTotals = { sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, optedOut: 0, queued: 0 };

const TOTALS_GROUP = {
  _id: null,
  queued: { $sum: 1 },
  sent: { $sum: has("sentAt") },
  delivered: { $sum: has("deliveredAt") },
  read: { $sum: has("readAt") },
  replied: { $sum: has("repliedAt") },
  failed: { $sum: has("failedAt") },
  optedOut: { $sum: has("optedOutAt") },
};

/** Rates the same way as the campaign report: delivered of sent, read of delivered, replied of delivered. */
export function insightRates(t: TTotals) {
  const base = t.delivered || t.sent;
  return {
    deliveredRate: pct(t.delivered, t.sent),
    readRate: pct(t.read, base),
    replyRate: pct(t.replied, base),
    failRate: pct(t.failed, t.sent + t.failed),
    optOutRate: pct(t.optedOut, base),
  };
}

export function validTimeZone(tz: unknown) {
  const value = String(tz || "").trim();
  if (!value || value.length > 64) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return "UTC";
  }
}

export function parseInsightRange(value: unknown): TInsightRange {
  return (Object.keys(INSIGHT_RANGES) as TInsightRange[]).includes(value as TInsightRange) ? (value as TInsightRange) : "30d";
}

/** Day keys (YYYY-MM-DD in the time zone) from `from` to `to`. */
function dayKeys(from: Date, to: Date, tz: string) {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const keys: string[] = [];
  for (let t = from.getTime(); t <= to.getTime() + 1; t += 86_400_000) {
    const key = fmt.format(new Date(t));
    if (keys[keys.length - 1] !== key) keys.push(key);
  }
  const last = fmt.format(to);
  if (keys[keys.length - 1] !== last) keys.push(last);
  return keys;
}

export async function whatsappInsights(organizationId: string, accountId: string, options: { range?: unknown; tz?: unknown; now?: Date } = {}) {
  const range = parseInsightRange(options.range);
  const tz = validTimeZone(options.tz);
  const days = INSIGHT_RANGES[range];
  const to = options.now ?? new Date();
  const from = new Date(to.getTime() - days * 86_400_000);
  const prevFrom = new Date(from.getTime() - days * 86_400_000);
  const account = new Types.ObjectId(accountId);
  const org = new Types.ObjectId(organizationId);
  const scope = { organizationId: org, accountId: account };

  const [facets] = await WhatsAppCampaignRecipientModel.aggregate([
    { $match: { ...scope, createdAt: { $gte: from, $lte: to } } },
    {
      $facet: {
        totals: [{ $group: TOTALS_GROUP }],
        daily: [
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: tz } },
              sent: { $sum: has("sentAt") },
              delivered: { $sum: has("deliveredAt") },
              read: { $sum: has("readAt") },
              replied: { $sum: has("repliedAt") },
              failed: { $sum: has("failedAt") },
            },
          },
        ],
        readsByHour: [{ $match: { readAt: { $ne: null } } }, { $group: { _id: { $hour: { date: "$readAt", timezone: tz } }, count: { $sum: 1 } } }],
        repliesByHour: [{ $match: { repliedAt: { $ne: null } } }, { $group: { _id: { $hour: { date: "$repliedAt", timezone: tz } }, count: { $sum: 1 } } }],
        readsByWeekday: [{ $match: { readAt: { $ne: null } } }, { $group: { _id: { $isoDayOfWeek: { date: "$readAt", timezone: tz } }, count: { $sum: 1 } } }],
        timing: [
          { $match: { sentAt: { $ne: null } } },
          {
            $project: {
              toRead: { $cond: [{ $and: [{ $gt: ["$readAt", null] }, { $gte: ["$readAt", "$sentAt"] }] }, { $subtract: ["$readAt", "$sentAt"] }, null] },
              toReply: { $cond: [{ $and: [{ $gt: ["$repliedAt", null] }, { $gte: ["$repliedAt", "$sentAt"] }] }, { $subtract: ["$repliedAt", "$sentAt"] }, null] },
            },
          },
          {
            $group: {
              _id: null,
              avgRead: { $avg: "$toRead" },
              avgReply: { $avg: "$toReply" },
              readInHour: { $sum: { $cond: [{ $and: [{ $ne: ["$toRead", null] }, { $lte: ["$toRead", 3_600_000] }] }, 1, 0] } },
              reads: { $sum: { $cond: [{ $ne: ["$toRead", null] }, 1, 0] } },
            },
          },
        ],
        failures: [
          { $match: { failedAt: { $ne: null } } },
          { $group: { _id: { code: "$errorCode", error: "$error" }, count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: 300 },
        ],
        byCampaign: [{ $group: { ...TOTALS_GROUP, _id: "$campaignId" } }, { $sort: { queued: -1 } }, { $limit: 50 }],
      },
    },
  ]);

  const [prevRow] = await WhatsAppCampaignRecipientModel.aggregate([
    { $match: { ...scope, createdAt: { $gte: prevFrom, $lt: from } } },
    { $group: TOTALS_GROUP },
  ]);

  const totals: TTotals = { ...EMPTY, ...(facets?.totals?.[0] ?? {}) };
  delete (totals as Record<string, unknown>)._id;
  const previous: TTotals = { ...EMPTY, ...(prevRow ?? {}) };
  delete (previous as Record<string, unknown>)._id;
  const rates = insightRates(totals);
  const prevRates = insightRates(previous);
  const hadPrevious = previous.queued > 0;
  const change = (now: number, before: number) => (hadPrevious ? Number((now - before).toFixed(1)) : null);
  const growth = (now: number, before: number) => (before > 0 ? Number((((now - before) / before) * 100).toFixed(1)) : null);

  // Per day, every day of the period (zeros included).
  const byDay = new Map<string, Record<string, number>>((facets?.daily ?? []).map((row: { _id: string }) => [row._id, row]));
  const daily = dayKeys(from, to, tz).map((day) => {
    const row = byDay.get(day) ?? {};
    return { day, sent: row.sent ?? 0, delivered: row.delivered ?? 0, read: row.read ?? 0, replied: row.replied ?? 0, failed: row.failed ?? 0 };
  });

  const hours = (rows: { _id: number; count: number }[] = []) => {
    const map = new Map(rows.map((r) => [r._id, r.count]));
    return Array.from({ length: 24 }, (_, hour) => map.get(hour) ?? 0);
  };
  const readsByHour = hours(facets?.readsByHour);
  const repliesByHour = hours(facets?.repliesByHour);
  const weekdayMap = new Map((facets?.readsByWeekday ?? []).map((r: { _id: number; count: number }) => [r._id, r.count]));
  const readsByWeekday = [1, 2, 3, 4, 5, 6, 7].map((d) => (weekdayMap.get(d) as number) ?? 0);
  const bestHour = readsByHour.some(Boolean) ? readsByHour.indexOf(Math.max(...readsByHour)) : null;
  const bestWeekday = readsByWeekday.some(Boolean) ? readsByWeekday.indexOf(Math.max(...readsByWeekday)) + 1 : null;

  const t = facets?.timing?.[0];
  const minutes = (ms?: number | null) => (ms == null ? null : Math.round(ms / 60_000));
  const timing = {
    avgReadMinutes: minutes(t?.avgRead),
    avgReplyMinutes: minutes(t?.avgReply),
    readWithinHourRate: t?.reads ? pct(t.readInHour, t.reads) : null,
  };

  const groups = new Map<TFailureGroup, number>();
  for (const row of facets?.failures ?? []) {
    const group = failureGroup(row._id?.code, row._id?.error);
    groups.set(group, (groups.get(group) ?? 0) + row.count);
  }
  const failureReasons = [...groups.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([group, count]) => ({ group, label: FAILURE_GROUPS[group].label, hint: FAILURE_GROUPS[group].hint, retryable: FAILURE_GROUPS[group].retryable, count }));

  // Campaigns with messages in the period, and templates they used.
  const campaignRows: (TTotals & { _id: Types.ObjectId })[] = facets?.byCampaign ?? [];
  const campaignDocs = await WhatsAppCampaignModel.find({ ...scope, _id: { $in: campaignRows.map((r) => r._id) } })
    .select("name status templateName templateLanguage startedAt completedAt scheduledAt createdAt")
    .lean();
  const docById = new Map(campaignDocs.map((d) => [String(d._id), d]));
  const campaigns = campaignRows
    .map((row) => {
      const doc = docById.get(String(row._id));
      if (!doc) return null;
      return {
        id: String(row._id),
        name: doc.name,
        status: doc.status,
        templateName: doc.templateName,
        sentAt: doc.startedAt ?? doc.createdAt,
        sent: row.sent,
        delivered: row.delivered,
        read: row.read,
        replied: row.replied,
        failed: row.failed,
        ...insightRates(row),
      };
    })
    .filter(Boolean) as ({ id: string; templateName?: string; sent: number; delivered: number; read: number; replied: number; failed: number } & ReturnType<typeof insightRates> & Record<string, unknown>)[];
  const topCampaigns = [...campaigns].sort((a, b) => b.sent - a.sent || b.readRate - a.readRate).slice(0, 10);

  const templateMap = new Map<string, TTotals & { campaigns: number }>();
  for (const c of campaigns) {
    const key = c.templateName || "—";
    const cur = templateMap.get(key) ?? { ...EMPTY, campaigns: 0 };
    cur.campaigns += 1;
    cur.sent += c.sent;
    cur.delivered += c.delivered;
    cur.read += c.read;
    cur.replied += c.replied;
    cur.failed += c.failed;
    templateMap.set(key, cur);
  }
  const templates = [...templateMap.entries()]
    .map(([name, v]) => ({ name, campaigns: v.campaigns, sent: v.sent, ...insightRates(v) }))
    .sort((a, b) => b.sent - a.sent)
    .slice(0, 8);

  // Sending / scheduled / paused right now (any date).
  const live = await WhatsAppCampaignModel.find({ ...scope, status: { $in: ["QUEUED", "SENDING", "SCHEDULED", "PAUSED"] } })
    .sort({ scheduledAt: 1, createdAt: -1 })
    .limit(6)
    .select("name status templateName scheduledAt totalRecipients sentCount failedCount createdAt")
    .lean();
  const active = live.map((c) => ({
    id: String(c._id),
    name: c.name,
    status: c.status,
    templateName: c.templateName,
    scheduledAt: c.scheduledAt ?? null,
    total: c.totalRecipients ?? 0,
    done: (c.sentCount ?? 0) + (c.failedCount ?? 0),
  }));

  const campaignsInPeriod = await WhatsAppCampaignModel.countDocuments({ ...scope, $or: [{ startedAt: { $gte: from, $lte: to } }, { completedAt: { $gte: from, $lte: to } }] });
  const rate = Number.isFinite(WHATSAPP_MARKETING_RATE) && WHATSAPP_MARKETING_RATE >= 0 ? WHATSAPP_MARKETING_RATE : 0;

  return {
    range: { key: range, days, from: from.toISOString(), to: to.toISOString(), timeZone: tz },
    totals: { ...totals, campaigns: campaignsInPeriod },
    rates,
    kpis: {
      sent: { value: totals.sent, change: growth(totals.sent, previous.sent) },
      deliveredRate: { value: rates.deliveredRate, change: change(rates.deliveredRate, prevRates.deliveredRate) },
      readRate: { value: rates.readRate, change: change(rates.readRate, prevRates.readRate) },
      replyRate: { value: rates.replyRate, change: change(rates.replyRate, prevRates.replyRate) },
      failRate: { value: rates.failRate, change: change(rates.failRate, prevRates.failRate) },
      optOutRate: { value: rates.optOutRate, change: change(rates.optOutRate, prevRates.optOutRate) },
    },
    funnel: { sent: totals.sent + totals.failed, delivered: totals.delivered, read: totals.read, replied: totals.replied },
    daily,
    engagement: { readsByHour, repliesByHour, readsByWeekday, bestHour, bestWeekday },
    timing,
    failureReasons,
    topCampaigns,
    templates,
    active,
    cost: { rate, currency: WHATSAPP_RATE_CURRENCY, delivered: totals.delivered, total: Number((rate * totals.delivered).toFixed(2)) },
    generatedAt: new Date().toISOString(),
  };
}

/** Campaign results per template (all time): for the Templates page. */
export async function templatePerformance(organizationId: string, accountId: string) {
  const rows = await WhatsAppCampaignModel.aggregate([
    { $match: { organizationId: new Types.ObjectId(organizationId), accountId: new Types.ObjectId(accountId), status: { $nin: ["DRAFT"] } } },
    {
      $group: {
        _id: "$templateId",
        name: { $last: "$templateName" },
        campaigns: { $sum: 1 },
        sent: { $sum: { $ifNull: ["$sentCount", 0] } },
        delivered: { $sum: { $ifNull: ["$deliveredCount", 0] } },
        read: { $sum: { $ifNull: ["$readCount", 0] } },
        replied: { $sum: { $ifNull: ["$repliedCount", 0] } },
        failed: { $sum: { $ifNull: ["$failedCount", 0] } },
        optedOut: { $sum: { $ifNull: ["$optedOutCount", 0] } },
        lastUsedAt: { $max: { $ifNull: ["$startedAt", "$createdAt"] } },
      },
    },
    { $limit: 500 },
  ]);
  return rows.map((r) => ({
    templateId: r._id ? String(r._id) : null,
    name: r.name,
    campaigns: r.campaigns,
    sent: r.sent,
    delivered: r.delivered,
    read: r.read,
    replied: r.replied,
    failed: r.failed,
    lastUsedAt: r.lastUsedAt,
    ...insightRates({ ...r, queued: r.sent + r.failed }),
  }));
}
