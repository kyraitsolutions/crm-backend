import assert from "node:assert/strict";

import { fillLeadDays, mergeForms, parsePeriod, percentChange, safeTimeZone } from "../../modules/integrations/utils/meta-overview.utils.js";

// Settings › Facebook › Overview maths. Run: npm run test:meta-overview

const now = new Date("2026-12-20T20:00:00Z");

// Change against the previous period
assert.equal(percentChange(134, 128), 4.7);
assert.equal(percentChange(10, 0), null, "nothing to compare with");
assert.equal(percentChange(0, 4), -100);

// Periods and zones fall back safely
assert.equal(parsePeriod("7"), 7);
assert.equal(parsePeriod("365"), 30);
assert.equal(safeTimeZone("Asia/Kolkata"), "Asia/Kolkata");
assert.equal(safeTimeZone("Mars/Base"), "UTC");

// Every day of the period, in the viewer's calendar (20:00 UTC is already 21 Dec in India)
const utc = fillLeadDays([{ _id: "2026-12-20", n: 3 }, { _id: null, n: 9 }], 7, now, "UTC");
assert.equal(utc.length, 7);
assert.deepEqual(utc.at(-1), { date: "2026-12-20", leads: 3 });
assert.equal(utc[0].date, "2026-12-14");
assert.equal(utc.reduce((sum, d) => sum + d.leads, 0), 3, "rows without a day are ignored");
const india = fillLeadDays([{ _id: "2026-12-21", n: 2 }], 7, now, "Asia/Kolkata");
assert.deepEqual(india.at(-1), { date: "2026-12-21", leads: 2 });

// Forms: Meta's list plus leads per form; unknown forms after; most leads first, then active
const forms = mergeForms(
  [
    { id: "f1", name: "Request a demo", status: "ACTIVE", leadsCount: 300, createdTime: null },
    { id: "f2", name: "Old offer", status: "ARCHIVED", leadsCount: 900, createdTime: null },
    { id: "f3", name: "Spring launch", status: "ACTIVE", leadsCount: 20, createdTime: null },
  ],
  [{ _id: "f3", n: 22 }, { _id: "f1", n: 74 }, { _id: "gone", n: 5 }, { _id: null, n: 1 }],
);
assert.deepEqual(forms.map((f) => f.id), ["f1", "f3", "gone", "f2"]);
assert.equal(forms[0].leads, 74);
assert.equal(forms[0].metaLeads, 300);
assert.equal(forms[2].name, "", "a form Meta no longer lists has no name");
assert.deepEqual(mergeForms([], []), []);

console.log("meta overview checks passed");
