/** A template's combined campaign results, with rates as whole percentages of delivered mail. */
export function templateStats(row?: {
  campaigns?: number;
  sent?: number;
  delivered?: number;
  opened?: number;
  clicked?: number;
  bounced?: number;
  unsubscribed?: number;
}) {
  const sent = row?.sent ?? 0;
  const delivered = row?.delivered ?? 0;
  const opened = row?.opened ?? 0;
  const clicked = row?.clicked ?? 0;
  const base = delivered || sent;
  const pct = (n: number) => (base ? Math.round((n / base) * 1000) / 10 : null);
  return {
    campaigns: row?.campaigns ?? 0,
    sent,
    delivered,
    opened,
    clicked,
    bounced: row?.bounced ?? 0,
    unsubscribed: row?.unsubscribed ?? 0,
    openRate: pct(opened),
    clickRate: pct(clicked),
  };
}
