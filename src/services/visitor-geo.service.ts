import axios from "axios";

import { EMPTY_GEO, isPublicIp, maskIp, type TGeo } from "../utils/lead-tracking.util.js";
import logger from "../utils/logger.js";

// The place a lead's visitor was in (city, state, country, time zone, internet provider),
// from their IP address. Used for every outside lead: lead forms, the chat widget, webhooks.
//
// 1. Headers a CDN adds for free, when the API sits behind one: CloudFront (an origin request
//    policy with the CloudFront-Viewer-* location headers) or Cloudflare ("Add visitor
//    location headers"). No outside call.
// 2. Otherwise ipapi.co (what the app already used): 1,000 lookups a day free, more with a key
//    (GEOIP_IPAPI_KEY). Capped at GEOIP_TIMEOUT_MS so a slow lookup never holds up a lead.
// Answers are cached in Redis for a week per network (the shortened IP; a failed lookup for 10 minutes), so repeat
// visitors and a burst of leads don't use up the daily allowance. GEOIP_LOOKUP=off turns step 2 off.
//
// Local testing: a request from this computer comes from localhost, which has no place. Set
// GEOIP_TEST_IP=auto (this computer's own internet connection) or GEOIP_TEST_IP=<an IP> to use
// instead of a local address. Ignored when NODE_ENV=production, so real leads are never given it.

const DAY = 86_400;
const CACHE_SECONDS = 7 * DAY;
const MISS_SECONDS = 10 * 60;

type Cache = { get(key: string): Promise<unknown>; set(key: string, value: never, ttl: number): Promise<void> };
type Fetcher = (ip: string) => Promise<Record<string, unknown>>;

