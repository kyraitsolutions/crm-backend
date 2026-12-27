import assert from "node:assert/strict";

import { findBudgetAlerts } from "../../modules/meta/ads/meta-ads-budget.service.js";
import { MetaAdsService, pickActiveAdAccount } from "../../modules/meta/ads/meta-ads.service.js";
import {
  accountStatus,
  budgetLeft,
  clampThreshold,
  deliveryStatus,
  fillSpendDays,
  fromMinor,
  periodRanges,
  resultFor,
  reviewFeedback,
  spendCapLeft,
  statusesFor,
  targetingSummary,
  sumInsights,
  toMinor,
} from "../../modules/meta/ads/meta-ads.utils.js";
import { adSetBody, campaignBody, creativeBody, parseCreateInput, targetingSpec } from "../../modules/meta/ads/meta-ads-create.builders.js";
import { levelFromType } from "../../modules/meta/ads/meta-ads-campaigns.service.js";
import { signMetaState, verifyMetaState } from "../../modules/integrations/utils/meta-oauth-state.js";

// Channels › Facebook › Ads maths and the low-budget rules. Run: npm run test:meta-ads

// Money: Meta minor units, currencies without a minor unit
assert.equal(fromMinor("123456", "INR"), 1234.56);
assert.equal(fromMinor("5000", "JPY"), 5000);
assert.equal(fromMinor("", "INR"), null);
assert.equal(toMinor(12.345, "INR"), "1235");
assert.equal(toMinor(500, "JPY"), "500");

// Spending limit: "0" means none
assert.equal(spendCapLeft({ spendCap: 0, amountSpent: 10 }), null);
assert.deepEqual(spendCapLeft({ spendCap: 1000, amountSpent: 850 }), { cap: 1000, left: 150, percentLeft: 15 });
assert.equal(spendCapLeft({ spendCap: 1000, amountSpent: 1200 })?.left, 0, "never below zero");

// Budgets: daily or lifetime, remaining clamped
assert.deepEqual(budgetLeft({ dailyBudget: 500, lifetimeBudget: null, budgetRemaining: 90 }), { kind: "daily", total: 500, left: 90, percentLeft: 18 });
assert.equal(budgetLeft({ dailyBudget: null, lifetimeBudget: 10000, budgetRemaining: 12000 })?.left, 10000);
assert.equal(budgetLeft({ dailyBudget: null, lifetimeBudget: null, budgetRemaining: 10 }), null, "ad-set budget campaigns have none");

assert.equal(clampThreshold("2", 20), 5);
assert.equal(clampThreshold("95", 20), 90);
assert.equal(clampThreshold("abc", 20), 20);

assert.equal(accountStatus(3).health, "attention");
assert.equal(accountStatus(1).label, "Active");
assert.equal(deliveryStatus("DISAPPROVED").tone, "issue");
assert.equal(deliveryStatus("CAMPAIGN_PAUSED").label, "Paused");

// Insights: results from actions, ratios
const totals = sumInsights([
  { spend: "100.50", impressions: "10000", clicks: "200", actions: [{ action_type: "lead", value: "5" }, { action_type: "onsite_conversion.lead_grouped", value: "5" }] },
  { spend: "99.50", impressions: "10000", clicks: "200", actions: [{ action_type: "link_click", value: "150" }] },
]);
assert.equal(totals.spend, 200);
assert.equal(totals.leads, 5, "the same lead under two action types counts once");
assert.equal(totals.linkClicks, 150);
assert.equal(totals.ctr, 2);
assert.equal(totals.cpc, 0.5);
assert.equal(totals.cpm, 10);
assert.equal(totals.costPerLead, 40);
assert.equal(sumInsights([]).costPerLead, null);

