import { z } from "zod";

import { HttpError } from "../utils/http.error.js";

/**
 * Dashboard home (Figma "N4 Dashboard"): query rules and the pure maths behind the
 * cards, kept apart from Mongo so `npm run test:dashboard` can check them.
 */

export const DASHBOARD_RANGES = ["today", "7d", "30d", "90d", "custom"] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];

const RANGE_DAYS: Record<Exclude<DashboardRange, "custom">, number> = { today: 1, "7d": 7, "30d": 30, "90d": 90 };

/** Longest custom range (one year and a day, so "same day last year" fits). */
export const MAX_CUSTOM_DAYS = 366;

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const querySchema = z.object({
  range: z.enum(DASHBOARD_RANGES).default("30d"),
  // The browser's IANA zone, so "today" and the busiest-hours grid follow the user's clock.
  tz: z
    .string()
    .trim()
    .max(64)
    .optional()
    .transform((tz) => (tz && isTimeZone(tz) ? tz : "UTC")),
  // Calendar days in `tz`, only with range=custom.
  from: ymd.optional(),
  to: ymd.optional(),
});

export type DashboardQuery = z.infer<typeof querySchema>;

export const parseDashboardQuery = (query: unknown): DashboardQuery => {
  const parsed = querySchema.safeParse(query ?? {});
  if (!parsed.success) {
    throw HttpError.badRequest(
      "Choose a range of today, 7d, 30d or 90d.",
      { field: parsed.error.issues[0]?.path.join(".") },
      "DASHBOARD_INVALID",
    );
  }
  const q = parsed.data;
  if (q.range !== "custom") return { range: q.range, tz: q.tz };
  const days = q.from && q.to ? dayNumber(q.to) - dayNumber(q.from) + 1 : NaN;
  if (!(days >= 1)) {
    throw HttpError.badRequest("Pick a start date on or before the end date.", { field: "from" }, "DASHBOARD_INVALID");
  }
  if (days > MAX_CUSTOM_DAYS) {
    throw HttpError.badRequest(`Pick ${MAX_CUSTOM_DAYS} days or fewer.`, { field: "to" }, "DASHBOARD_INVALID");
  }
  return q;
};

/** "2026-12-09" → days since 1970 (calendar maths, no time zone). */
const dayNumber = (value: string) => {
  const [y, m, d] = value.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};

/** Midnight of a calendar day in `tz` as a UTC instant. */
export const dayStartInTz = (value: string, tz: string) => {
  const [y, m, d] = value.split("-").map(Number);
  // Noon UTC is the same calendar day in every zone from -12 to +11; then find its midnight.
  const noon = new Date(Date.UTC(y, m - 1, d, 12));
  const local = startOfDayInTz(noon, tz);
  // Zones east of +11 (e.g. Pacific/Kiritimati) see noon UTC as the next day.
  return tzOffsetMinutes(noon, tz) >= 12 * 60 ? new Date(local.getTime() - 86400000) : local;
};

/** Minutes the zone is ahead of UTC at that instant (IST → 330). */
export const tzOffsetMinutes = (date: Date, tz: string) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
};

/** Midnight of the given instant's calendar day in `tz`, as a UTC instant. */
export const startOfDayInTz = (date: Date, tz: string) => {
  const offset = tzOffsetMinutes(date, tz);
  const local = new Date(date.getTime() + offset * 60000);
  local.setUTCHours(0, 0, 0, 0);
  // Re-read the offset at midnight itself so a DST change during the day doesn't shift it.
  const guess = new Date(local.getTime() - offset * 60000);
  return new Date(local.getTime() - tzOffsetMinutes(guess, tz) * 60000);
};

export type DashboardWindow = {
  start: Date;
  end: Date;
  previousStart: Date;
  previousEnd: Date;
  todayStart: Date;
  yesterdayStart: Date;
  days: number;
};

/**
 * The period ends now and starts at midnight `days - 1` days ago (user's zone). The
 * comparison period is the same length straight before it, so "vs previous period"
 * compares like with like (a part day with the same part of the previous day).
 */
