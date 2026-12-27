// Pure helpers for Meta Ads (Channels › Facebook › Ads). No database imports: safe to unit-check
// (npm run test:meta-ads).

/**
 * Meta sends account money (amount_spent, spend_cap, balance) and budgets (daily_budget,
 * lifetime_budget, budget_remaining) in the currency's smallest unit: ₹12.34 is "1234".
 * These currencies have no minor unit, so Meta's offset is 1 instead of 100.
 * Insights `spend` is different: a plain decimal string ("12.34").
 */
const OFFSET_ONE = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);

export const currencyOffset = (currency?: string | null) => (OFFSET_ONE.has(String(currency ?? "").toUpperCase()) ? 1 : 100);

/** Meta minor units ("1234") → major units (12.34). Empty / invalid → null. */
export function fromMinor(value: unknown, currency?: string | null): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n / currencyOffset(currency);
}

/** Major units (12.34) → Meta minor units ("1234"), rounded to a whole unit. */
export function toMinor(value: number, currency?: string | null): string {
  return String(Math.round(value * currencyOffset(currency)));
}

export const toNumber = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

// ── Ad account status ─────────────────────────────────────────────────────────────────────

export type TAdAccountHealth = "active" | "attention" | "disabled" | "closed";

const ACCOUNT_STATUS: Record<number, { label: string; health: TAdAccountHealth }> = {
  1: { label: "Active", health: "active" },
  2: { label: "Disabled", health: "disabled" },
  3: { label: "Payment overdue", health: "attention" },
  7: { label: "Under risk review", health: "attention" },
  8: { label: "Payment pending", health: "attention" },
  9: { label: "In grace period", health: "attention" },
  100: { label: "Closing", health: "closed" },
  101: { label: "Closed", health: "closed" },
  201: { label: "Active", health: "active" },
  202: { label: "Closed", health: "closed" },
};

export function accountStatus(code: unknown) {
  return ACCOUNT_STATUS[Number(code)] ?? { label: "Unknown", health: "attention" as TAdAccountHealth };
}

const DISABLE_REASONS: Record<number, string> = {
  1: "Ads integrity policy",
  2: "Intellectual property review",
  3: "Payment risk",
  4: "Account shut down",
  5: "Ads review",
  6: "Business integrity review",
  7: "Permanently closed",
  8: "Unused reseller account",
  9: "Unused account",
  10: "Umbrella account",
  11: "Business manager integrity policy",
  12: "Misrepresented ad account",
  13: "Account under appeal",
};

export const disableReason = (code: unknown) => (Number(code) ? DISABLE_REASONS[Number(code)] ?? "Restricted by Meta" : null);

// ── Spending limit and budgets ────────────────────────────────────────────────────────────

/**
 * Money left under the account's spending limit. Meta: spend_cap "0" means no limit.
 * Returns null when there is no limit (nothing to run out of).
 */
export function spendCapLeft(input: { spendCap: number | null; amountSpent: number | null }) {
  const cap = input.spendCap ?? 0;
  if (cap <= 0) return null;
  const left = Math.max(cap - (input.amountSpent ?? 0), 0);
  return { cap, left, percentLeft: roundPercent((left / cap) * 100) };
}

/** Budget of a campaign or ad set: daily wins when both are set (Meta allows only one). */
export function budgetLeft(input: { dailyBudget: number | null; lifetimeBudget: number | null; budgetRemaining: number | null }) {
  const kind: "daily" | "lifetime" | null = input.dailyBudget ? "daily" : input.lifetimeBudget ? "lifetime" : null;
  if (!kind) return null;
  const total = (kind === "daily" ? input.dailyBudget : input.lifetimeBudget) ?? 0;
  if (total <= 0) return null;
  const left = Math.min(Math.max(input.budgetRemaining ?? total, 0), total);
  return { kind, total, left, percentLeft: roundPercent((left / total) * 100) };
}

export const roundPercent = (value: number) => Math.round(value * 10) / 10;

/** Low when what is left is at or under the threshold (percent of the limit or budget). */
export const isLow = (percentLeft: number, thresholdPercent: number) => percentLeft <= thresholdPercent;

export const clampThreshold = (value: unknown, fallback: number) => {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, 5), 90);
};

// ── Insights ──────────────────────────────────────────────────────────────────────────────

export type TGraphAction = { action_type?: string; value?: string };

/** Meta reports the same lead under several action types; the first one present wins. */
const RESULT_ACTIONS = {
  leads: ["lead", "onsite_conversion.lead_grouped", "leadgen_grouped", "offsite_conversion.fb_pixel_lead"],
  linkClicks: ["link_click"],
  messages: ["onsite_conversion.messaging_conversation_started_7d"],
  engagement: ["post_engagement", "page_engagement"],
} as const;

export function actionValue(actions: TGraphAction[] | undefined, types: readonly string[]) {
  for (const type of types) {
    const hit = actions?.find((action) => action.action_type === type);
    if (hit) return toNumber(hit.value);
  }
  return 0;
}

