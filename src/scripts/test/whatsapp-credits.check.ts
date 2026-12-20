import assert from "node:assert/strict";

import {
  byCategory,
  byCountry,
  categoryLabel,
  computeBalance,
  dailySpend,
  DAY_MS,
  parseCreditPeriod,
  percentChange,
  totals,
  type TBalanceEntry,
  type TPricingPoint,
} from "../../modules/whatsapp/credits/utils/whatsapp-credits.utils.js";

// WhatsApp credits & spend maths. Run: npm run test:whatsapp-credits

const now = new Date("2026-12-20T12:00:00Z");
const day = (daysAgo: number) => Math.floor((now.getTime() - daysAgo * DAY_MS) / DAY_MS) * 86_400; // UTC midnight, seconds
const point = (daysAgo: number, over: Partial<TPricingPoint>): TPricingPoint => ({
  start: day(daysAgo),
  end: day(daysAgo) + 86_400,
  country: "IN",
  pricing_type: "REGULAR",
  pricing_category: "MARKETING",
  volume: 10,
  cost: 8.6,
  ...over,
});

// Periods: 7 / 30 / 90, anything else falls back to 30.
assert.equal(parseCreditPeriod("7"), 7);
assert.equal(parseCreditPeriod("365"), 30);
assert.equal(parseCreditPeriod(undefined), 30);

// Totals: charged vs free messages, average cost per charged message.
{
  const t = totals([point(1, {}), point(1, { pricing_type: "FREE_CUSTOMER_SERVICE", pricing_category: "SERVICE", volume: 5, cost: 0 })]);
  assert.deepEqual(t, { cost: 8.6, chargedMessages: 10, freeMessages: 5, avgCostPerMessage: 0.86 });
  assert.equal(totals([]).avgCostPerMessage, null);
}

// Change: up 50 %, from nothing (no %), nothing to nothing (0).
assert.equal(percentChange(150, 100), 50);
assert.equal(percentChange(10, 0), null);
assert.equal(percentChange(0, 0), 0);

// Categories: biggest spend first, with share and friendly labels; unknown keys still readable.
{
  const rows = byCategory([
    point(1, { pricing_category: "UTILITY", cost: 1.5, volume: 10 }),
    point(2, {}),
    point(2, { pricing_category: "SERVICE", pricing_type: "FREE_CUSTOMER_SERVICE", cost: 0, volume: 7 }),
  ]);
  assert.deepEqual(rows.map((r) => r.key), ["MARKETING", "UTILITY", "SERVICE"]);
  assert.equal(rows[0].share, 85.1);
  assert.equal(rows[2].freeMessages, 7);
  assert.equal(categoryLabel("AUTHENTICATION_INTERNATIONAL"), "Authentication (international)");
  assert.equal(categoryLabel("NEW_THING"), "New thing");
}

// Countries: top N, the rest folded into OTHER.
{
  const rows = byCountry(["IN", "US", "AE", "GB"].map((country, i) => point(1, { country, cost: 10 - i })), 3);
  assert.deepEqual(rows.map((r) => r.country), ["IN", "US", "OTHER"]);
  assert.equal(rows[2].cost, 15);
}

// Daily: every day present (empty ones at 0), costs split by category, in the viewer's zone.
{
  const rows = dailySpend([point(0, {}), point(2, { pricing_category: "UTILITY", cost: 1.25 })], 7, now, "Asia/Kolkata");
  assert.equal(rows.length, 7);
  assert.equal(rows.at(-1)?.date, "2026-12-20");
  assert.equal(rows.at(-1)?.cost, 8.6);
  assert.deepEqual(rows.at(-3)?.byCategory, { UTILITY: 1.25 });
  assert.equal(rows[0].cost, 0);
  // UTC+14: today's open bucket still lands on today, not a day that isn't on the chart.
  assert.equal(dailySpend([point(0, {})], 7, now, "Pacific/Kiritimati").at(-1)?.cost, 8.6);
}

// Balance from entries.
{
  const entry = (over: Partial<TBalanceEntry>): TBalanceEntry => ({ id: "e", kind: "topup", amount: 1000, currency: "INR", at: new Date(now.getTime() - 10 * DAY_MS), ...over });
  const spendSince = (spentPerDay: number) => (from: Date) => Math.round(((now.getTime() - from.getTime()) / DAY_MS) * spentPerDay * 100) / 100;
  const opts = { now, earliestData: new Date(now.getTime() - 364 * DAY_MS) };

  assert.equal(computeBalance([], spendSince(10), 10, opts), null, "no entries: no balance");

  // One top-up of 1000, 10 days at 50/day → 500 left, 10 days to go.
  const ok = computeBalance([entry({})], spendSince(50), 50, opts)!;
  assert.equal(ok.left, 500);
  assert.equal(ok.daysLeft, 10);
  assert.equal(ok.status, "ok");
  assert.equal(ok.anchor, "first_topup");
  assert.equal(ok.remainingShare, 50);

  // A Billing Hub balance re-syncs: older top-ups are ignored, later ones added.
  const synced = computeBalance(
    [entry({ amount: 5000, at: new Date(now.getTime() - 30 * DAY_MS) }), entry({ kind: "balance", amount: 300, at: new Date(now.getTime() - 2 * DAY_MS) }), entry({ amount: 200, at: new Date(now.getTime() - DAY_MS) })],
    spendSince(100),
    100,
    opts,
  )!;
  assert.equal(synced.anchor, "balance");
  assert.equal(synced.opening, 300);
  assert.equal(synced.added, 200);
  assert.equal(synced.left, 300); // 300 + 200 − 2 days × 100
  assert.equal(synced.status, "low", "3 days left is under a week");

  // Spent more than added: empty. Meta unreachable: unknown, no figure.
  assert.equal(computeBalance([entry({ amount: 100 })], spendSince(50), 50, opts)!.status, "empty");
  const unknown = computeBalance([entry({})], () => null, null, opts)!;
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.left, null);

  // An anchor older than Meta's year is counted from the year's start, and says so.
  const old = computeBalance([entry({ at: new Date(now.getTime() - 400 * DAY_MS) })], spendSince(1), 1, opts)!;
  assert.equal(old.partial, true);
  assert.equal(old.countedFrom.getTime(), opts.earliestData.getTime());

  // No spend lately: no "days left" guess.
  assert.equal(computeBalance([entry({})], spendSince(0), 0, opts)!.daysLeft, null);
}

console.log("whatsapp credits checks passed");
