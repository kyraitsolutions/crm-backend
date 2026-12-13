import assert from "node:assert/strict";

import { fieldKey, formSlug, parseLeadFormCreate, parseLeadFormUpdate, parseSubmission, publicFields } from "../../dtos/lead-form.dto.js";
import { HttpError } from "../../utils/http.error.js";

// Lead form rules. Run: npm run test:lead-form

const fails = (run: () => unknown, code: string) => {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof HttpError, String(error));
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`expected ${code}`);
};

// Names and keys
assert.equal(formSlug("Request a Demo!"), "request-a-demo");
assert.equal(formSlug("  "), "lead-form");
assert.equal(fieldKey("Budget (INR)"), "budget_inr");

// Create: defaults, name from the title, "link" CTA, dropdown choices, consent always required
{
  const form = parseLeadFormCreate({
    formTitle: "Request a demo",
    successCTA: "link",
    formFields: {
      customFields: [
        { label: "Team size", type: "dropdown", options: ["1-10", "11-50", "1-10"] },
        { label: "I agree to be contacted", type: "consent", required: false },
      ],
    },
  });
  assert.equal(form.formName, "request-a-demo");
  assert.equal(form.successCTA, "open_website");
  assert.equal(form.buttonText, "Submit");
  assert.deepEqual(form.formFields.customFields[0].options, ["1-10", "11-50"]);
  assert.equal(form.formFields.customFields[1].required, true);
  assert.equal(form.formFields.customFields[1].key, "i_agree_to_be_contacted");
}
fails(() => parseLeadFormCreate({}), "INVALID_LEAD_FORM");
fails(() => parseLeadFormCreate({ formTitle: "x", formFields: { email: false, phoneNumber: false } }), "INVALID_LEAD_FORM");
fails(() => parseLeadFormCreate({ formTitle: "x", formFields: { customFields: [{ label: "Email" }] } }), "INVALID_LEAD_FORM"); // clashes with built-in
fails(() => parseLeadFormCreate({ formTitle: "x", formFields: { customFields: [{ label: "City" }, { label: "city" }] } }), "INVALID_LEAD_FORM");
fails(() => parseLeadFormCreate({ formTitle: "x", formFields: { customFields: [{ label: "Plan", type: "dropdown" }] } }), "INVALID_LEAD_FORM");
fails(() => parseLeadFormCreate({ formTitle: "x", headerImage: "javascript:alert(1)" }), "INVALID_LEAD_FORM");
fails(() => parseLeadFormCreate({ formTitle: "x", ownerId: "nope" }), "INVALID_LEAD_FORM");

// Update: only what was sent
assert.deepEqual(parseLeadFormUpdate({ status: false }), { status: false });
assert.deepEqual(Object.keys(parseLeadFormUpdate({ formTitle: "New", formName: "New Name" })), ["formTitle", "formName"]);
assert.equal(parseLeadFormUpdate({ formName: "New Name" }).formName, "new-name");
fails(() => parseLeadFormUpdate({}), "INVALID_LEAD_FORM");

// Public fields: order, old forms, types
const stored = {
  formFields: {
    name: true,
    email: true,
    phoneNumber: true,
    company: true,
    message: true,
    customFields: [
      { label: "Team size", key: "team_size", type: "dropdown", options: ["1-10", "11-50"] },
      { label: "Old field", key: "old" }, // saved before types existed
      { label: "Consent", key: "consent", type: "consent" },
    ],
  },
};
const fields = publicFields(stored);
assert.deepEqual(
  fields.map((f) => f.key),
  ["name", "email", "phone", "company", "team_size", "old", "consent", "message"],
);
assert.equal(fields.find((f) => f.key === "old")?.type, "text");
assert.equal(fields.find((f) => f.key === "consent")?.required, true);

// Submission: clean values, built-ins on the lead, the rest in customFields
{
  const out = parseSubmission(fields, {
    name: " Priya Sharma ",
    email: "Priya@Example.com",
    phone: "98765 43210",
    company: "Northstar",
    team_size: "11-50",
    old: "hello",
    consent: true,
    message: "Call me",
    extra: "ignored",
  });
  assert.equal(out.name, "Priya Sharma");
  assert.equal(out.email, "priya@example.com");
  assert.equal(out.phone, "+919876543210");
  assert.deepEqual(out.customFields, { team_size: "11-50", old: "hello", consent: true });
  assert.equal("extra" in out.customFields, false);
}
// Every problem at once
{
  const error = fails(() => parseSubmission(fields, { email: "nope", phone: "12", team_size: "500+" }), "INVALID_SUBMISSION") as HttpError;
  const problems = (error.details as { fields: Record<string, string> }).fields;
  assert.deepEqual(Object.keys(problems).sort(), ["consent", "email", "name", "phone", "team_size"]);
}
// Email or phone is enough
parseSubmission(fields, { name: "A", phone: "+44 20 7946 0958", consent: "on" });
{
  const error = fails(() => parseSubmission(fields, { name: "A", consent: true }), "INVALID_SUBMISSION") as HttpError;
  assert.match((error.details as { fields: Record<string, string> }).fields.email, /email or a phone/);
}
// Not an object
fails(() => parseSubmission(fields, "<script>"), "INVALID_SUBMISSION");

console.log("lead form checks passed");