export type TInsightRow = {
  date_start?: string;
  spend?: string;
  impressions?: string;
  reach?: string;
  clicks?: string;
  actions?: TGraphAction[];
};

export type TAdsTotals = {
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  leads: number;
  linkClicks: number;
  messages: number;
  engagement: number;
  ctr: number | null;
  cpc: number | null;
  cpm: number | null;
  costPerLead: number | null;
};

/** Sums rows (reach is not additive across days, so it is the largest day when summing days). */
export function sumInsights(rows: TInsightRow[], opts: { reachFromRows?: boolean } = {}): TAdsTotals {
  const base = rows.reduce(
    (sum, row) => ({
      spend: sum.spend + toNumber(row.spend),
      impressions: sum.impressions + toNumber(row.impressions),
      reach: opts.reachFromRows ? Math.max(sum.reach, toNumber(row.reach)) : sum.reach + toNumber(row.reach),
      clicks: sum.clicks + toNumber(row.clicks),
      leads: sum.leads + actionValue(row.actions, RESULT_ACTIONS.leads),
      linkClicks: sum.linkClicks + actionValue(row.actions, RESULT_ACTIONS.linkClicks),
      messages: sum.messages + actionValue(row.actions, RESULT_ACTIONS.messages),
      engagement: sum.engagement + actionValue(row.actions, RESULT_ACTIONS.engagement),
    }),
    { spend: 0, impressions: 0, reach: 0, clicks: 0, leads: 0, linkClicks: 0, messages: 0, engagement: 0 },
  );
  const ratio = (a: number, b: number, scale = 1) => (b > 0 ? Math.round((a / b) * scale * 100) / 100 : null);
  return {
    ...base,
    spend: Math.round(base.spend * 100) / 100,
    ctr: ratio(base.clicks, base.impressions, 100),
    cpc: ratio(base.spend, base.clicks),
    cpm: ratio(base.spend, base.impressions, 1000),
    costPerLead: ratio(base.spend, base.leads),
  };
}

/** Every day of the range with spend and results, empty days included. */
export function fillSpendDays(rows: TInsightRow[], since: string, until: string) {
  const byDay = new Map(rows.filter((row) => row.date_start).map((row) => [String(row.date_start), row]));
  const out: { date: string; spend: number; leads: number; clicks: number }[] = [];
  for (let day = new Date(`${since}T00:00:00Z`); isoDay(day) <= until; day = new Date(day.getTime() + 86_400_000)) {
    const row = byDay.get(isoDay(day));
    out.push({
      date: isoDay(day),
      spend: Math.round(toNumber(row?.spend) * 100) / 100,
      leads: actionValue(row?.actions, RESULT_ACTIONS.leads),
      clicks: toNumber(row?.clicks),
    });
  }
  return out;
}

export const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** The day in a time zone (YYYY-MM-DD); falls back to UTC for an unknown zone. */
export function dayIn(date: Date, timeZone?: string | null) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  } catch {
    return isoDay(date);
  }
}

/**
 * The last `days` days up to today in the ad account's time zone, and the same length before it,
 * as Meta time_range strings.
 */
export function periodRanges(days: number, now: Date, timeZone?: string | null) {
  const until = dayIn(now, timeZone);
  const shift = (day: string, by: number) => isoDay(new Date(new Date(`${day}T00:00:00Z`).getTime() + by * 86_400_000));
  const since = shift(until, -(days - 1));
  return {
    current: { since, until },
    previous: { since: shift(since, -days), until: shift(since, -1) },
  };
}

// ── Campaigns ─────────────────────────────────────────────────────────────────────────────

/** Meta objectives (ODAX) in the words the dashboard uses. */
export const OBJECTIVE_LABELS: Record<string, string> = {
  OUTCOME_LEADS: "Leads",
  OUTCOME_TRAFFIC: "Website traffic",
  OUTCOME_ENGAGEMENT: "Engagement",
  OUTCOME_AWARENESS: "Awareness",
  OUTCOME_SALES: "Sales",
  OUTCOME_APP_PROMOTION: "App promotion",
  LEAD_GENERATION: "Leads",
  LINK_CLICKS: "Website traffic",
  MESSAGES: "Messages",
  POST_ENGAGEMENT: "Engagement",
};

export const objectiveLabel = (objective?: string | null) => (objective ? OBJECTIVE_LABELS[objective] ?? objective.replace(/^OUTCOME_/, "").toLowerCase() : "—");

/** effective_status in plain words; "issue" covers anything that keeps delivery from running. */
export function deliveryStatus(effective?: string | null): { label: string; tone: "live" | "paused" | "review" | "issue" | "ended" } {
  switch (String(effective ?? "").toUpperCase()) {
    case "ACTIVE":
      return { label: "Active", tone: "live" };
    case "PAUSED":
    case "CAMPAIGN_PAUSED":
    case "ADSET_PAUSED":
      return { label: "Paused", tone: "paused" };
    case "PENDING_REVIEW":
    case "IN_PROCESS":
    case "PREAPPROVED":
      return { label: "In review", tone: "review" };
    case "DISAPPROVED":
      return { label: "Rejected", tone: "issue" };
    case "WITH_ISSUES":
    case "PENDING_BILLING_INFO":
      return { label: "Needs attention", tone: "issue" };
    case "ARCHIVED":
    case "DELETED":
      return { label: "Ended", tone: "ended" };
    default:
      return { label: effective ? String(effective).toLowerCase().replace(/_/g, " ") : "—", tone: "paused" };
  }
}

