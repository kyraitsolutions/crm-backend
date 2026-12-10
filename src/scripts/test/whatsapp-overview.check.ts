import assert from "node:assert/strict";

import { buildDailyTrend, parsePeriod, safeTimeZone } from "../../modules/whatsapp/account/utils/whatsapp-overview.utils.js";

// Settings › WhatsApp › Overview maths. Run: npx tsx src/scripts/test/whatsapp-overview.check.ts

// Period: 7 / 30 / 90 days, anything else is 30.
assert.equal(parsePeriod("7"), 7);
assert.equal(parsePeriod(90), 90);
assert.equal(parsePeriod("365"), 30);
assert.equal(parsePeriod(undefined), 30);

// Time zone: a real IANA zone, else UTC.
assert.equal(safeTimeZone("Asia/Kolkata"), "Asia/Kolkata");
assert.equal(safeTimeZone("Not/AZone"), "UTC");
assert.equal(safeTimeZone(["Asia/Kolkata"]), "UTC");

// Trend: one point per day ending today in the viewer's zone, empty days at zero.
{
  const now = new Date("2026-12-10T20:00:00Z"); // 11 Dec 01:30 in India
  const rows = [
    { _id: { day: "2026-12-11", direction: "outbound" }, n: 5 },
    { _id: { day: "2026-12-11", direction: "inbound" }, n: 2 },
    { _id: { day: "2026-12-09", direction: "outbound" }, n: 1 },
  ];
  const india = buildDailyTrend(rows, 7, now, "Asia/Kolkata");
  assert.equal(india.length, 7);
  assert.deepEqual(india.at(-1), { date: "2026-12-11", sent: 5, received: 2 });
  assert.deepEqual(india.at(-3), { date: "2026-12-09", sent: 1, received: 0 });
  assert.equal(india[0].date, "2026-12-05");

  const utc = buildDailyTrend(rows, 7, now, "UTC");
  assert.equal(utc.at(-1)?.date, "2026-12-10");
}

console.log("ok  whatsapp overview: period, time zone, daily trend");
