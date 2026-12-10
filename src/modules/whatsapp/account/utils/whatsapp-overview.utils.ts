// Pure helpers for the WhatsApp overview (no database imports: safe to unit-check).

export const DAY_MS = 86_400_000;

export const OVERVIEW_PERIODS = [7, 30, 90] as const;
export type TOverviewPeriod = (typeof OVERVIEW_PERIODS)[number];

/** A valid IANA zone or UTC: the trend's days follow the viewer's calendar. */
export const safeTimeZone = (tz?: unknown) => {
  const value = typeof tz === "string" ? tz.trim() : "";
  if (!value || value.length > 64) return "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return value;
  } catch {
    return "UTC";
  }
};

export const parsePeriod = (value: unknown): TOverviewPeriod => {
  const days = Number(value);
  return (OVERVIEW_PERIODS as readonly number[]).includes(days) ? (days as TOverviewPeriod) : 30;
};

/** Every day of the period, empty days included, in the viewer's calendar (YYYY-MM-DD). */
export function buildDailyTrend(rows: { _id: { day: string; direction: string }; n: number }[], days: number, now: Date, timezone: string) {
  const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const trend: { date: string; sent: number; received: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = dayKey.format(new Date(now.getTime() - i * DAY_MS));
    if (trend.at(-1)?.date === date) continue;
    const of = (direction: string) => rows.find((r) => r._id.day === date && r._id.direction === direction)?.n ?? 0;
    trend.push({ date, sent: of("outbound"), received: of("inbound") });
  }
  return trend;
}

