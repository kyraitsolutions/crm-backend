// Pure helpers for Settings › Facebook › Overview (no database imports: safe to unit-check).

import { DAY_MS } from "../../whatsapp/account/utils/whatsapp-overview.utils.js";

export { DAY_MS, parsePeriod, safeTimeZone, OVERVIEW_PERIODS, type TOverviewPeriod } from "../../whatsapp/account/utils/whatsapp-overview.utils.js";

/** Change against the previous period in %, one decimal; null when there is nothing to compare with. */
export function percentChange(current: number, previous: number): number | null {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** Every day of the period, empty days included, in the viewer's calendar (YYYY-MM-DD). */
export function fillLeadDays(rows: { _id: string | null; n: number }[], days: number, now: Date, timezone: string) {
  const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const counts = new Map(rows.filter((row) => row._id).map((row) => [String(row._id), Number(row.n) || 0]));
  const out: { date: string; leads: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = dayKey.format(new Date(now.getTime() - i * DAY_MS));
    if (out.at(-1)?.date === date) continue;
    out.push({ date, leads: counts.get(date) ?? 0 });
  }
  return out;
}

export type TOverviewForm = {
  id: string;
  name: string;
  status: string | null;
  /** Meta's all-time count for the form. */
  metaLeads: number;
  /** Leads Kyra received from this form in the period. */
  leads: number;
  createdTime: string | null;
};

/**
 * The active Page's forms (from Meta) with the leads Kyra got from each in the period. Forms Kyra
 * received leads from that Meta no longer lists (deleted, or another Page) come after, by id.
 * Sorted: most leads in the period first, then active forms, then Meta's count.
 */
export function mergeForms(
  graphForms: { id: string; name: string; status: string | null; leadsCount: number; createdTime: string | null }[],
  perForm: { _id: string | null; n: number }[],
): TOverviewForm[] {
  const counts = new Map(perForm.filter((row) => row._id).map((row) => [String(row._id), Number(row.n) || 0]));
  const forms: TOverviewForm[] = graphForms.map((form) => ({
    id: form.id,
    name: form.name,
    status: form.status,
    metaLeads: form.leadsCount,
    leads: counts.get(form.id) ?? 0,
    createdTime: form.createdTime,
  }));
  const known = new Set(forms.map((form) => form.id));
  for (const [id, n] of counts) {
    if (!known.has(id)) forms.push({ id, name: "", status: null, metaLeads: 0, leads: n, createdTime: null });
  }
  const active = (form: TOverviewForm) => (String(form.status ?? "").toUpperCase() === "ACTIVE" ? 1 : 0);
  return forms.sort((a, b) => b.leads - a.leads || active(b) - active(a) || b.metaLeads - a.metaLeads);
}
