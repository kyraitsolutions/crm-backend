import assert from "node:assert/strict";

import {
  buildFunnel,
  buildHeatmap,
  fillDays,
  getDashboardWindow,
  parseDashboardQuery,
  percentChange,
  pointChange,
  rate,
  sourceLabel,
  startOfDayInTz,
} from "../../dtos/dashboard.dto.js";
import { HttpError } from "../../utils/http.error.js";

// Dashboard home maths. Run: npm run test:dashboard

// Query: defaults, bad range, bad time zone falls back to UTC.
{
  assert.deepEqual(parseDashboardQuery({}), { range: "30d", tz: "UTC" });
  assert.deepEqual(parseDashboardQuery({ range: "7d", tz: "Asia/Kolkata" }), { range: "7d", tz: "Asia/Kolkata" });
  assert.equal(parseDashboardQuery({ tz: "Not/AZone" }).tz, "UTC");
  try {
    parseDashboardQuery({ range: "1year" });
    assert.fail("expected DASHBOARD_INVALID");
  } catch (error) {
    assert.ok(error instanceof HttpError);
    assert.equal(error.code, "DASHBOARD_INVALID");
  }
}

// Midnight in the user's zone, not the server's.
{
  const now = new Date("2026-12-09T03:00:00Z"); // 08:30 in India
  assert.equal(startOfDayInTz(now, "Asia/Kolkata").toISOString(), "2026-12-08T18:30:00.000Z");
  assert.equal(startOfDayInTz(now, "UTC").toISOString(), "2026-12-09T00:00:00.000Z");
  // New York, the day DST ends (midnight is still EDT, -4h).
  assert.equal(startOfDayInTz(new Date("2026-11-01T15:00:00Z"), "America/New_York").toISOString(), "2026-11-01T04:00:00.000Z");
}

// Window: 7 days = today + 6 earlier days; the previous period has the same length.
{
  const now = new Date("2026-12-09T03:00:00Z");
  const w = getDashboardWindow("7d", "Asia/Kolkata", now);
  assert.equal(w.start.toISOString(), "2026-12-02T18:30:00.000Z");
  assert.equal(w.previousEnd.getTime(), w.start.getTime());
  assert.equal(w.start.getTime() - w.previousStart.getTime(), now.getTime() - w.start.getTime());
  assert.equal(w.yesterdayStart.toISOString(), "2026-12-07T18:30:00.000Z");
  const today = getDashboardWindow("today", "UTC", now);
  assert.equal(today.start.toISOString(), "2026-12-09T00:00:00.000Z");
}

// Changes: nothing to compare with → null (not "+100%").
{
  assert.equal(percentChange(12, 10), 20);
  assert.equal(percentChange(9, 12), -25);
  assert.equal(percentChange(5, 0), null);
  assert.equal(percentChange(0, 0), 0);
  assert.equal(rate(1, 3), 33.3);
  assert.equal(rate(1, 0), null);
  assert.equal(pointChange(36.7, 34.6), 2.1);
  assert.equal(pointChange(null, 10), null);
}

// Funnel only narrows; lost and unknown stages count at the top.
{
  const stages = [
    { key: "new", label: "New", order: 1 },
    { key: "contacted", label: "Contacted", order: 2 },
    { key: "closed_won", label: "Closed Won", order: 3 },
    { key: "closed_lost", label: "Closed Lost", order: 4 },
  ];
  const funnel = buildFunnel(stages, { new: 5, contacted: 3, closed_won: 2, closed_lost: 4, old_stage: 1 });
  assert.deepEqual(funnel.map((s) => [s.key, s.count]), [["new", 15], ["contacted", 5], ["closed_won", 2]]);
  assert.equal(funnel[0].share, 100);
  assert.equal(funnel[1].dropFromPrevious, -66.7);
  assert.equal(funnel[0].dropFromPrevious, null);
  assert.deepEqual(buildFunnel([], {}), []);
}

// Days are filled, in the user's zone.
{
  const start = new Date("2026-12-06T18:30:00Z"); // 7 Dec, India
  const days = fillDays(start, 3, "Asia/Kolkata", [{ _id: "2026-12-08", count: 4 }]);
  assert.deepEqual(days, [
    { date: "2026-12-07", count: 0 },
    { date: "2026-12-08", count: 4 },
    { date: "2026-12-09", count: 0 },
  ]);
}

// Heatmap: Mongo Sunday = 1 → last row; hours fold into 2-hour blocks.
{
  const grid = buildHeatmap([
    { _id: { day: 2, hour: 9 }, count: 3 }, // Monday 09:00
    { _id: { day: 2, hour: 8 }, count: 1 }, // Monday 08:00 (same block)
    { _id: { day: 1, hour: 23 }, count: 2 }, // Sunday 23:00
  ]);
  assert.equal(grid.length, 7);
  assert.equal(grid[0][4], 4);
  assert.equal(grid[6][11], 2);
}

assert.equal(sourceLabel("google_ads"), "Google Ads");
assert.equal(sourceLabel(undefined), "Added manually");
assert.equal(sourceLabel("tiktok_ads"), "Tiktok ads");

console.log("dashboard checks passed");

// Custom range: calendar days in the user's zone; future part stops at now; limits.
{
  const now = new Date("2026-12-09T03:00:00Z");
  const q = parseDashboardQuery({ range: "custom", from: "2026-11-01", to: "2026-11-30", tz: "Asia/Kolkata" });
  const w = getDashboardWindow(q.range, q.tz, now, q);
  assert.equal(w.start.toISOString(), "2026-10-31T18:30:00.000Z");
  assert.equal(w.end.toISOString(), "2026-11-30T18:29:59.999Z");
  assert.equal(w.days, 30);
  assert.equal(w.previousEnd.getTime(), w.start.getTime());
  assert.equal(w.previousStart.toISOString(), "2026-10-01T18:30:00.000Z");
  const future = getDashboardWindow("custom", "UTC", now, { from: "2026-12-01", to: "2026-12-31" });
  assert.equal(future.end.getTime(), now.getTime());
  assert.equal(future.days, 31);
  const kiri = getDashboardWindow("custom", "Pacific/Kiritimati", now, { from: "2026-12-01", to: "2026-12-01" });
  assert.equal(kiri.start.toISOString(), "2026-11-30T10:00:00.000Z");
  for (const bad of [{ from: "2026-12-09", to: "2026-12-01" }, { from: "2025-01-01", to: "2026-12-01" }, { from: "2026-12-01" }, { from: "1/12/2026", to: "2026-12-02" }]) {
    assert.throws(() => parseDashboardQuery({ range: "custom", ...bad }), (e: unknown) => e instanceof HttpError && e.code === "DASHBOARD_INVALID");
  }
  // from / to are ignored without range=custom.
  assert.deepEqual(parseDashboardQuery({ range: "7d", from: "2026-01-01", to: "2026-01-02" }), { range: "7d", tz: "UTC" });
}

console.log("custom range checks passed");