export const getDashboardWindow = (
  range: DashboardRange,
  tz: string,
  now = new Date(),
  custom?: { from?: string; to?: string },
): DashboardWindow => {
  const todayStart = startOfDayInTz(now, tz);
  const yesterdayStart = startOfDayInTz(new Date(todayStart.getTime() - 12 * 3600000), tz);

  if (range === "custom" && custom?.from && custom?.to) {
    const start = dayStartInTz(custom.from, tz);
    const dayAfter = dayStartInTz(custom.to, tz).getTime() + 36 * 3600000; // safely inside the next day
    const endOfTo = new Date(startOfDayInTz(new Date(dayAfter), tz).getTime() - 1);
    // A range reaching into the future stops at now; one entirely in the future is empty.
    const end = new Date(Math.max(start.getTime(), Math.min(endOfTo.getTime(), now.getTime())));
    const length = endOfTo.getTime() + 1 - start.getTime();
    const days = dayNumber(custom.to) - dayNumber(custom.from) + 1;
    return {
      start,
      end,
      previousStart: new Date(start.getTime() - length),
      previousEnd: start,
      todayStart,
      yesterdayStart,
      days,
    };
  }

  const days = RANGE_DAYS[range === "custom" ? "30d" : range];
  const start = startOfDayInTz(new Date(todayStart.getTime() - (days - 1) * 86400000 + 3600000), tz);
  const length = now.getTime() - start.getTime();
  return {
    start,
    end: now,
    previousStart: new Date(start.getTime() - length),
    previousEnd: start,
    todayStart,
    yesterdayStart,
    days,
  };
};

/**
 * Change against the previous period. `null` when there's nothing to compare with,
 * so the card says "No earlier data" instead of a made-up "+100%".
 */
export const percentChange = (current: number, previous: number): number | null => {
  if (!previous) return current ? null : 0;
  return Math.round(((current - previous) / previous) * 1000) / 10;
};

/** Rates compare in percentage points (34.6% → 36.7% is +2.1 pts). */
export const pointChange = (current: number | null, previous: number | null): number | null =>
  current === null || previous === null ? null : Math.round((current - previous) * 10) / 10;

export const rate = (part: number, whole: number): number | null =>
  whole ? Math.round((part / whole) * 1000) / 10 : null;

export type StageConfig = { key: string; label: string; color?: string; order?: number };

export const isWonStage = (stage: Pick<StageConfig, "key" | "label">) =>
  /won|convert/i.test(`${stage.key} ${stage.label}`);
export const isLostStage = (stage: Pick<StageConfig, "key" | "label">) =>
  /lost|disqualif|junk|spam/i.test(`${stage.key} ${stage.label}`);

/**
 * Funnel from the configured stages: each step counts leads now at that stage or any
 * later open/won stage, so the bars only narrow. Lost leads count in the first step
 * only (they entered the funnel, then left it).
 */
export const buildFunnel = (stages: StageConfig[], countsByStage: Record<string, number>) => {
  const ordered = [...stages].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const steps = ordered.filter((s) => !isLostStage(s));
  const lost = ordered.filter(isLostStage).reduce((sum, s) => sum + (countsByStage[s.key] ?? 0), 0);
  const known = new Set(ordered.map((s) => s.key));
  // Leads whose stage was deleted from the settings still entered the funnel.
  const orphan = Object.entries(countsByStage)
    .filter(([key]) => !known.has(key))
    .reduce((sum, [, n]) => sum + n, 0);

  let after = 0;
  const reached = [...steps]
    .reverse()
    .map((s) => {
      after += countsByStage[s.key] ?? 0;
      return { key: s.key, label: s.label, color: s.color, count: after };
    })
    .reverse();
  if (reached.length) reached[0].count += lost + orphan;

  const top = reached[0]?.count ?? 0;
  return reached.map((step, i) => ({
    ...step,
    // Share of the first step, and the drop from the step before.
    share: top ? Math.round((step.count / top) * 1000) / 10 : 0,
    dropFromPrevious: i === 0 ? null : percentChange(step.count, reached[i - 1].count),
  }));
};

/** Day buckets for the leads-over-time chart, filling empty days with 0. */
export const fillDays = (
  start: Date,
  days: number,
  tz: string,
  rows: { _id: string; count: number }[],
) => {
  const byDay = new Map(rows.map((r) => [r._id, r.count]));
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const out: { date: string; count: number }[] = [];
  for (let i = 0; i < days; i += 1) {
    // Noon avoids DST edges landing on the wrong calendar day.
    const key = fmt.format(new Date(start.getTime() + i * 86400000 + 12 * 3600000));
    out.push({ date: key, count: byDay.get(key) ?? 0 });
  }
  return out;
};

