import assert from "node:assert/strict";

import { parseOnboardingRequest } from "../../dtos/onboarding.dto.js";
import { GeoService } from "../../services/geo.service.js";
import { countryIsoOf, postalCodeLabel, postalCodeProblem, stateIsoOf, usesPostalCodes } from "../../utils/address.util.js";

// Address rules + city list + postal lookup (fetch stubbed). Run: npm run test:geo

// Country / state names from any source.
assert.equal(countryIsoOf("India"), "IN");
assert.equal(countryIsoOf("in"), "IN");
assert.equal(countryIsoOf("Narnia"), undefined);
assert.equal(stateIsoOf("IN", "West Bengal"), "WB");
assert.equal(stateIsoOf("IN", "Jammu & Kashmir"), "JK");
assert.equal(stateIsoOf("IN", "Orissa"), "OR");
assert.equal(stateIsoOf("IN", "Pondicherry"), "PY");
assert.equal(stateIsoOf("US", "CA"), "CA");
assert.equal(stateIsoOf("US", "California"), "CA");
console.log("names ok");

// Postal code formats, named for the country.
assert.equal(postalCodeProblem("700001", "IN"), undefined);
assert.equal(postalCodeProblem("700 001", "IN"), undefined);
assert.equal(postalCodeProblem("060001", "IN"), "Enter a valid PIN code for India.");
assert.equal(postalCodeProblem("70001", "IN"), "Enter a valid PIN code for India.");
assert.equal(postalCodeProblem("In deserun", "IN"), "Enter a valid PIN code for India.");
assert.equal(postalCodeProblem("94103-1234", "US"), undefined);
assert.equal(postalCodeProblem("9410", "US"), "Enter a valid ZIP code for United States.");
assert.equal(postalCodeProblem("SW1A 1AA", "GB"), undefined);
assert.equal(postalCodeProblem("", "IN"), undefined);
assert.equal(postalCodeProblem("anything", "AE"), undefined); // no postal codes in the UAE
assert.equal(postalCodeProblem("anything", undefined), undefined);
assert.equal(usesPostalCodes("AE"), false);
assert.equal(postalCodeLabel("GB"), "postcode");
console.log("postal formats ok");

// Onboarding rejects a PIN that can't exist; accepts old payloads without an address.
assert.throws(
  () => parseOnboardingRequest({ name: "Acme", address: { country: "India", pincode: "12" } }),
  (error: { statusCode?: number; message?: string }) => error.statusCode === 400 && error.message === "Enter a valid PIN code for India.",
);
assert.equal(parseOnboardingRequest({ name: "Acme", address: { country: "India", pincode: "700001" } }).address?.pincode, "700001");
assert.equal(parseOnboardingRequest({ name: "Acme" }).address, undefined);
assert.equal(parseOnboardingRequest({ name: "Acme", address: { country: "Narnia", pincode: "x" } }).address?.pincode, "x");
console.log("onboarding address ok");

// Cities.
const wb = GeoService.getCities("IN", "WB");
assert.ok(wb.includes("Kolkata") && wb.length > 50, "West Bengal cities");
assert.deepEqual(wb, [...wb].sort((a, b) => a.localeCompare(b)));
assert.ok(!wb.includes("Mumbai"));
assert.ok(GeoService.getCities("India", "West Bengal").includes("Kolkata"));
assert.ok(GeoService.getCities("SG").length > 0, "whole country without a state");
assert.deepEqual(GeoService.getCities("IN", "Atlantis"), []);
assert.deepEqual(GeoService.getCities("XX"), []);
console.log("cities ok");

// Postal lookup with a stubbed provider.
const realFetch = globalThis.fetch;
let calls = 0;
globalThis.fetch = (async (url: string) => {
  calls++;
  if (String(url).includes("/pincode/700001")) {
    return new Response(JSON.stringify([{ Status: "Success", PostOffice: [{ State: "West Bengal", District: "Kolkata" }, { State: "West Bengal", District: "Kolkata" }] }]));
  }
  if (String(url).includes("/pincode/999999")) return new Response(JSON.stringify([{ Status: "Error", PostOffice: null }]));
  throw new Error("offline");
}) as typeof fetch;

const found = await GeoService.lookupPostalCode("IN", "700 001");
assert.deepEqual(found, { status: "found", source: "india_post", places: [{ district: "Kolkata", city: "Kolkata", state: "West Bengal", stateCode: "WB" }] });
await GeoService.lookupPostalCode("IN", "700001");
assert.equal(calls, 1, "cached");
assert.deepEqual(await GeoService.lookupPostalCode("IN", "999999"), { status: "not_found" });
assert.deepEqual(await GeoService.lookupPostalCode("IN", "110001"), { status: "unavailable" }); // provider down: never blocks
assert.deepEqual(await GeoService.lookupPostalCode("US", "94103"), { status: "unavailable" }); // no Google key
globalThis.fetch = realFetch;
console.log("postal lookup ok");
