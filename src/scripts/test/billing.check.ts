import assert from "node:assert/strict";

import { financialYear } from "../../shared/billing/billing.config.js";
import { buildQuote, effectiveLimits, resolveTaxMode, type QuoteInput } from "../../shared/billing/pricing/pricing.js";
import { withSubscriptionOverrides } from "../../shared/billing/services/effective-plan.js";
import { isEnforced, STARTER_FEATURES, SYSTEM_FEATURES } from "../../shared/billing/services/feature-catalog.service.js";
import { FEATURE_GROUPS } from "../../shared/billing/models/plan-feature.model.js";

// The subscription calculator: prices, periods, add-ons, discounts and GST. No DB.
// Run: npm run test:billing

const pro = { id: "p1", code: "pro", name: "Pro", monthlyPrice: 4999, yearlyPrice: 49990, limits: { teamMembers: 5, leadsPerMonth: -1 }, featureMap: { CHATBOTS: true } };
const base: QuoteInput = { interval: "monthly", cycles: 1, plan: pro, taxMode: "intra", pricesIncludeTax: false };

// List price, GST added on top, CGST + SGST
{
  const q = buildQuote(base);
  assert.equal(q.subtotalPaise, 499900);
  assert.equal(q.taxPaise, 89982); // 18% of 4999.00
  assert.deepEqual(q.taxes.map((t) => t.label), ["CGST 9%", "SGST 9%"]);
  assert.equal(q.taxes[0].amountPaise + q.taxes[1].amountPaise, q.taxPaise);
  assert.equal(q.totalPaise, 589882);
  assert.equal(q.monthlyEquivalentPaise, 499900);
}

// Another state: IGST; abroad: no GST
{
  assert.deepEqual(buildQuote({ ...base, taxMode: "inter" }).taxes.map((t) => t.label), ["IGST 18%"]);
  const export_ = buildQuote({ ...base, taxMode: "none" });
  assert.equal(export_.taxPaise, 0);
  assert.equal(export_.totalPaise, 499900);
}

// Prices that already include GST (what checkout charges): total stays the price
{
  const q = buildQuote({ ...base, pricesIncludeTax: true });
  assert.equal(q.totalPaise, 499900);
  assert.equal(q.taxablePaise + q.taxPaise, 499900);
  assert.equal(q.taxablePaise, 423644); // 4999 / 1.18
}

// Yearly, 2 years upfront, custom rate below list
{
  const q = buildQuote({ ...base, interval: "yearly", cycles: 2, customPrice: 40000, taxMode: "none" });
  assert.equal(q.listPricePaise, 4999000);
  assert.equal(q.pricePaise, 4000000);
  assert.equal(q.lines[0].amountPaise, 8000000);
  assert.match(q.lines[0].description, /2 years \(custom rate\)/);
  assert.equal(q.recurringPerCyclePaise, 4000000);
  assert.equal(q.monthlyEquivalentPaise, Math.round(4000000 / 12));
  assert.ok(q.warnings.some((w) => /20% below/.test(w)));
}

// Add-ons: recurring × periods, one-time once; limits grow per unit
{
  const q = buildQuote({
    ...base,
    cycles: 3,
    taxMode: "none",
    addons: [
      { id: "a1", code: "SEAT", name: "Extra seat", type: "recurring", unitPrice: 299, quantity: 4, limitIncrements: { teamMembers: 1 } },
      { id: "a2", code: "SETUP", name: "Setup", type: "one_time", unitPrice: 5000, quantity: 1 },
      { id: "a3", code: "ZERO", name: "Unused", type: "recurring", unitPrice: 100, quantity: 0 },
    ],
  });
  assert.equal(q.lines.length, 3); // plan + 2 add-ons (quantity 0 skipped)
  assert.equal(q.lines[1].amountPaise, 29900 * 3 * 4);
  assert.equal(q.lines[2].amountPaise, 500000);
  assert.equal(q.subtotalPaise, 499900 * 3 + 29900 * 12 + 500000);
  assert.equal(q.limits.teamMembers, 9);
  assert.equal(q.limits.leadsPerMonth, -1);
  // Renewal: recurring only, one period
  assert.equal(q.recurringPerCyclePaise, 499900 + 29900 * 4);
}