/** 7 × 12 grid (Mon–Sun × two-hour blocks) from Mongo's $dayOfWeek (1 = Sunday) and $hour. */
export const buildHeatmap = (rows: { _id: { day: number; hour: number }; count: number }[]) => {
  const grid = Array.from({ length: 7 }, () => Array<number>(12).fill(0));
  for (const row of rows) {
    const day = (row._id.day + 5) % 7; // Sunday (1) → 6, Monday (2) → 0
    const block = Math.floor(row._id.hour / 2);
    if (grid[day] && block >= 0 && block < 12) grid[day][block] += row.count;
  }
  return grid;
};

const SOURCE_LABELS: Record<string, string> = {
  whatsapp: "WhatsApp",
  webform: "Web form",
  chatbot: "Chatbot",
  facebook: "Facebook",
  google_ads: "Google Ads",
  website: "Website",
  instagram: "Instagram",
  import: "Import",
  manual: "Added manually",
  webhook: "Webhook",
};

export const sourceLabel = (key?: string | null) =>
  SOURCE_LABELS[String(key || "manual")] ?? String(key).replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

// ---------- lead origins ----------

/**
 * A lead's channel when it has no tracking (older leads, leads made in the app, Meta lead ads):
 * from its source. Tracked leads use meta.attribution.channel (utils/lead-tracking.util.ts).
 */
const CHANNEL_FROM_SOURCE: Record<string, string> = {
  facebook: "meta_ads", // Meta instant-form lead ads
  google_ads: "google_ads",
  instagram: "organic_social",
  whatsapp: "messaging",
  manual: "manual",
  import: "import",
};

type Grouped<T> = { _id?: T; count: number; won?: number }[];
type Facts = {
  byChannel?: Grouped<{ channel?: string; source?: string }>;
  byPlace?: Grouped<{ city?: string; region?: string; country?: string; countryCode?: string }>;
  byRegion?: Grouped<{ region?: string; country?: string; countryCode?: string }>;
  byCountry?: Grouped<{ country?: string; countryCode?: string }>;
  byDevice?: Grouped<string>;
  byPage?: Grouped<{ host?: string; path?: string }>;
  byCampaign?: Grouped<{ campaign?: string; source?: string; medium?: string }>;
  tracked?: { n: number }[];
} | null | undefined;

/**
 * Dashboard "Where leads come from": channels (every lead in the period), places, devices,
 * pages and campaigns (leads that carry tracking). Keys only: the app names them.
 */
export const buildLeadOrigins = (facts: Facts, total: number) => {
  const channels = new Map<string, { key: string; count: number; won: number }>();
  for (const row of facts?.byChannel ?? []) {
    const source = String(row._id?.source || "manual");
    const key = row._id?.channel || CHANNEL_FROM_SOURCE[source] || "untracked";
    const entry = channels.get(key) ?? { key, count: 0, won: 0 };
    entry.count += row.count;
    entry.won += row.won ?? 0;
    channels.set(key, entry);
  }
  return {
    total,
    tracked: facts?.tracked?.[0]?.n ?? 0,
    channels: [...channels.values()].sort((a, b) => b.count - a.count),
    places: (facts?.byPlace ?? []).map((r) => ({ city: r._id?.city || "", region: r._id?.region || "", country: r._id?.country || "", countryCode: r._id?.countryCode || "", count: r.count })),
    regions: (facts?.byRegion ?? []).map((r) => ({ region: r._id?.region || "", country: r._id?.country || "", countryCode: r._id?.countryCode || "", count: r.count })),
    countries: (facts?.byCountry ?? []).map((r) => ({ country: r._id?.country || "", countryCode: r._id?.countryCode || "", count: r.count })),
    devices: (facts?.byDevice ?? []).map((r) => ({ key: String(r._id || ""), count: r.count })),
    pages: (facts?.byPage ?? []).map((r) => ({ host: r._id?.host || "", path: r._id?.path || "/", count: r.count })),
    campaigns: (facts?.byCampaign ?? []).map((r) => ({ campaign: r._id?.campaign || "", source: r._id?.source || "", medium: r._id?.medium || "", count: r.count })),
  };
};
