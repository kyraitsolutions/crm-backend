import { NextFunction, Request, Response } from "express";

import { GeoService } from "../services/geo.service.js";
import { countryIsoOf, postalCodeProblem, stateIsoOf } from "../utils/address.util.js";
import { handleRouteError } from "../utils/asyncHandler.js";
import { HttpError } from "../utils/http.error.js";
import httpResponse from "../utils/http.response.js";

const one = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 100) : "");

// Postal lookups call outside services: 60 per user per minute.
const LOOKUPS_PER_MINUTE = 60;
const recent = new Map<string, number[]>();
const overLimit = (userId: string) => {
  const now = Date.now();
  const hits = (recent.get(userId) ?? []).filter((at) => now - at < 60_000);
  hits.push(now);
  recent.set(userId, hits);
  if (recent.size > 10_000) recent.clear();
  return hits.length > LOOKUPS_PER_MINUTE;
};

export class GeoController {
  /** GET /api/geo/cities?country=IN&state=WB → { docs: ["Kolkata", …] } */
  getCities = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const country = one(req.query.country);
      if (!countryIsoOf(country)) throw HttpError.badRequest("Choose a country.", { field: "country" }, "GEO_INVALID");
      const docs = GeoService.getCities(country, one(req.query.state) || undefined);
      // Static data: let browsers and CDNs keep it for a week.
      res.set("Cache-Control", "public, max-age=604800, immutable");
      httpResponse(req, res, 200, "Cities", { docs });
    } catch (error) {
      handleRouteError("GeoController.getCities", error, next, req);
    }
  };

  /**
   * GET /api/geo/postal-code?country=IN&code=700001[&state=WB]
   * → { valid, status, places, stateMatches? }. A wrong format is a 400 with the same
   * message the form shows; "unavailable" means the lookup couldn't run (don't block).
   */
  lookupPostalCode = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const countryIso = countryIsoOf(one(req.query.country));
      const code = one(req.query.code);
      if (!countryIso) throw HttpError.badRequest("Choose a country.", { field: "country" }, "GEO_INVALID");
      if (!code) throw HttpError.badRequest("Enter a postal code.", { field: "pincode" }, "GEO_INVALID");
      const problem = postalCodeProblem(code, countryIso);
      if (problem) throw HttpError.badRequest(problem, { field: "pincode", reason: "FORMAT" }, "INVALID_POSTAL_CODE");

      const userId = String((req.user as { id?: string } | undefined)?.id ?? req.ip);
      if (overLimit(userId)) throw new HttpError(429, "Too many lookups. Try again in a minute.", undefined, "RATE_LIMITED");

      const result = await GeoService.lookupPostalCode(countryIso, code);
      const stateIso = one(req.query.state) ? stateIsoOf(countryIso, one(req.query.state)) : undefined;
      const known = result.status === "found" ? result.places.filter((p) => p.stateCode) : [];
      // Only a definite "elsewhere" counts as a mismatch: unknown state names never block.
      const stateMatches = stateIso && known.length ? known.some((p) => p.stateCode === stateIso) : undefined;
      httpResponse(req, res, 200, "Postal code", {
        status: result.status,
        valid: result.status === "found" ? true : result.status === "not_found" ? false : null,
        places: result.status === "found" ? result.places : [],
        stateMatches,
      });
    } catch (error) {
      handleRouteError("GeoController.lookupPostalCode", error, next, req);
    }
  };
}
