/**
 * WhatsApp credits & spend: pure maths over Meta's pricing analytics and the workspace's
 * own balance entries. No database or network here, so it can be checked in isolation
 * (scripts/test/whatsapp-credits.check.ts).
 *
 * Meta has no API for a business's remaining WhatsApp balance (it only shows in Billing Hub),
 * so "left" is worked out: the latest balance the customer copied from Billing Hub (or 0),
 * plus top-ups they recorded after it, minus what Meta reports they spent after it.
 */

export const DAY_MS = 86_400_000;
export const CREDIT_PERIODS = [7, 30, 90] as const;
export type TCreditPeriod = (typeof CREDIT_PERIODS)[number];
/** Meta keeps pricing analytics for one year. */
export const MAX_LOOKBACK_DAYS = 365;
/** Average daily spend over this many recent days drives "days left". */
export const RUNWAY_WINDOW_DAYS = 7;
/** Warn when the balance would run out within this many days. */
export const LOW_RUNWAY_DAYS = 7;

export const parseCreditPeriod = (value: unknown): TCreditPeriod => {
  const days = Number(value);
  return (CREDIT_PERIODS as readonly number[]).includes(days) ? (days as TCreditPeriod) : 30;
};

/** One row of Meta's `pricing_analytics` (dimensions PRICING_CATEGORY, PRICING_TYPE, COUNTRY). */
export type TPricingPoint = {
  start: number; // unix seconds
  end: number;
  country?: string;
  pricing_type?: string; // REGULAR | FREE_CUSTOMER_SERVICE | FREE_ENTRY_POINT
  pricing_category?: string; // MARKETING | UTILITY | AUTHENTICATION | …
  volume?: number;
  cost?: number;
};

export type TBalanceEntry = {
  id: string;
  kind: "topup" | "balance";
  amount: number;
  currency: string;
  /** When the money was added, or when the balance was read in Billing Hub. */
  at: Date;
  note?: string;
  createdByName?: string;
};

export const CATEGORY_LABELS: Record<string, string> = {
  MARKETING: "Marketing",
  MARKETING_LITE: "Marketing (max price)",
  UTILITY: "Utility",
  AUTHENTICATION: "Authentication",
  AUTHENTICATION_INTERNATIONAL: "Authentication (international)",
  SERVICE: "Service",
  REFERRAL_CONVERSION: "Click-to-WhatsApp ads",
  AI_BOT: "AI assistant",
};

export const PRICING_TYPE_LABELS: Record<string, string> = {
  REGULAR: "Charged",
  FREE_CUSTOMER_SERVICE: "Free (customer service)",
  FREE_ENTRY_POINT: "Free (from ads or page buttons)",
};

export const categoryLabel = (key?: string) =>
  CATEGORY_LABELS[String(key || "").toUpperCase()] ?? String(key || "Other").toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

const money = (n: number) => Math.round(n * 100) / 100;
const isCharged = (p: TPricingPoint) => String(p.pricing_type || "REGULAR").toUpperCase() === "REGULAR";

/** Points whose day starts inside [from, to). Meta's DAILY buckets are whole days. */
export const pointsBetween = (points: TPricingPoint[], from: Date, to: Date) => {
  const a = from.getTime() / 1000;
  const b = to.getTime() / 1000;
  return points.filter((p) => p.start >= a && p.start < b);
};

export function totals(points: TPricingPoint[]) {
  let cost = 0;
  let charged = 0;
  let free = 0;
  for (const p of points) {
    cost += Number(p.cost) || 0;
    if (isCharged(p)) charged += Number(p.volume) || 0;
    else free += Number(p.volume) || 0;
  }
  return { cost: money(cost), chargedMessages: charged, freeMessages: free, avgCostPerMessage: charged ? Math.round((cost / charged) * 10000) / 10000 : null };
}

export const percentChange = (now: number, before: number) => (before ? Math.round(((now - before) / before) * 1000) / 10 : now ? null : 0);

/** Spend and messages per category, biggest spend first. Free messages are counted separately. */
export function byCategory(points: TPricingPoint[]) {
  const map = new Map<string, { key: string; label: string; cost: number; chargedMessages: number; freeMessages: number }>();
  for (const p of points) {
    const key = String(p.pricing_category || "OTHER").toUpperCase();
    const row = map.get(key) ?? { key, label: categoryLabel(key), cost: 0, chargedMessages: 0, freeMessages: 0 };
    row.cost += Number(p.cost) || 0;
    if (isCharged(p)) row.chargedMessages += Number(p.volume) || 0;
    else row.freeMessages += Number(p.volume) || 0;
    map.set(key, row);
  }
  const total = [...map.values()].reduce((n, r) => n + r.cost, 0);
  return [...map.values()]
    .map((r) => ({ ...r, cost: money(r.cost), share: total ? Math.round((r.cost / total) * 1000) / 10 : 0, avgCost: r.chargedMessages ? Math.round((r.cost / r.chargedMessages) * 10000) / 10000 : null }))
    .sort((a, b) => b.cost - a.cost || b.chargedMessages - a.chargedMessages);
}

