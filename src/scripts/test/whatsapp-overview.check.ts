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

// ── Live check helpers ──
import { isAppSubscribed, isStale, liveCheckError, mapPhoneNumber } from "../../modules/whatsapp/account/utils/whatsapp-overview.utils.js";
{
  const apps = { data: [{ whatsapp_business_api_data: { id: "123", name: "Kyra" } }] };
  assert.equal(isAppSubscribed(apps, "123"), true);
  assert.equal(isAppSubscribed(apps, "999"), false, "another app subscribed is not us");
  assert.equal(isAppSubscribed({ data: [] }, "123"), false);
  assert.equal(isAppSubscribed(apps, undefined), true);
  assert.equal(isAppSubscribed(null, "123"), false);

  const now = new Date("2026-12-10T10:00:00Z");
  assert.equal(isStale(null, now), true);
  assert.equal(isStale("2026-12-10T09:58:00Z", now), false);
  assert.equal(isStale("2026-12-10T09:50:00Z", now), true);

  assert.deepEqual(
    mapPhoneNumber({ display_phone_number: "+91 1", quality_rating: "GREEN", account_mode: "LIVE", throughput: { level: "STANDARD" }, is_official_business_account: false }),
    { displayPhoneNumber: "+91 1", qualityRating: "GREEN", accountMode: "LIVE", throughputLevel: "STANDARD", isOfficialBusinessAccount: false },
  );
  assert.deepEqual(mapPhoneNumber(null), {});

  assert.match(liveCheckError({ response: { data: { error: { code: 190 } } } }), /expired/);
  assert.match(liveCheckError({ code: "ETIMEDOUT" }), /too long/);
  assert.doesNotMatch(liveCheckError({ response: { data: { error: { message: "token EAAB..." } } } }), /EAAB/);
}
console.log("ok  whatsapp overview: live check helpers");
