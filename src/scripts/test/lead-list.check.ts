import assert from "node:assert/strict";

import { buildLeadBulkUpdate, buildLeadListQuery, csvCell, escapeRegex } from "../../dtos/lead-list.dto.js";
import { HttpError } from "../../utils/http.error.js";

// Lead list query rules. Run: npm run test:lead-list

const ACCOUNT = "6650a1b2c3d4e5f6a7b8c9d0";
const USER = "6650a1b2c3d4e5f6a7b8c9d1";

const fails = (run: () => unknown, code: string) => {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof HttpError, String(error));
    assert.equal(error.code, code);
    return;
  }
  assert.fail(`expected ${code}`);
};

// The payload the current app sends keeps working.
{
  const q = buildLeadListQuery(ACCOUNT, {
    page: 2,
    limit: 10,
    search: "",
    filters: { stage: "new", status: "", source: undefined },
    assignedTo: "",
    form: "",
    read: null,
    dateRange: { startDate: "", endDate: "" },
    sort: { order: "desc" },
  });
  assert.equal(q.skip, 10);
  assert.equal(q.criteria.stage, "new");
  assert.equal(q.criteria.status, undefined);
  assert.deepEqual(q.criteria.isDeleted, { $ne: true });
  assert.equal(q.criteria.createdAt, undefined);
  assert.deepEqual(q.sort, { createdAt: -1, _id: -1 });
  console.log("old payload ok");
}

// Multi-select filters, owners and "unassigned".
{
  const q = buildLeadListQuery(ACCOUNT, { filters: { status: ["Active", "pending"], source: ["WhatsApp"] }, assignedTo: [USER, "unassigned"] });
  assert.deepEqual(q.criteria.status, { $in: ["active", "pending"] });
  assert.equal(q.criteria["source.name"], "whatsapp");
  assert.ok(Array.isArray(q.criteria.$and));
  const only = buildLeadListQuery(ACCOUNT, { assignedTo: "unassigned" });
  assert.equal(only.criteria.assignedTo, null);
  console.log("filters ok");
}

// Operators can never reach the query.
fails(() => buildLeadListQuery(ACCOUNT, { filters: { stage: { $ne: null } } }), "INVALID_LEAD_QUERY");
fails(() => buildLeadListQuery(ACCOUNT, { assignedTo: { $gt: "" } }), "INVALID_LEAD_QUERY");
fails(() => buildLeadListQuery(ACCOUNT, { assignedTo: "not-an-id" }), "INVALID_LEAD_QUERY");
console.log("injection ok");

// Search is literal text, and spaced phone numbers find stored ones.
{
  const q = buildLeadListQuery(ACCOUNT, { search: "a.*(b" });
  const or = q.criteria.$or as { name?: RegExp }[];
  assert.equal(or[0].name?.source, escapeRegex("a.*(b"));
  assert.ok(!or[0].name?.test("aXXb"));
  const phone = buildLeadListQuery(ACCOUNT, { search: "98765 43210" });
  const phoneOr = phone.criteria.$or as { phone?: RegExp }[];
  assert.ok(phoneOr.some((item) => item.phone?.test("+919876543210")));
  fails(() => buildLeadListQuery(ACCOUNT, { search: "x".repeat(101) }), "INVALID_LEAD_QUERY");
  console.log("search ok");
}

// Page size is capped; unknown sort falls back; dates are checked.
{
  assert.equal(buildLeadListQuery(ACCOUNT, { limit: 100000 }).limit, 10);
  assert.equal(buildLeadListQuery(ACCOUNT, { limit: 25 }).limit, 25);
  assert.deepEqual(buildLeadListQuery(ACCOUNT, { sort: { field: "$where", order: "asc" } }).sort, { createdAt: 1, _id: 1 });
  assert.deepEqual(buildLeadListQuery(ACCOUNT, { sort: { field: "score", order: "desc" } }).sort, { score: -1, _id: -1 });
  const ranged = buildLeadListQuery(ACCOUNT, { dateRange: { startDate: "2026-12-01", endDate: "2026-12-04" } });
  const created = ranged.criteria.createdAt as { $gte: Date; $lte: Date };
  assert.equal(created.$lte.toISOString(), "2026-12-04T23:59:59.999Z");
  fails(() => buildLeadListQuery(ACCOUNT, { dateRange: { startDate: "2026-12-05", endDate: "2026-12-01" } }), "INVALID_LEAD_QUERY");
  fails(() => buildLeadListQuery(ACCOUNT, { dateRange: { startDate: "soon" } }), "INVALID_LEAD_QUERY");
  console.log("limits ok");
}

// Bulk update: only stage / status / owner, a page of ids at most.
{
  assert.deepEqual(buildLeadBulkUpdate({ ids: [USER, USER], set: { stage: "qualified" } }), { ids: [USER], set: { stage: "qualified" } });
  assert.deepEqual(buildLeadBulkUpdate({ ids: [USER], set: { assignedTo: null } }).set, { assignedTo: null });
  fails(() => buildLeadBulkUpdate({ ids: [USER], set: { isDeleted: true } }), "INVALID_LEAD_BULK");
  fails(() => buildLeadBulkUpdate({ ids: [USER], set: {} }), "INVALID_LEAD_BULK");
  fails(() => buildLeadBulkUpdate({ ids: [], set: { stage: "x" } }), "INVALID_LEAD_BULK");
  fails(() => buildLeadBulkUpdate({ ids: Array(101).fill(USER), set: { stage: "x" } }), "INVALID_LEAD_BULK");
  fails(() => buildLeadBulkUpdate({ ids: ["bad"], set: { stage: "x" } }), "INVALID_LEAD_BULK");
  console.log("bulk ok");
}

// CSV cells are quoted and formulas are neutralised.
assert.equal(csvCell('He said "hi"'), '"He said ""hi"""');
assert.equal(csvCell("=HYPERLINK(1)"), `"'=HYPERLINK(1)"`);
assert.equal(csvCell("+91 98765"), `"'+91 98765"`);
assert.equal(csvCell(null), '""');
console.log("csv ok");

console.log("lead list checks passed");
