import { Request } from "express";
import type { IncomingHttpHeaders } from "http";

import { visitorGeoService } from "../services/visitor-geo.service.js";
import {
  EMPTY_GEO,
  buildLeadMeta,
  parseTrackingInput,
  sentByServer,
  visitorIp,
  visitorOf,
  type TLeadMeta,
  type TRequestFacts,
} from "./lead-tracking.util.js";

// A lead's `meta` from the request that brought it: who sent it (IP, browser), where they
// were (city, state, country), which page and campaign. See utils/lead-tracking.util.ts.

const one = (value: string | string[] | undefined, max = 500) => (Array.isArray(value) ? value[0] : value || "").slice(0, max);

/** The facts every request carries, from its headers. */
export const requestFacts = (headers: IncomingHttpHeaders, fallbackIp?: string): TRequestFacts => ({
  ip: visitorIp(headers as Record<string, unknown>, fallbackIp),
  userAgent: one(headers["user-agent"]),
  acceptLanguage: one(headers["accept-language"], 200),
  referer: one(headers.referer, 1000),
  origin: one(headers.origin, 300),
});

/**
 * `meta` for an outside lead. `input` is what the website sent about the visit (the request
 * body, or `{ tracking }`). The place is looked up unless `lookupGeo` is false.
 */
export const trackingMeta = async (
  facts: TRequestFacts,
  headers: IncomingHttpHeaders,
  input?: unknown,
  lookupGeo = true,
): Promise<TLeadMeta> => {
  const tracking = parseTrackingInput(input);
  const who = visitorOf(facts, tracking);
  const geo = lookupGeo
    ? await visitorGeoService.lookup(who.ip, headers as Record<string, unknown>, !sentByServer(facts.userAgent))
    : EMPTY_GEO;
  return buildLeadMeta(facts, tracking, geo);
};

export const getMetaData = async (req: Request, options: { input?: unknown; lookupGeo?: boolean } = {}) =>
  trackingMeta(requestFacts(req.headers, req.ip || req.socket.remoteAddress), req.headers, options.input, options.lookupGeo !== false);
