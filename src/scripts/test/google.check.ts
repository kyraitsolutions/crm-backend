import assert from "node:assert/strict";

process.env.GOOGLE_INTEGRATION_CLIENT_ID = "client-123.apps.googleusercontent.com";
process.env.GOOGLE_INTEGRATION_CLIENT_SECRET = "secret";
process.env.GOOGLE_INTEGRATION_REDIRECT_URI = "https://api.example.com/api/public/google/callback";

const { authorizeUrl, grantedProducts, scopesFor, GOOGLE_PRODUCTS } = await import("../../modules/google/google.client.js");
const { fieldKey, googleLeadgenId, hashLeadKey, leadKeyMatches, mapGoogleLead, newLeadKey } = await import("../../modules/google/google-leads.util.js");
const { googleStatusDto, parseProducts } = await import("../../modules/google/google.service.js");
const { HttpError } = await import("../../utils/http.error.js");

// Channels › Google rules: consent address, products, lead form webhook key and lead mapping.
// No DB, no network. Run: npm run test:google

// Consent address: offline access, re-consent (so a refresh token comes back), kept grants, state.
{
  const url = new URL(authorizeUrl("signed-state", ["ads"], "owner@example.com"));
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("client_id"), "client-123.apps.googleusercontent.com");
  assert.equal(url.searchParams.get("redirect_uri"), "https://api.example.com/api/public/google/callback");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("prompt"), "consent");
  assert.equal(url.searchParams.get("include_granted_scopes"), "true");
  assert.equal(url.searchParams.get("state"), "signed-state");
  assert.equal(url.searchParams.get("login_hint"), "owner@example.com");
  const scopes = url.searchParams.get("scope")!.split(" ");
  assert.ok(scopes.includes("openid") && scopes.includes("email"));
  assert.ok(scopes.includes("https://www.googleapis.com/auth/adwords"));
  assert.ok(scopes.includes("https://www.googleapis.com/auth/datamanager"));
  assert.ok(!scopes.includes("https://www.googleapis.com/auth/business.manage"), "only the products asked for");
  assert.equal(new Set(scopesFor(["ads", "ads"])).size, scopesFor(["ads", "ads"]).length, "no repeated scopes");
}

// A product counts as allowed only when every one of its scopes was granted.
assert.deepEqual(grantedProducts([...GOOGLE_PRODUCTS.analytics.scopes, "https://www.googleapis.com/auth/adwords"]), ["analytics"]);
assert.deepEqual(grantedProducts([...GOOGLE_PRODUCTS.ads.scopes, ...GOOGLE_PRODUCTS.businessProfile.scopes]), ["ads", "businessProfile"]);

// Products from the request: unknown names refused, none allowed.
assert.deepEqual(parseProducts(undefined), []);
assert.deepEqual(parseProducts(["ads", "ads", "searchConsole"]), ["ads", "searchConsole"]);
assert.deepEqual(parseProducts("analytics"), ["analytics"]);
assert.throws(() => parseProducts(["ads", "youtube"]), (error) => error instanceof HttpError && error.code === "GOOGLE_PRODUCT_INVALID");

// Status never carries tokens.
{
  const dto = googleStatusDto({
    connection: {
      googleUserId: "1",
      email: "owner@example.com",
      name: "Owner",
      picture: "",
      refreshToken: "v1.sealed",
      accessToken: "v1.sealed",
      expiresAt: null,
      scopes: [...GOOGLE_PRODUCTS.ads.scopes],
      connectedAt: new Date("2027-01-01"),
      connectedBy: "u1",
    },
  });
  assert.equal(dto.connected, true);
  assert.equal(dto.account?.email, "owner@example.com");
  assert.deepEqual(dto.products.filter((p) => p.granted).map((p) => p.key), ["ads"]);
  assert.ok(!JSON.stringify(dto).includes("sealed"), "no tokens in the status");
  assert.equal(googleStatusDto(null).connected, false);
}

