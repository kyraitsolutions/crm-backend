import type { TFacebookInsightPoint, TFacebookInsightSeries } from "../types/index.js";

/**
 * Page-level Insights the Insights tab shows. Meta retired page_impressions, page_impressions_unique
 * and page_fans (Nov 2025 / Jun 2026); views replaced impressions. One request per metric, so a
 * future retirement blanks only that tile.
 */
export const PAGE_INSIGHT_METRICS = [
  {
    name: "page_media_view",
    title: "Content views",
    description: "Times your Page's posts, stories and reels were seen",
    kind: "sum",
  },
  {
    name: "page_total_media_view_unique",
    title: "Viewers per day",
    description: "People who saw your content, on an average day",
    kind: "average",
  },
  {
    name: "page_post_engagements",
    title: "Post engagement",
    description: "Reactions, comments, shares and clicks on your posts",
    kind: "sum",
  },
  {
    name: "page_views_total",
    title: "Page visits",
    description: "Times people opened your Page",
    kind: "sum",
  },
  {
    name: "page_follows",
    title: "Followers",
    description: "People following your Page at the end of the range",
    kind: "latest",
  },
] as const satisfies ReadonlyArray<{ name: string; title: string; description: string; kind: TFacebookInsightSeries["kind"] }>;

export const INSIGHT_DAYS = [7, 30, 90] as const;
const DAY_S = 86_400;

/** 7, 30 or 90 days (Meta allows at most 90 per request); anything else is 30. */
export const parseInsightDays = (value: unknown) => {
  const days = Number(value);
  return (INSIGHT_DAYS as readonly number[]).includes(days) ? days : 30;
};

/** Unix seconds for Meta's since/until: the last `days` full days up to now. */
export const insightRange = (days: number, now = new Date()) => {
  const until = Math.floor(now.getTime() / 1000);
  return { since: until - days * DAY_S, until };
};

type TGraphValue = { value?: unknown; end_time?: string };

const toNumber = (value: unknown) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object") {
    // Breakdown objects ({ "city": n, ... }): their sum is the day's value.
    return Object.values(value as Record<string, unknown>).reduce<number>(
      (sum, item) => sum + (typeof item === "number" ? item : 0),
      0,
    );
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/** Meta's daily values → one point per day (end_time is the end of that day). */
export const toInsightPoints = (values: unknown): TFacebookInsightPoint[] => {
  if (!Array.isArray(values)) return [];
  return (values as TGraphValue[])
    .filter((item) => item?.end_time)
    .map((item) => ({ date: String(item.end_time).slice(0, 10), value: toNumber(item.value) }));
};

export const insightHeadline = (kind: TFacebookInsightSeries["kind"], points: TFacebookInsightPoint[]) => {
  if (!points.length) return null;
  if (kind === "latest") return points[points.length - 1].value;
  const total = points.reduce((sum, point) => sum + point.value, 0);
  return kind === "average" ? Math.round(total / points.length) : total;
};