// Discounts: percent capped at 100, flat capped at subtotal, percent carries to renewal
{
  const pct = buildQuote({ ...base, taxMode: "none", discount: { type: "percent", value: 20 } });
  assert.equal(pct.discount?.amountPaise, 99980);
  assert.equal(pct.totalPaise, 399920);
  assert.equal(pct.recurringPerCyclePaise, 399920);
  const flat = buildQuote({ ...base, taxMode: "none", discount: { type: "flat", value: 99999 } });
  assert.equal(flat.totalPaise, 0);
  assert.equal(flat.recurringPerCyclePaise, 499900); // flat discounts are one-off
  assert.equal(buildQuote({ ...base, taxMode: "none", discount: { type: "percent", value: 150 } }).totalPaise, 0);
}

// Custom lines only (one-off invoice), cycles clamped
{
  const q = buildQuote({ interval: "monthly", cycles: 99, plan: null, extraLines: [{ description: "Onboarding", quantity: 2, unitPrice: 2500 }, { description: " ", quantity: 1, unitPrice: 5 }], taxMode: "intra", pricesIncludeTax: false });
  assert.equal(q.cycles, 36);
  assert.equal(q.lines.length, 1);
  assert.equal(q.subtotalPaise, 500000);
  assert.equal(q.totalPaise, 590000);
}

// Overrides win; unlimited base stays unlimited under add-ons
{
  assert.deepEqual(effectiveLimits({ teamMembers: 3, chatbots: -1 }, [{ quantity: 2, limitIncrements: { teamMembers: 1, chatbots: 5 } }], { teamMembers: 25 }), { teamMembers: 25, chatbots: -1 });
}

// Client subscriptions: no custom terms = the same plan object back (self-serve unchanged)
{
  const plan = { limits: { teamMembers: 3 }, featureMap: { CHATBOTS: false } };
  assert.equal(withSubscriptionOverrides(plan, { limitOverrides: {}, featureOverrides: {} }), plan);
  const merged = withSubscriptionOverrides(plan, { limitOverrides: { teamMembers: 10 }, featureOverrides: { CHATBOTS: true }, addonItems: [{ quantity: 1, featureGrants: ["WHATSAPP_AI_AGENT"] }] });
  assert.equal(merged?.limits?.teamMembers, 10);
  assert.equal(merged?.featureMap?.CHATBOTS, true);
  assert.equal((merged?.featureMap as Record<string, boolean>)?.WHATSAPP_AI_AGENT, true);
  assert.equal(plan.limits.teamMembers, 3); // original untouched
}

// GST by address
assert.equal(resolveTaxMode({ country: "India", state: "Uttar  pradesh" }, "Uttar Pradesh"), "intra");
assert.equal(resolveTaxMode({ country: "India", state: "Maharashtra" }, "Uttar Pradesh"), "inter");
assert.equal(resolveTaxMode({ country: "United States", state: "CA" }, "Uttar Pradesh"), "none");
assert.equal(resolveTaxMode({ country: "", state: "" }, "Uttar Pradesh"), "intra");

// Financial year turns on 1 April, India time
assert.equal(financialYear(new Date("2026-12-24T10:00:00Z")), "26-27");
assert.equal(financialYear(new Date("2027-03-31T17:00:00Z")), "26-27"); // 22:30 IST, still March
assert.equal(financialYear(new Date("2027-03-31T19:00:00Z")), "27-28"); // 00:30 IST, 1 April

// Feature catalog: starter features (Meta Ads, Page tools, careers…) are new keys in known groups,
// UPPER_SNAKE, not checked per plan, and don't clash with the built-in ones
{
  const keys = [...SYSTEM_FEATURES, ...STARTER_FEATURES].map((f) => f.key);
  assert.equal(new Set(keys).size, keys.length);
  const groups = new Set(FEATURE_GROUPS.map((g) => g.key));
  for (const f of STARTER_FEATURES) {
    assert.match(f.key, /^[A-Z][A-Z0-9_]*$/);
    assert.ok(groups.has(f.group), f.group);
    assert.equal(isEnforced(f.key), false);
    assert.ok(f.label && f.description);
  }
}

console.log("billing checks passed");