// Webhook key: random, checked by hash in constant time.
{
  const key = newLeadKey();
  assert.equal(key.length, 32);
  assert.notEqual(newLeadKey(), key);
  assert.ok(leadKeyMatches(key, hashLeadKey(key)));
  assert.ok(!leadKeyMatches(`${key}x`, hashLeadKey(key)));
  assert.ok(!leadKeyMatches(undefined, hashLeadKey(key)));
  assert.ok(!leadKeyMatches(key, ""));
  assert.ok(!leadKeyMatches(key, "not-hex"));
}

// Lead mapping: Google's column ids to lead fields, custom questions to custom fields.
{
  const lead = mapGoogleLead({
    lead_id: "TeSter-123",
    api_version: "1.0",
    form_id: 40000000,
    campaign_id: 12345,
    adgroup_id: 678,
    creative_id: 910,
    gcl_id: "EAIaIQobChMI",
    google_key: "k",
    is_test: false,
    user_column_data: [
      { column_id: "FIRST_NAME", column_name: "First Name", string_value: "Priya" },
      { column_id: "LAST_NAME", column_name: "Last Name", string_value: "Sharma" },
      { column_id: "EMAIL", column_name: "User Email", string_value: " priya@example.com " },
      { column_id: "PHONE_NUMBER", column_name: "User Phone", string_value: "+919876543210" },
      { column_id: "CITY", column_name: "City", string_value: "Pune" },
      { column_id: "POSTAL_CODE", column_name: "Postal Code", string_value: "411001" },
      { column_id: "what_is_your_budget?", column_name: "What's your budget?", string_value: "₹50,000" },
      { column_id: "x", column_name: "__proto__", string_value: "bad" },
      { column_id: "EMPTY", column_name: "Empty", string_value: "" },
    ],
  });
  assert.equal(lead.leadId, "TeSter-123");
  assert.equal(lead.isTest, false);
  assert.equal(lead.name, "Priya Sharma");
  assert.equal(lead.email, "priya@example.com");
  assert.equal(lead.phone, "+919876543210");
  assert.equal(lead.city, "Pune");
  assert.equal(lead.formId, "40000000");
  assert.equal(lead.campaignId, "12345");
  assert.equal(lead.adgroupId, "678");
  assert.equal(lead.creativeId, "910");
  assert.equal(lead.gclid, "EAIaIQobChMI");
  // "__proto__" becomes the plain key "proto": a normal field, never the prototype.
  assert.deepEqual(lead.customFields, { postal_code: "411001", what_s_your_budget: "₹50,000", proto: "bad" });
  assert.equal(Object.getPrototypeOf(lead.customFields), Object.prototype, "no prototype pollution");
}
{
  // FULL_NAME wins; work email/phone used when the personal ones are missing.
  const lead = mapGoogleLead({
    lead_id: "2",
    is_test: true,
    user_column_data: [
      { column_id: "FULL_NAME", string_value: "Ravi Kumar" },
      { column_id: "FIRST_NAME", string_value: "Ignored" },
      { column_id: "WORK_EMAIL", string_value: "ravi@company.in" },
      { column_id: "WORK_PHONE", string_value: "02012345678" },
    ],
  });
  assert.equal(lead.isTest, true);
  assert.equal(lead.name, "Ravi Kumar");
  assert.equal(lead.email, "ravi@company.in");
  assert.equal(lead.phone, "02012345678");
  assert.deepEqual(lead.customFields, {});
}
{
  // Junk in, nothing thrown.
  const lead = mapGoogleLead({ user_column_data: "nope" as never });
  assert.equal(lead.leadId, "");
  assert.equal(lead.name, "");
  assert.equal(lead.submittedAt, null);
  assert.equal(Object.keys(mapGoogleLead({ lead_id: "3", user_column_data: Array.from({ length: 60 }, (_, i) => ({ column_id: `Q${i}`, column_name: `Question ${i}`, string_value: "a" })) }).customFields).length, 30);
}

assert.equal(fieldKey("  Café opening hours? "), "cafe_opening_hours");
assert.equal(fieldKey("constructor"), "");
assert.equal(googleLeadgenId("abc"), "google:abc");

console.log("google checks passed");
