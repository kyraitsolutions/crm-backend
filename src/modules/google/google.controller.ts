import type { NextFunction, Request, Response } from "express";

import { handleRouteError } from "../../utils/asyncHandler.js";
import httpResponse from "../../utils/http.response.js";
import { routeParam } from "../../utils/route-param.js";
import { googleLeadsService } from "./google-leads.service.js";
import { googleService, parseProducts } from "./google.service.js";

const account = (req: Request) => routeParam(req.params.accountId);
const userId = (req: Request) => String(req.user?.id ?? "");
const organizationId = (req: Request) => String(req.user?.organizationId ?? "");

/** Wraps a handler so every one reports errors the same way. */
const route =
  (name: string, fn: (req: Request, res: Response) => Promise<void>) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (error) {
      handleRouteError(`GoogleController.${name}`, error, next, req);
    }
  };

export class GoogleController {
  // ── Connection ──
  status = route("status", async (req, res) => {
    httpResponse(req, res, 200, "Google", { doc: await googleService.status(account(req)) });
  });

  connect = route("connect", async (req, res) => {
    const doc = await googleService.connectUrl(account(req), organizationId(req), userId(req), parseProducts(req.body?.products));
    httpResponse(req, res, 200, "Continue on Google", { doc });
  });

  disconnect = route("disconnect", async (req, res) => {
    httpResponse(req, res, 200, "Google disconnected", { doc: await googleService.disconnect(account(req)) });
  });

  /** Google's return after sign-in (public: the signed state says which workspace). */
  callback = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const pick = (value: unknown) => (typeof value === "string" ? value : undefined);
      const to = await googleService.handleCallback({ code: pick(req.query.code), state: pick(req.query.state), error: pick(req.query.error) });
      res.redirect(302, to);
    } catch (error) {
      handleRouteError("GoogleController.callback", error, next, req);
    }
  };

  // ── Google Ads lead forms ──
  leadForms = route("leadForms", async (req, res) => {
    httpResponse(req, res, 200, "Google Ads lead forms", { doc: await googleLeadsService.status(account(req), false) });
  });

  leadFormsKey = route("leadFormsKey", async (req, res) => {
    const doc = await googleLeadsService.status(account(req), true);
    httpResponse(req, res, 200, "Webhook key", { doc: { key: doc.key } });
  });

  rotateLeadFormsKey = route("rotateLeadFormsKey", async (req, res) => {
    httpResponse(req, res, 200, "New key ready", { doc: await googleLeadsService.rotateKey(account(req), organizationId(req), userId(req)) });
  });

  disableLeadForms = route("disableLeadForms", async (req, res) => {
    httpResponse(req, res, 200, "Google Ads leads turned off", { doc: await googleLeadsService.disable(account(req)) });
  });

  /** Google Ads posts each lead here (public: checked with the workspace's key). */
  receiveLead = route("receiveLead", async (req, res) => {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const doc = await googleLeadsService.receive(account(req), body);
    httpResponse(req, res, 200, "Lead received", { doc });
  });
}
