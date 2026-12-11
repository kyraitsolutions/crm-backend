// Settings › Company details: the update input (no DB). Run: npm run test:company
const { parseOrganizationUpdate } = await import("../../dtos/onboarding.dto.js");

const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(`FAIL: ${message}`);
  console.log(`  ok  ${message}`);
};
const rejects = (fn: () => unknown, message: string) => {
  try {
    fn();
  } catch (error) {
    assert((error as { code?: string }).code === "ORGANIZATION_INVALID", `${message} (${(error as Error).message})`);
    return;
  }
  throw new Error(`FAIL: ${message} (no error)`);
};

console.log("company update input");
const full = parseOrganizationUpdate({
  name: " Aarohi Retail ",
  website: "aarohi.in",
  phone: "+91 98765 43210",
  currency: "inr",
  companySize: "11-50",
  taxId: "29ABCDE1234F1Z5",
  logoUrl: "https://bucket.s3.amazonaws.com/logo.png",
  address: { country: "India", state: "Karnataka", city: "Bengaluru", line1: "1 MG Road", line2: "", pincode: "560001" },
  // Not changeable here: dropped, not a 500.
  createdBy: "someone-else",
  slug: "other",
  email: "x@y.z",
});
assert(full.name === "Aarohi Retail", "name trimmed");
assert(full.website === "https://aarohi.in", "website gets https://");
assert(full.phone === "+919876543210", "phone stored as E.164");
assert(full.currency === "INR", "currency upper-cased");
assert(full.logoUrl === "https://bucket.s3.amazonaws.com/logo.png", "logo URL kept (used to fail: Unknown fields: logoUrl)");
assert(!("createdBy" in full) && !("slug" in full) && !("email" in full), "createdBy / slug / email are not changed");

const cleared = parseOrganizationUpdate({ website: "", terms: "", logoUrl: "" });
assert(cleared.website === "" && cleared.terms === "" && cleared.logoUrl === "", "empty fields are cleared");
assert(!("name" in cleared), "fields not sent are left alone");

rejects(() => parseOrganizationUpdate({ name: "  " }), "empty company name refused");
rejects(() => parseOrganizationUpdate({ website: "not a site" }), "bad website refused");
rejects(() => parseOrganizationUpdate({ companySize: "huge" }), "unknown company size refused");
rejects(() => parseOrganizationUpdate({ logoUrl: "javascript:alert(1)" }), "non-https logo refused");
rejects(() => parseOrganizationUpdate({ address: { country: "India", pincode: "12" } }), "bad PIN for India refused");
rejects(() => parseOrganizationUpdate({ name: "x".repeat(121) }), "over-long name refused");
console.log("company checks passed");