const days = fillSpendDays([{ date_start: "2026-12-26", spend: "40", clicks: "3" }], "2026-12-24", "2026-12-27");
assert.deepEqual(days.map((d) => d.date), ["2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]);
assert.equal(days[2].spend, 40);

// Periods follow the ad account's calendar (20:00 UTC is already the 28th in India)
const ranges = periodRanges(7, new Date("2026-12-27T20:00:00Z"), "Asia/Kolkata");
assert.deepEqual(ranges.current, { since: "2026-12-22", until: "2026-12-28" });
assert.deepEqual(ranges.previous, { since: "2026-12-15", until: "2026-12-21" });

// Active ad account: keep the chosen one, else the first active
const accounts = [
  { id: "act_1", accountStatus: 2 },
  { id: "act_2", accountStatus: 1 },
] as any[];
assert.equal(pickActiveAdAccount(accounts, "act_1"), "act_1");
assert.equal(pickActiveAdAccount(accounts, "act_9"), "act_2");
assert.equal(pickActiveAdAccount([], null), null);

// Low-budget findings
const describe = (row: any) => new MetaAdsService({} as any, {} as any, {} as any, {} as any).describeAdAccount(row);
const now = new Date("2026-12-27T10:00:00Z");
const settings = { accountThresholdPercent: 20, campaignThresholdPercent: 20, accountIssues: true };
const account = { id: "act_2", account_id: "2", name: "Studio North", currency: "INR", timezone_name: "Asia/Kolkata", account_status: 1, amount_spent: "85000", spend_cap: "100000" };
const findings = findBudgetAlerts({
  account,
  campaigns: [
    { id: "c1", name: "Spring leads", daily_budget: "50000", budget_remaining: "5000" },
    { id: "c2", name: "Healthy", daily_budget: "50000", budget_remaining: "40000" },
    { id: "c3", name: "Launch", lifetime_budget: "1000000", budget_remaining: "100000" },
  ],
  adSets: [{ id: "s1", name: "Retarget", daily_budget: "20000", budget_remaining: "1000" }],
  settings,
  now,
  describe,
});
assert.deepEqual(findings.map((f) => f.key), [
  "cap:act_2:1000:2026-12-27",
  "campaign:c1:daily:2026-12-27",
  "campaign:c3:lifetime:10000",
  "adset:s1:daily:2026-12-27",
]);
assert.match(findings[0].body, /₹150/);
assert.equal(findings[1].percentLeft, 10);

const issue = findBudgetAlerts({ account: { ...account, account_status: 3, spend_cap: "0" }, campaigns: [], adSets: [], settings, now, describe });
assert.equal(issue.length, 1);
assert.equal(issue[0].kind, "account_issue");
assert.equal(findBudgetAlerts({ account: { ...account, account_status: 3, spend_cap: "0" }, campaigns: [], adSets: [], settings: { ...settings, accountIssues: false }, now, describe }).length, 0);

// Signed connect state: tampering, another key and age are refused
const state = signMetaState({ accountId: "a1", organizationId: "o1" }, "secret", 1_000_000);
assert.deepEqual(verifyMetaState(state, "secret", 1_000_000 + 60_000), { accountId: "a1", organizationId: "o1" });
assert.equal(verifyMetaState(state, "other", 1_000_000), null);
assert.equal(verifyMetaState(state, "secret", 1_000_000 + 2 * 3600_000), null, "expired");
const [payload, signature] = state.split(".");
const forged = Buffer.from(JSON.stringify({ a: "victim", o: "o1", t: 1_000_000 })).toString("base64url");
assert.equal(verifyMetaState(`${forged}.${signature}`, "secret", 1_000_000), null);
assert.equal(verifyMetaState(`{"accountId":"a1","organizationId":"o1"}`, "secret"), null, "old unsigned JSON");
assert.equal(verifyMetaState(`${payload}.${signature}.x`, "secret", 1_000_000), null);

// Campaigns: object types, targeting, review reasons, results per objective, list filters
assert.equal(levelFromType("adgroup"), "ad");
assert.equal(levelFromType("adset"), "adset");
assert.throws(() => levelFromType("page"));
const audience = targetingSummary({
  age_min: 25,
  age_max: 65,
  genders: [2],
  geo_locations: { countries: ["IN"], cities: [{ key: "1", name: "Lucknow", radius: 25, distance_unit: "kilometer" }] },
  flexible_spec: [{ interests: [{ id: "6003", name: "Interior design" }, { id: "6004", name: "Home decor" }] }],
  publisher_platforms: ["facebook", "instagram"],
});
assert.equal(audience.age, "25–65+");
assert.equal(audience.gender, "Women");
assert.deepEqual(audience.locations, ["IN", "Lucknow +25 km"]);
assert.deepEqual(audience.interests, ["Interior design", "Home decor"]);
assert.equal(audience.placements, "Facebook, Instagram");
assert.equal(targetingSummary(null).placements, "Automatic placements");
assert.deepEqual(reviewFeedback({ global: { "Personal attributes": "Ads can't imply personal attributes." } }), ["Ads can't imply personal attributes."]);
assert.deepEqual(reviewFeedback(undefined), []);
const t = { leads: 4, messages: 0, linkClicks: 90, engagement: 10 };
assert.deepEqual(resultFor("OUTCOME_LEADS", t), { label: "Leads", value: 4 });
assert.deepEqual(resultFor("OUTCOME_TRAFFIC", t), { label: "Link clicks", value: 90 });
assert.deepEqual(resultFor("OUTCOME_ENGAGEMENT", { ...t, messages: 7 }), { label: "Chats started", value: 7 });
assert.deepEqual(statusesFor("active"), ["ACTIVE"]);
assert.ok(statusesFor("anything").includes("PENDING_REVIEW"));

// Create ad: answers → Meta bodies
const answers = {
  type: "lead",
  name: "Spring leads",
  pageId: "1001001",
  budget: { kind: "daily", amount: 500 },
  schedule: { start: null, end: null },
  audience: { places: [{ key: "IN", type: "country", name: "India" }, { key: "2295414", type: "city", name: "Lucknow", radiusKm: 25 }], ageMin: 25, ageMax: 55, genders: [2], interests: [{ id: "6003", name: "Interior design" }], advantage: false },
  placements: ["facebook", "instagram"],
  creative: { primaryText: "Redo your living room", headline: "Free consultation", imageHash: "abc123", callToAction: "SIGN_UP", leadFormId: "2002002" },
};
const parsed = parseCreateInput(answers);
assert.deepEqual(campaignBody(parsed), { name: "Spring leads", objective: "OUTCOME_LEADS", status: "PAUSED", buying_type: "AUCTION", special_ad_categories: "[]", is_adset_budget_sharing_enabled: false });
const spec = targetingSpec(parsed);
assert.deepEqual(spec.geo_locations, { countries: ["IN"], cities: [{ key: "2295414", radius: 25, distance_unit: "kilometer" }] });
assert.deepEqual((spec as any).genders, [2]);
assert.deepEqual((spec as any).publisher_platforms, ["facebook", "instagram"]);
const adSet = adSetBody(parsed, "c1", "INR") as any;
assert.equal(adSet.daily_budget, "50000", "₹500 in paise");
assert.equal(adSet.optimization_goal, "LEAD_GENERATION");
assert.equal(adSet.destination_type, "ON_AD");
assert.equal(adSet.status, "PAUSED");
const leadCreative = JSON.parse((creativeBody(parsed, "ig1") as any).object_story_spec);
assert.equal(leadCreative.instagram_user_id, "ig1");
assert.deepEqual(leadCreative.link_data.call_to_action, { type: "SIGN_UP", value: { lead_gen_form_id: "2002002" } });

// Special categories: no age / gender / interest narrowing
const housing = targetingSpec(parseCreateInput({ ...answers, specialCategory: "HOUSING" })) as any;
assert.equal(housing.age_min, 18);
assert.equal(housing.genders, undefined);
assert.equal(housing.flexible_spec, undefined);

// WhatsApp chats, website traffic, boost
const wa = parseCreateInput({ ...answers, type: "messages", creative: { ...answers.creative, channel: "whatsapp", callToAction: "WHATSAPP_MESSAGE", leadFormId: null } });
assert.equal((adSetBody(wa, "c1", "INR") as any).destination_type, "WHATSAPP");
assert.equal(JSON.parse((creativeBody(wa, null) as any).object_story_spec).link_data.call_to_action.type, "WHATSAPP_MESSAGE");
const web = parseCreateInput({ ...answers, type: "traffic", creative: { ...answers.creative, link: "https://studionorth.in/offer", callToAction: "LEARN_MORE" } });
assert.equal((adSetBody(web, "c1", "INR") as any).promoted_object, undefined);
assert.equal(JSON.parse((creativeBody(web, null) as any).object_story_spec).link_data.link, "https://studionorth.in/offer");
const boost = parseCreateInput({ ...answers, type: "boost", creative: { postId: "1001001_5005" } });
assert.deepEqual(creativeBody(boost, null), { name: "Spring leads · boosted post", object_story_id: "1001001_5005" });
assert.equal((adSetBody({ ...boost, budget: { kind: "lifetime", amount: 2000 }, schedule: { start: null, end: "2027-01-31T00:00:00.000Z" } }, "c1", "JPY") as any).lifetime_budget, "2000");

// Wrong answers are refused in words
const refuses = (change: object, words: RegExp) => assert.throws(() => parseCreateInput({ ...answers, ...change }), (e: any) => words.test(e.message));
refuses({ type: "poster" }, /what the ad should do/);
refuses({ audience: { ...answers.audience, places: [] } }, /at least one place/);
refuses({ budget: { kind: "lifetime", amount: 900 } }, /needs an end date/);
refuses({ creative: { ...answers.creative, leadFormId: null } }, /lead form/);
refuses({ type: "traffic", creative: { ...answers.creative, link: "studionorth.in" } }, /https:\/\//);
refuses({ creative: { ...answers.creative, callToAction: "WHATSAPP_MESSAGE" } }, /button/);
refuses({ type: "boost", creative: { postId: "5005" } }, /post to boost/);

console.log("meta-ads checks passed");