/** Spend per country (ISO code), biggest first; the rest folded into "Other" after `limit`. */
export function byCountry(points: TPricingPoint[], limit = 8) {
  const map = new Map<string, { country: string; cost: number; messages: number }>();
  for (const p of points) {
    const country = String(p.country || "").toUpperCase() || "—";
    const row = map.get(country) ?? { country, cost: 0, messages: 0 };
    row.cost += Number(p.cost) || 0;
    row.messages += Number(p.volume) || 0;
    map.set(country, row);
  }
  const rows = [...map.values()].sort((a, b) => b.cost - a.cost || b.messages - a.messages).map((r) => ({ ...r, cost: money(r.cost) }));
  if (rows.length <= limit) return rows;
  const rest = rows.slice(limit - 1);
  return [...rows.slice(0, limit - 1), { country: "OTHER", cost: money(rest.reduce((n, r) => n + r.cost, 0)), messages: rest.reduce((n, r) => n + r.messages, 0) }];
}

/** Every day of the period (viewer's calendar), with spend per category; empty days included. */
export function dailySpend(points: TPricingPoint[], days: number, now: Date, timezone: string) {
  const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const rows: { date: string; cost: number; messages: number; byCategory: Record<string, number> }[] = [];
  const index = new Map<string, (typeof rows)[number]>();
  for (let i = days - 1; i >= 0; i--) {
    const date = dayKey.format(new Date(now.getTime() - i * DAY_MS));
    if (index.has(date)) continue;
    const row = { date, cost: 0, messages: 0, byCategory: {} as Record<string, number> };
    rows.push(row);
    index.set(date, row);
  }
  for (const p of points) {
    // Meta's day bucket: label it by its middle so a zone offset can't shift it a day; today's
    // open bucket by now (its middle can already be "tomorrow" in zones far ahead of UTC).
    const row = index.get(dayKey.format(new Date(Math.min(((p.start + p.end) / 2) * 1000, now.getTime()))));
    if (!row) continue;
    const cost = Number(p.cost) || 0;
    const key = String(p.pricing_category || "OTHER").toUpperCase();
    row.cost += cost;
    row.messages += Number(p.volume) || 0;
    if (cost) row.byCategory[key] = (row.byCategory[key] ?? 0) + cost;
  }
  for (const row of rows) {
    row.cost = money(row.cost);
    for (const key of Object.keys(row.byCategory)) row.byCategory[key] = money(row.byCategory[key]);
  }
  return rows;
}

/**
 * Balance left, worked out from the customer's entries and Meta's spend.
 * - Anchor: the latest "balance" entry (copied from Billing Hub); without one, the first top-up
 *   with a starting balance of 0.
 * - Left = anchor amount + top-ups after the anchor − spend from the anchor's day on.
 * `spendSince(date)` returns Meta's spend from that day (null when Meta couldn't be asked).
 */
export function computeBalance(
  entries: TBalanceEntry[],
  spendSince: (from: Date) => number | null,
  recentDailySpend: number | null,
  options: { now: Date; earliestData: Date },
) {
  const sorted = [...entries].sort((a, b) => a.at.getTime() - b.at.getTime());
  if (!sorted.length) return null;

  const lastBalance = [...sorted].reverse().find((e) => e.kind === "balance");
  const anchor = lastBalance ?? sorted[0];
  const opening = lastBalance ? lastBalance.amount : 0;
  const topUps = sorted.filter((e) => e.kind === "topup" && (lastBalance ? e.at > lastBalance.at : true));
  const added = topUps.reduce((n, e) => n + e.amount, 0);

  // Meta keeps a year: an older anchor can only be counted from there (said in `partial`).
  const from = anchor.at < options.earliestData ? options.earliestData : anchor.at;
  const spent = spendSince(from);
  const left = spent === null ? null : money(opening + added - spent);
  const daysLeft = left !== null && recentDailySpend && recentDailySpend > 0 ? Math.max(0, Math.floor(left / recentDailySpend)) : null;
  const lastTopUp = [...sorted].reverse().find((e) => e.kind === "topup") ?? null;
  const status: "empty" | "low" | "ok" | "unknown" =
    left === null ? "unknown" : left <= 0 ? "empty" : daysLeft !== null && daysLeft < LOW_RUNWAY_DAYS ? "low" : "ok";

  return {
    left,
    opening: money(opening),
    added: money(added),
    spent: spent === null ? null : money(spent),
    countedFrom: from,
    anchor: lastBalance ? ("balance" as const) : ("first_topup" as const),
    partial: anchor.at < options.earliestData,
    dailyAverage: recentDailySpend === null ? null : money(recentDailySpend),
    daysLeft,
    status,
    lastTopUp: lastTopUp ? { amount: lastTopUp.amount, at: lastTopUp.at } : null,
    /** Share of (opening + top-ups) still left, for the progress bar. */
    remainingShare: left !== null && opening + added > 0 ? Math.max(0, Math.min(100, Math.round((left / (opening + added)) * 1000) / 10)) : null,
  };
}
