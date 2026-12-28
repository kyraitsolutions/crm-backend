import assert from "node:assert/strict";

import { MetaPageService } from "../../modules/integrations/services/integration.meta-page.service.js";
import { insightHeadline, insightRange, PAGE_INSIGHT_METRICS, parseInsightDays, toInsightPoints } from "../../modules/integrations/utils/meta-page-insights.utils.js";

// Channels › Facebook: Posts › comments, Insights for a date range, permission check.
// Run: npm run test:meta-page-content (Graph and the database are stubbed).

// Insights maths
assert.equal(parseInsightDays("7"), 7);
assert.equal(parseInsightDays(365), 30, "Meta allows at most 90 days");
const range = insightRange(7, new Date("2026-12-28T00:00:00Z"));
assert.equal(range.until - range.since, 7 * 86_400);
const points = toInsightPoints([
  { value: 10, end_time: "2026-12-26T08:00:00+0000" },
  { value: { a: 2, b: 3 }, end_time: "2026-12-27T08:00:00+0000" },
  { value: 4 },
]);
assert.deepEqual(points, [{ date: "2026-12-26", value: 10 }, { date: "2026-12-27", value: 5 }]);
assert.equal(insightHeadline("sum", points), 15);
assert.equal(insightHeadline("average", points), 8);
assert.equal(insightHeadline("latest", points), 5);
assert.equal(insightHeadline("sum", []), null);
assert.ok(!PAGE_INSIGHT_METRICS.some((m) => ["page_impressions", "page_impressions_unique", "page_fans"].includes(m.name as string)), "no retired metrics");

// Service with stubs
const PAGE = "111";
const calls: string[] = [];
const client: any = {
  getPageSnapshot: async () => ({ data: { id: PAGE, name: "Kyra Demo Store", followers_count: 120 }, error: null }),
  getPageInsightsRange: async (_p: string, _t: string, metrics: string[]) =>
    metrics.map((metric) =>
      metric === "page_views_total"
        ? { metric, data: null, error: { message: "(#100) The value must be a valid insights metric", code: 100 } }
        : { metric, data: { values: [{ value: 3, end_time: "2026-12-27T08:00:00+0000" }] }, error: null },
    ),
  getComments: async (id: string) => {
    calls.push(`comments:${id}`);
    return {
      data: [
        { id: "222_1", message: "Do you deliver to Pune?", from: { id: "9", name: "Riya" }, like_count: 1, comment_count: 0, can_hide: true, can_remove: true },
        { id: "222_2", message: "Yes we do!", from: { id: PAGE, name: "Kyra Demo Store" } },
        { id: "222_3", message: "no author" },
      ],
      total: 3,
      after: null,
      error: null,
    };
  },
  replyToComment: async (id: string, _t: string, text: string) => (calls.push(`reply:${id}:${text}`), { id: "222_9" }),
  setCommentHidden: async (id: string, _t: string, hidden: boolean) => (calls.push(`hide:${id}:${hidden}`), { success: true }),
  deleteComment: async () => {
    throw { response: { data: { error: { message: "(#200) Requires pages_manage_engagement permission", code: 200 } } } };
  },
  graphError: (error: any) => error?.response?.data?.error ?? { message: String(error) },
  debugToken: async () => ({ data: { is_valid: true, expires_at: 0, scopes: ["pages_show_list", "pages_read_engagement", "read_insights"] } }),
};
const integrationRepo: any = { findByAccountAndProvider: async () => ({ _id: "int1" }) };
const credentialRepo: any = { findByIntegrationId: async () => ({ accessToken: "user-token" }) };
const metaRepo: any = {
  findByIntegrationId: async () => ({ activePageId: PAGE, facebookPages: [{ id: PAGE, name: "Kyra Demo Store", accessToken: "page-token", tasks: ["ANALYZE", "MODERATE"] }], grantedScopes: [] }),
};
const service = new MetaPageService(client, integrationRepo, credentialRepo, metaRepo, {} as any);

const insights = (await service.getInsights("acc", { days: "7" })).doc!;
assert.equal(insights.range.days, 7);
assert.equal(insights.series.length, PAGE_INSIGHT_METRICS.length);
assert.equal(insights.series.find((s) => s.name === "page_media_view")?.headline, 3);
assert.match(String(insights.series.find((s) => s.name === "page_views_total")?.error), /no longer offers/);
assert.equal(insights.warning, null, "one retired metric doesn't blank the page");
assert.equal(insights.page.followersCount, 120);
assert.ok(insights.metrics.length >= 1, "old screens still get latest values");

const list = (await service.getComments("acc", `${PAGE}_222`)).doc!;
assert.equal(list.docs[0].author?.name, "Riya");
assert.equal(list.docs[1].fromPage, true, "Page's own replies are marked");
assert.equal(list.docs[2].author, null);
await assert.rejects(service.getComments("acc", "999_222"), /not found on the connected Page/, "other Pages' posts refused");
await assert.rejects(service.getComments("acc", "x/../me", { replies: true }), /Comment not found/);

await service.replyToComment("acc", "222_1", "  Yes, free delivery in Pune.  ");
assert.ok(calls.includes("reply:222_1:Yes, free delivery in Pune."));
await assert.rejects(service.replyToComment("acc", "222_1", "   "), /Write a reply/);
await service.setCommentHidden("acc", "222_1", true);
assert.ok(calls.includes("hide:222_1:true"));
await assert.rejects(service.setCommentHidden("acc", "222_1", "yes"), /true or false/);
await assert.rejects(service.deleteComment("acc", "222_1"), (error: any) => error.statusCode === 403 && /pages_manage_engagement/.test(error.message));

const check = (await service.getPermissionCheck("acc")).doc!;
assert.equal(check.tokenValid, true);
assert.deepEqual(check.pageTasks, ["ANALYZE", "MODERATE"]);
assert.ok(check.missing.includes("pages_read_user_content"));
assert.ok(!check.missing.includes("read_insights"));
assert.ok(!check.missing.includes("ads_read"), "ads aren't counted as missing for Page screens");

console.log("meta page content check passed");
process.exit(0);