const text = (value: unknown, max = 120) => (typeof value === "string" || typeof value === "number" ? String(value).trim().slice(0, max) : "");
const coord = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n !== 0 ? n : null;
};
/** Header values can be URL-encoded ("West%20Bengal") or, on CloudFront, Latin-1 bytes. */
const header = (headers: Record<string, unknown>, name: string) => {
  const raw = text(headers[name]);
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

let regionNames: Intl.DisplayNames | null | undefined;
const countryName = (code: string) => {
  if (!code || code === "XX" || code === "T1") return "";
  try {
    regionNames ??= new Intl.DisplayNames(["en"], { type: "region" });
    return regionNames.of(code) ?? code;
  } catch {
    regionNames = null;
    return code;
  }
};

const ipapi: Fetcher = async (ip) => {
  const key = process.env.GEOIP_IPAPI_KEY?.trim();
  const timeout = Math.min(Math.max(Number(process.env.GEOIP_TIMEOUT_MS) || 1500, 300), 5000);
  // No IP: ipapi answers for whoever is asking (GEOIP_TEST_IP=auto on a developer's computer).
  const { data } = await axios.get(ip ? `https://ipapi.co/${encodeURIComponent(ip)}/json/` : "https://ipapi.co/json/", {
    params: key ? { key } : undefined,
    timeout,
    validateStatus: (status) => status < 500,
  });
  return (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
};

export class VisitorGeoService {
  private cache?: Cache;
  private fetcher: Fetcher;
  private enabled: () => boolean;

  private testIp: () => string;

  constructor(deps: { cache?: Cache; fetch?: Fetcher; enabled?: () => boolean; testIp?: () => string } = {}) {
    this.cache = deps.cache;
    this.fetcher = deps.fetch ?? ipapi;
    this.enabled = deps.enabled ?? (() => (process.env.GEOIP_LOOKUP || "on").toLowerCase() !== "off");
    this.testIp =
      deps.testIp ?? (() => (process.env.NODE_ENV === "production" ? "" : (process.env.GEOIP_TEST_IP || "").trim().toLowerCase()));
  }

  private async store(): Promise<Cache | undefined> {
    if (this.cache) return this.cache;
    try {
      const { default: redis } = await import("../config/redis.js");
      this.cache = { get: (key) => redis.get(key), set: (key, value, ttl) => redis.set(key, value, ttl) };
    } catch {
      /* no Redis: look up every time */
    }
    return this.cache;
  }

  /** The place from CDN headers, when the request passed through CloudFront or Cloudflare. */
  fromHeaders(headers: Record<string, unknown>): TGeo | null {
    const cfCountry = header(headers, "cloudfront-viewer-country");
    if (cfCountry) {
      return {
        ...EMPTY_GEO,
        city: header(headers, "cloudfront-viewer-city"),
        region: header(headers, "cloudfront-viewer-country-region-name"),
        regionCode: header(headers, "cloudfront-viewer-country-region"),
        country: header(headers, "cloudfront-viewer-country-name") || countryName(cfCountry),
        countryCode: cfCountry.toUpperCase(),
        postalCode: header(headers, "cloudfront-viewer-postal-code"),
        timezone: header(headers, "cloudfront-viewer-time-zone"),
        lat: coord(header(headers, "cloudfront-viewer-latitude")),
        lng: coord(header(headers, "cloudfront-viewer-longitude")),
        source: "cdn",
      };
    }
    const city = header(headers, "cf-ipcity");
    const country = header(headers, "cf-ipcountry");
    // Cloudflare always sends cf-ipcountry; only the "visitor location headers" add the city.
    if (city && country) {
      return {
        ...EMPTY_GEO,
        city,
        region: header(headers, "cf-region"),
        regionCode: header(headers, "cf-region-code"),
        country: countryName(country.toUpperCase()),
        countryCode: country.toUpperCase(),
        postalCode: header(headers, "cf-postal-code"),
        timezone: header(headers, "cf-timezone"),
        lat: coord(header(headers, "cf-iplatitude")),
        lng: coord(header(headers, "cf-iplongitude")),
        source: "cdn",
      };
    }
    return null;
  }

  /**
   * Where `ip` is. CDN headers only describe the request's own sender, so they are used only
   * when `headersDescribeIp` (a browser posting from the page, not a server forwarding a visitor).
   * Never throws: no answer is an empty place.
   */
  async lookup(ip: string, headers: Record<string, unknown> = {}, headersDescribeIp = true): Promise<TGeo> {
    if (headersDescribeIp) {
      const cdn = this.fromHeaders(headers);
      if (cdn) return cdn;
    }
    // Local testing only (never in production): stand in for a local address.
    let self = false;
    if (!ip || !isPublicIp(ip)) {
      const test = this.testIp();
      if (test === "auto") self = true;
      else if (test && isPublicIp(test)) ip = test;
    }
    if ((!self && (!ip || !isPublicIp(ip))) || !this.enabled()) return EMPTY_GEO;
    if (self) ip = "";

    // Keyed by the shortened IP, so Redis never holds full visitor addresses; the addresses in
    // one network share a place anyway.
    const key = self ? "geoip:v2:self" : `geoip:v2:${maskIp(ip)}`;
    const cache = await this.store();
    try {
      const hit = (await cache?.get(key)) as (TGeo & { miss?: boolean }) | null | undefined;
      if (hit) return hit.miss ? EMPTY_GEO : hit;
    } catch {
      /* cache down: look it up */
    }

    let geo: TGeo | null = null;
    try {
      const data = await this.fetcher(ip);
      if (!data.error && (data.country_name || data.country)) {
        geo = {
          city: text(data.city),
          region: text(data.region),
          regionCode: text(data.region_code, 10),
          country: text(data.country_name) || countryName(text(data.country, 2).toUpperCase()),
          countryCode: text(data.country_code || data.country, 2).toUpperCase(),
          postalCode: text(data.postal, 20),
          timezone: text(data.timezone, 60),
          isp: text(data.org, 120),
          lat: coord(data.latitude),
          lng: coord(data.longitude),
          source: "ipapi",
        };
      } else if (data.error) {
        logger.warn("Visitor place lookup refused", { reason: text(data.reason, 80) || "unknown" });
      }
    } catch (error) {
      logger.warn("Visitor place lookup failed", { error: (error as Error)?.message });
    }

    try {
      await cache?.set(key, (geo ?? { miss: true }) as never, geo ? CACHE_SECONDS : MISS_SECONDS);
    } catch {
      /* not cached: fine */
    }
    return geo ?? EMPTY_GEO;
  }
}

export const visitorGeoService = new VisitorGeoService();
