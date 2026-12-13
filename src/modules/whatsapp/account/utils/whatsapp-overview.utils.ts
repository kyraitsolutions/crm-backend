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


// ── Live check with Meta ────────────────────────────────────────────────────────────────

/** Re-ask Meta when the stored copy is older than this (or when the page asks to refresh). */
export const LIVE_CHECK_TTL_MS = 5 * 60_000;

export const isStale = (lastSyncAt: unknown, now: Date) => {
  const at = lastSyncAt ? new Date(lastSyncAt as string).getTime() : NaN;
  return !Number.isFinite(at) || now.getTime() - at > LIVE_CHECK_TTL_MS;
};

/**
 * GET /{waba}/subscribed_apps → `{ data: [{ whatsapp_business_api_data: { id, name } }] }`.
 * Messages reach us only when our app is in the list; with no app id configured, any app counts.
 */
export function isAppSubscribed(response: unknown, appId?: string) {
  const apps = (response as { data?: { whatsapp_business_api_data?: { id?: string } }[] })?.data;
  if (!Array.isArray(apps)) return false;
  if (!appId) return apps.length > 0;
  return apps.some((app) => String(app?.whatsapp_business_api_data?.id ?? "") === String(appId));
}

/** Meta's phone number fields → the stored `phoneNumberInfo` shape (only the fields Meta sent). */
export function mapPhoneNumber(raw: Record<string, any> | null | undefined) {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, unknown> = {};
  const set = (key: string, value: unknown) => {
    if (value !== undefined) out[key] = value;
  };
  set("displayPhoneNumber", raw.display_phone_number);
  set("verifiedName", raw.verified_name);
  set("qualityRating", raw.quality_rating);
  set("messagingLimitTier", raw.messaging_limit_tier ?? raw.whatsapp_business_manager_messaging_limit);
  set("accountMode", raw.account_mode);
  set("platformType", raw.platform_type);
  set("codeVerificationStatus", raw.code_verification_status);
  set("nameStatus", raw.name_status);
  set("newNameStatus", raw.new_name_status);
  set("status", raw.status);
  set("throughputLevel", raw.throughput?.level);
  if (raw.is_official_business_account !== undefined) out.isOfficialBusinessAccount = Boolean(raw.is_official_business_account);
  if (raw.is_on_biz_app !== undefined) out.isOnBizApp = Boolean(raw.is_on_biz_app);
  return out;
}

/** A short reason for a failed Meta call, safe to show (never the token). */
export function liveCheckError(error: unknown) {
  const meta = (error as { response?: { data?: { error?: { code?: number; error_subcode?: number; message?: string } } } })?.response?.data?.error;
  if (meta?.code === 190) return "WhatsApp access has expired. Reconnect WhatsApp from Integrations.";
  if (meta?.code === 10 || meta?.code === 200) return "Kyra no longer has permission for this WhatsApp account. Reconnect WhatsApp from Integrations.";
  if (meta?.code === 4 || meta?.code === 80008) return "WhatsApp is rate limiting checks. Try again in a few minutes.";
  const code = (error as { code?: string })?.code;
  if (code === "ECONNABORTED" || code === "ETIMEDOUT") return "WhatsApp took too long to answer. Showing the last saved details.";
  return "Couldn't reach WhatsApp. Showing the last saved details.";
}