// ── Ad sets and ads ───────────────────────────────────────────────────────────────────────

const GENDERS: Record<number, string> = { 1: "Men", 2: "Women" };
const PLATFORM_LABELS: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", messenger: "Messenger", audience_network: "Audience Network", whatsapp: "WhatsApp", threads: "Threads" };

/** Meta targeting in a few plain lines: who, where, interests, placements. */
export function targetingSummary(targeting: any) {
  if (!targeting || typeof targeting !== "object") return { age: null, gender: "Everyone", locations: [], interests: [], placements: "Automatic placements", advantage: false };
  const ageMin = targeting.age_min ?? null;
  const ageMax = targeting.age_max ?? null;
  const genders: number[] = Array.isArray(targeting.genders) ? targeting.genders : [];
  const geo = targeting.geo_locations ?? {};
  const locations: string[] = [
    ...(geo.countries ?? []),
    ...(geo.regions ?? []).map((row: any) => row.name ?? row.key),
    ...(geo.cities ?? []).map((row: any) => (row.radius ? `${row.name ?? row.key} +${row.radius} ${row.distance_unit === "mile" ? "mi" : "km"}` : row.name ?? row.key)),
    ...(geo.zips ?? []).map((row: any) => row.name ?? row.key),
    ...(geo.custom_locations ?? []).map((row: any) => row.name ?? `Pin +${row.radius ?? ""}${row.distance_unit === "mile" ? "mi" : "km"}`),
  ].filter(Boolean);
  const interests: string[] = [
    ...(targeting.interests ?? []),
    ...(targeting.flexible_spec ?? []).flatMap((spec: any) => [...(spec.interests ?? []), ...(spec.behaviors ?? [])]),
  ]
    .map((row: any) => row?.name)
    .filter(Boolean);
  const platforms: string[] = targeting.publisher_platforms ?? [];
  return {
    age: ageMin || ageMax ? `${ageMin ?? 18}–${ageMax && ageMax < 65 ? ageMax : "65+"}` : null,
    gender: genders.length === 1 ? GENDERS[genders[0]] ?? "Everyone" : "Everyone",
    locations,
    interests: [...new Set(interests)],
    placements: platforms.length ? platforms.map((p) => PLATFORM_LABELS[p] ?? p).join(", ") : "Automatic placements",
    advantage: Boolean(targeting.targeting_automation?.advantage_audience),
  };
}

/** Why Meta rejected an ad, as short sentences ("ad_review_feedback": { global: { reason: text } }). */
export function reviewFeedback(feedback: any): string[] {
  if (!feedback || typeof feedback !== "object") return [];
  const out: string[] = [];
  for (const group of Object.values(feedback)) {
    if (group && typeof group === "object") for (const text of Object.values(group as Record<string, unknown>)) if (typeof text === "string" && text.trim()) out.push(text.trim());
  }
  return [...new Set(out)].slice(0, 5);
}

export const CAMPAIGN_FILTERS = ["all", "active", "paused", "issues", "ended"] as const;
export type TCampaignFilter = (typeof CAMPAIGN_FILTERS)[number];

/** effective_status values to ask Meta for, per list filter. */
export function statusesFor(filter: unknown): string[] {
  switch (filter) {
    case "active":
      return ["ACTIVE"];
    case "paused":
      return ["PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED"];
    case "issues":
      return ["WITH_ISSUES", "DISAPPROVED", "PENDING_BILLING_INFO"];
    case "ended":
      return ["ARCHIVED"];
    default:
      return ["ACTIVE", "PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "WITH_ISSUES", "DISAPPROVED", "PENDING_REVIEW", "IN_PROCESS", "PREAPPROVED", "PENDING_BILLING_INFO"];
  }
}

/** The headline result for an objective (leads for lead ads, chats for messages, clicks for traffic). */
export function resultFor(objective: string | null | undefined, totals: { leads: number; messages: number; linkClicks: number; engagement: number }) {
  const o = String(objective ?? "").toUpperCase();
  if (o.includes("LEAD")) return { label: "Leads", value: totals.leads };
  if (o === "MESSAGES" || (totals.messages > 0 && !totals.leads)) return { label: "Chats started", value: totals.messages };
  if (o.includes("TRAFFIC") || o === "LINK_CLICKS") return { label: "Link clicks", value: totals.linkClicks };
  if (o.includes("ENGAGEMENT")) return { label: totals.messages ? "Chats started" : "Engagements", value: totals.messages || totals.engagement };
  return { label: "Results", value: totals.leads || totals.messages || totals.linkClicks || totals.engagement };
}
