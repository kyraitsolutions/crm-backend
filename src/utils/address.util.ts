import { createRequire } from "module";
import { postcodeValidator, postcodeValidatorExistsForCountry } from "postcode-validator";

// Address rules shared by every endpoint that saves an address (onboarding, company
// details). The frontend applies the same rules (crm-frontend/src/utils/address.utils.ts).

const require = createRequire(import.meta.url);

type TCountryRow = { name: string; isoCode: string };
type TStateRow = { name: string; isoCode: string; countryCode: string };

let countries: TCountryRow[] | undefined;
let states: TStateRow[] | undefined;

// Plain JSON reads: the library's index also loads its 8 MB city list.
const countryRows = () => (countries ??= require("country-state-city/lib/assets/country.json") as TCountryRow[]);
const stateRows = () => (states ??= require("country-state-city/lib/assets/state.json") as TStateRow[]);

/** "India" / "IN" / "in" → "IN"; unknown → undefined. */
export const countryIsoOf = (value: string | undefined | null): string | undefined => {
  const raw = String(value ?? "").trim();
  if (!raw) return undefined;
  const upper = raw.toUpperCase();
  const lower = raw.toLowerCase();
  return countryRows().find((c) => c.isoCode === upper || c.name.toLowerCase() === lower)?.isoCode;
};

export const statesOf = (countryIso: string) => stateRows().filter((s) => s.countryCode === countryIso);

// Names differ between sources ("Orissa" / "Odisha", "Jammu & Kashmir").
const ALIASES: Record<string, string> = {
  orissa: "odisha",
  pondicherry: "puducherry",
  dadranagarhaveli: "dadraandnagarhavelianddamananddiu",
  damananddiu: "dadraandnagarhavelianddamananddiu",
  dadraandnagarhaveli: "dadraandnagarhavelianddamananddiu",
  nctofdelhi: "delhi",
  uttaranchal: "uttarakhand",
};
const key = (name: string) => {
  const k = name.toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
  return ALIASES[k] ?? k;
};

/** A state named by any source ("Jammu & Kashmir", "CA") → its ISO code in this country. */
export const stateIsoOf = (countryIso: string, name: string | undefined | null): string | undefined => {
  const raw = String(name ?? "").trim();
  if (!raw) return undefined;
  const list = statesOf(countryIso);
  return (list.find((s) => s.isoCode === raw.toUpperCase()) ?? list.find((s) => key(s.name) === key(raw)))?.isoCode;
};

/** How the country calls it: "PIN code", "ZIP code", "postcode", "postal code". */
export const postalCodeLabel = (countryIso?: string) =>
  countryIso === "IN" ? "PIN code" : countryIso === "US" ? "ZIP code" : ["GB", "AU", "NZ", "IE"].includes(countryIso ?? "") ? "postcode" : "postal code";

/** Countries without postal codes (UAE, Hong Kong, Qatar…): no check, field hidden in the app. */
export const usesPostalCodes = (countryIso: string) => postcodeValidatorExistsForCountry(countryIso);

/** `undefined` when fine (or not checkable); otherwise a message naming the country. */
export const postalCodeProblem = (code: string | undefined | null, countryIso: string | undefined): string | undefined => {
  const value = String(code ?? "").trim();
  if (!value || !countryIso || !usesPostalCodes(countryIso)) return undefined;
  // The library accepts India "060001"; PINs start with 1–9.
  const ok = countryIso === "IN" ? /^[1-9]\d{5}$/.test(value.replace(/\s/g, "")) : postcodeValidator(value, countryIso);
  if (ok) return undefined;
  const name = countryRows().find((c) => c.isoCode === countryIso)?.name ?? countryIso;
  return `Enter a valid ${postalCodeLabel(countryIso)} for ${name}.`;
};
