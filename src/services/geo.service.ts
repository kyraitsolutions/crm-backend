import { readFileSync } from "fs";
import { createRequire } from "module";

import { ENV } from "../constants/env.constants.js";
import { countryIsoOf, stateIsoOf, statesOf } from "../utils/address.util.js";

// Address helpers for forms:
// - cities of a state (country-state-city data, kept on the server: 8 MB is too much
//   for the browser);
// - postal code lookup: which state/city a PIN or ZIP belongs to.
//   India: India Post (free, no key). Other countries: Google Geocoding when
//   GOOGLE_MAPS_API_KEY is set; otherwise "unavailable" and the app checks the format only.

const require = createRequire(import.meta.url);

// Rows are packed: [name, countryCode, stateCode, latitude, longitude].
type TCityRow = [name: string, countryCode: string, stateCode: string, ...rest: string[]];

let cityIndex: Map<string, string[]> | undefined;

/** "IN" → names, "IN:WB" → names. Built once; the raw rows are dropped after. */
const cities = () => {
  if (cityIndex) return cityIndex;
  const index = new Map<string, Set<string>>();
  const add = (k: string, name: string) => (index.get(k) ?? index.set(k, new Set()).get(k)!).add(name);
  // Read, not require(): require() would keep the whole parsed file cached (~50 MB).
  const rows = JSON.parse(readFileSync(require.resolve("country-state-city/lib/assets/city.json"), "utf8")) as TCityRow[];
  for (const [name, countryCode, stateCode] of rows) {
    add(countryCode, name);
    add(`${countryCode}:${stateCode}`, name);
  }
  cityIndex = new Map([...index].map(([k, names]) => [k, [...names].sort((a, b) => a.localeCompare(b))]));
  return cityIndex;
};

export type TPostalPlace = { city?: string; district?: string; state?: string; stateCode?: string };
export type TPostalLookup =
  | { status: "found"; source: "india_post" | "google"; places: TPostalPlace[] }
  | { status: "not_found" }
  | { status: "unavailable" };

const CACHE_LIMIT = 5000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const lookups = new Map<string, { at: number; value: TPostalLookup }>();

const remember = (k: string, value: TPostalLookup) => {
  if (value.status === "unavailable") return value; // retry later
  if (lookups.size >= CACHE_LIMIT) lookups.delete(lookups.keys().next().value!);
  lookups.set(k, { at: Date.now(), value });
  return value;
};

const getJson = async (url: string) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json() as Promise<unknown>;
};

const dedupe = (places: TPostalPlace[]) => {
  const seen = new Set<string>();
  return places.filter((p) => {
    const k = `${p.stateCode ?? p.state}|${p.city ?? p.district}`;
    return !seen.has(k) && seen.add(k);
  });
};

type TIndiaPost = { Status?: string; PostOffice?: { State?: string; District?: string; Block?: string }[] | null }[];

const indiaPost = async (code: string): Promise<TPostalLookup> => {
  const base = ENV.GEO.INDIA_POST_API_URL.replace(/\/+$/, "");
  const body = (await getJson(`${base}/pincode/${encodeURIComponent(code)}`)) as TIndiaPost;
  const offices = body?.[0]?.Status === "Success" ? (body[0].PostOffice ?? []) : [];
  if (!offices.length) return { status: "not_found" };
  return {
    status: "found",
    source: "india_post",
    places: dedupe(
      offices.map((o) => ({ district: o.District, city: o.District, state: o.State, stateCode: stateIsoOf("IN", o.State) })),
    ),
  };
};

type TGoogleGeocode = {
  status: string;
  results?: { address_components: { long_name: string; short_name: string; types: string[] }[] }[];
};

const google = async (countryIso: string, code: string): Promise<TPostalLookup> => {
  const params = new URLSearchParams({ components: `postal_code:${code}|country:${countryIso}`, key: ENV.GEO.GOOGLE_MAPS_API_KEY });
  const body = (await getJson(`https://maps.googleapis.com/maps/api/geocode/json?${params}`)) as TGoogleGeocode;
  if (body.status === "ZERO_RESULTS") return { status: "not_found" };
  if (body.status !== "OK" || !body.results?.length) return { status: "unavailable" }; // bad key, quota…
  return {
    status: "found",
    source: "google",
    places: dedupe(
      body.results.map(({ address_components: parts }) => {
        const part = (type: string) => parts.find((p) => p.types.includes(type));
        const state = part("administrative_area_level_1");
        return {
          city: (part("locality") ?? part("postal_town") ?? part("administrative_area_level_2"))?.long_name,
          district: part("administrative_area_level_2")?.long_name,
          state: state?.long_name,
          stateCode: stateIsoOf(countryIso, state?.short_name) ?? stateIsoOf(countryIso, state?.long_name),
        };
      }),
    ),
  };
};

export const GeoService = {
  /** City names of a state (or of the whole country without one). Unknown → []. */
  getCities(country: string, state?: string): string[] {
    const countryIso = countryIsoOf(country);
    if (!countryIso) return [];
    const stateIso = state ? stateIsoOf(countryIso, state) : undefined;
    if (state && !stateIso) return [];
    return cities().get(stateIso ? `${countryIso}:${stateIso}` : countryIso) ?? [];
  },

  hasStates: (countryIso: string) => statesOf(countryIso).length > 0,

  /** Never throws: provider down or not configured → "unavailable" (the app then checks the format only). */
  async lookupPostalCode(countryIso: string, code: string): Promise<TPostalLookup> {
    const clean = code.trim().toUpperCase().replace(/\s+/g, countryIso === "IN" ? "" : " ");
    const k = `${countryIso}:${clean}`;
    const hit = lookups.get(k);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
    try {
      if (countryIso === "IN") return remember(k, await indiaPost(clean));
      if (ENV.GEO.GOOGLE_MAPS_API_KEY) return remember(k, await google(countryIso, clean));
      return { status: "unavailable" };
    } catch {
      return { status: "unavailable" };
    }
  },
};
