import assert from "node:assert/strict";

import { parseEmailTemplateCreate, parseEmailTemplateUpdate } from "../../dtos/email-template.schema.js";
import { TemplateCategory } from "../../enums/email.enum.js";
import { templateStats } from "../../utils/email-template-stats.js";

// Email templates: input checks, categories the editor offers, per-template results maths.
// No database. Run: npm run test:email-template

const code = (fn: () => unknown) => {
  try {
    fn();
    return "ok";
  } catch (e) {
    return (e as { code?: string }).code ?? "ERROR";
  }
};

const base = { name: "Diwali offer", subject: "20% off", html: "<p>Hi</p>" };

// 1. Create: defaults, ownership fields dropped
const created = parseEmailTemplateCreate({ ...base, accountId: "x", organizationId: "y", createdBy: "z", version: 9 });
assert.equal(created.category, "general");
assert.equal(created.status, "active");
assert.equal("accountId" in created, false);
assert.equal("organizationId" in created, false);
assert.equal("version" in created, false);

// 2. Required fields and limits
assert.equal(code(() => parseEmailTemplateCreate({ ...base, name: "  " })), "EMAIL_TEMPLATE_INVALID");
assert.equal(code(() => parseEmailTemplateCreate({ ...base, subject: "" })), "EMAIL_TEMPLATE_INVALID");
assert.equal(code(() => parseEmailTemplateCreate({ ...base, html: "" })), "EMAIL_TEMPLATE_INVALID");
assert.equal(code(() => parseEmailTemplateCreate({ ...base, name: "x".repeat(121) })), "EMAIL_TEMPLATE_INVALID");
assert.equal(code(() => parseEmailTemplateCreate({ ...base, html: "x".repeat(400_001) })), "EMAIL_TEMPLATE_INVALID");
assert.equal(code(() => parseEmailTemplateCreate({ ...base, category: "spam" })), "EMAIL_TEMPLATE_INVALID");
assert.equal(code(() => parseEmailTemplateCreate({ ...base, status: "deleted" })), "EMAIL_TEMPLATE_INVALID");

// 3. Every category the editor offers is accepted by the model (they used to fail on save)
const enumValues = Object.values(TemplateCategory) as string[];
for (const c of ["general", "promotion", "offer", "newsletter", "welcome", "follow-up", "event"]) {
  assert.ok(enumValues.includes(c), `model accepts ${c}`);
  assert.equal(parseEmailTemplateCreate({ ...base, category: c }).category, c);
}
// Older values stay valid for existing templates
assert.equal(parseEmailTemplateCreate({ ...base, category: "marketing" }).category, "marketing");

// 4. Update: partial, empty refused, unknown fields dropped
assert.deepEqual(parseEmailTemplateUpdate({ subject: " New " }), { subject: "New" });
assert.equal(code(() => parseEmailTemplateUpdate({})), "EMAIL_TEMPLATE_INVALID");
assert.equal(code(() => parseEmailTemplateUpdate({ accountId: "x" })), "EMAIL_TEMPLATE_INVALID");
assert.equal(code(() => parseEmailTemplateUpdate({ name: "" })), "EMAIL_TEMPLATE_INVALID");

// 5. Results maths
assert.deepEqual(templateStats(), { campaigns: 0, sent: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, unsubscribed: 0, openRate: null, clickRate: null });
const s = templateStats({ campaigns: 2, sent: 1000, delivered: 800, opened: 340, clicked: 49, bounced: 12, unsubscribed: 3 });
assert.equal(s.openRate, 42.5);
assert.equal(s.clickRate, 6.1);
// Delivered not tracked yet: rates use sent
assert.equal(templateStats({ sent: 200, opened: 50 }).openRate, 25);

console.log("email-template checks passed: 25");
