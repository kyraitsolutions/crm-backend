import assert from "node:assert/strict";

import { toContactPhone } from "../../utils/phone.util.js";

// toContactPhone: what contacts / leads / WhatsApp store. Run: npm run test:phone

const cases: Array<[string | null | undefined, string | undefined]> = [
  // The app's phone picker sends E.164: kept as sent.
  ["+919876543210", "+919876543210"],
  ["+91 98765 43210", "+919876543210"],
  ["+447911123456", "+447911123456"],
  ["+14155552671", "+14155552671"],
  // 10 digits after "+" are a full number (Iceland, Singapore…), not an Indian mobile.
  ["+3541234567", "+3541234567"],
  ["+6581234567", "+6581234567"],
  // Older shapes, no "+": unchanged behaviour.
  ["9876543210", "+919876543210"],
  ["919876543210", "+919876543210"],
  ["98765-43210", "+919876543210"],
  // Not a number.
  ["", undefined],
  [null, undefined],
  ["12345", undefined],
  ["+12", undefined],
];

for (const [input, expected] of cases) {
  assert.equal(toContactPhone(input), expected, `toContactPhone(${JSON.stringify(input)})`);
}

console.log(`phone checks passed (${cases.length})`);

// ─── checkPhone / parsePhoneInput / phoneSchema ─────────────────────────────────────
const { checkPhone, parsePhoneInput, phoneSchema } = await import("../../utils/phone.util.js");
const { HttpError } = await import("../../utils/http.error.js");

const accepted: Array<[string, string]> = [
  ["+919876543210", "+919876543210"],
  ["+91 98765 43210", "+919876543210"],
  ["9876543210", "+919876543210"], // older clients: national India
  ["09876543210", "+919876543210"], // trunk 0
  ["919876543210", "+919876543210"], // code without "+"
  ["+447911123456", "+447911123456"],
  ["+14155552671", "+14155552671"],
  ["+9190000000001", "+9190000000001"], // placeholder range: allowed (same floor as imports)
];
for (const [input, e164] of accepted) {
  const result = checkPhone(input);
  assert.ok(result.ok, `checkPhone(${input}) should pass`);
  assert.equal(result.ok && result.e164, e164);
}

const refused: Array<[string, string, RegExp]> = [
  ["+9198765", "TOO_SHORT", /too short for India/],
  ["+44791112345678901", "TOO_LONG", /too long/],
  ["12345", "TOO_SHORT", /too short/],
  ["abc", "NOT_A_NUMBER", /Enter a valid phone number/],
];
for (const [input, reason, message] of refused) {
  const result = checkPhone(input);
  assert.ok(!result.ok, `checkPhone(${input}) should fail`);
  if (!result.ok) {
    assert.equal(result.reason, reason, `reason for ${input}`);
    assert.match(result.message, message);
  }
}

const throws400 = (fn: () => unknown, field: string, reason: string) => {
  try {
    fn();
    assert.fail("expected INVALID_PHONE");
  } catch (error) {
    assert.ok(error instanceof HttpError);
    assert.equal(error.statusCode, 400);
    assert.equal(error.code, "INVALID_PHONE");
    assert.deepEqual(error.details, { field, reason });
  }
};
assert.equal(parsePhoneInput(undefined), undefined); // not sent: leave as is
assert.equal(parsePhoneInput(""), ""); // cleared
assert.equal(parsePhoneInput(" 98765 43210 "), "+919876543210");
throws400(() => parsePhoneInput("+9198765", { field: "customerPhone" }), "customerPhone", "TOO_SHORT");
throws400(() => parsePhoneInput("", { required: true }), "phone", "REQUIRED");
throws400(() => parsePhoneInput(undefined, { required: true }), "phone", "REQUIRED");
throws400(() => parsePhoneInput({ $gt: "" }), "phone", "NOT_A_NUMBER"); // no objects

assert.equal(parsePhoneInput("0044 7911 123456"), "+447911123456"); // international 00 prefix

const schema = phoneSchema();
assert.equal(schema.parse("+44 7911 123456"), "+447911123456");
assert.equal(schema.parse(""), undefined);
assert.equal(schema.parse(undefined), undefined);
assert.equal(schema.safeParse("+9198765").success, false);

console.log("phone input checks passed");

// The contact import still loads the shared loader from its old path.
const fromImport = await import("../../modules/contacts/import/pipeline/libphonenumber-cjs.js");
const fromUtils = await import("../../utils/libphonenumber-cjs.js");
assert.equal(fromImport.loadLibPhoneNumber, fromUtils.loadLibPhoneNumber);
assert.equal(fromImport.loadLibPhoneNumber().parsePhoneNumberFromString("98765 43210", "IN")?.format("E.164"), "+919876543210");
console.log("import loader re-export ok");
