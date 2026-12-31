import { NextFunction, Request, Response } from "express";

import redisClient from "../config/redis.js";
import { formService } from "../services/form.service.js";
import { handleRouteError } from "../utils/asyncHandler.js";
import { HttpError } from "../utils/http.error.js";
import httpResponse from "../utils/http.response.js";
import logger from "../utils/logger.js";
import { routeParam } from "../utils/route-param.js";

// Lead forms: builder routes under /account/:accountId (signed in, leadForms.* permissions)
// and the public form under /public/forms/:formId (no sign-in, rate limited).

const SUBMIT_LIMIT = 10; // per visitor and form
const SUBMIT_WINDOW_MS = 10 * 60_000;

export class FormController {
  private actor(req: Request) {
    const user = req.user;
    return { id: user?.id ? String(user.id) : null, organizationId: user?.organizationId };
  }

  getForms = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const docs = await formService.list(routeParam(req.params.accountId), this.actor(req));
      httpResponse(req, res, 200, "Forms fetched", { docs });
    } catch (error) {
      handleRouteError("FormController.getForms", error, next, req);
    }
  };

  getFormById = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await formService.get(routeParam(req.params.accountId), this.actor(req), routeParam(req.params.formId));
      httpResponse(req, res, 200, "Form fetched", { doc });
    } catch (error) {
      handleRouteError("FormController.getFormById", error, next, req);
    }
  };

  createForm = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await formService.create(routeParam(req.params.accountId), this.actor(req), req.body);
      httpResponse(req, res, 201, "Form created", { doc });
    } catch (error) {
      handleRouteError("FormController.createForm", error, next, req);
    }
  };

  updateFormById = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await formService.update(routeParam(req.params.accountId), this.actor(req), routeParam(req.params.formId), req.body);
      httpResponse(req, res, 200, "Form saved", { doc });
    } catch (error) {
      handleRouteError("FormController.updateFormById", error, next, req);
    }
  };

  deleteFormId = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await formService.remove(routeParam(req.params.accountId), this.actor(req), routeParam(req.params.formId));
      httpResponse(req, res, 200, "Form deleted", { doc });
    } catch (error) {
      handleRouteError("FormController.deleteFormId", error, next, req);
    }
  };

  // ── Public ──

  publicForm = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await formService.publicForm(routeParam(req.params.formId));
      res.setHeader("Cache-Control", "public, max-age=60");
      httpResponse(req, res, 200, "Form", { doc });
    } catch (error) {
      handleRouteError("FormController.publicForm", error, next, req);
    }
  };

  submit = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const formId = routeParam(req.params.formId);
      // Bots fill every input, including the hidden "website" one: pretend it worked.
      if (typeof req.body?.website === "string" && req.body.website.trim()) {
        httpResponse(req, res, 200, "Thanks", { doc: { successMessage: "Thanks! We'll be in touch soon." } });
        return;
      }
      const ip = req.ip || "unknown";
      let count = 0;
      try {
        count = await redisClient.incrementRateLimit(`leadform:submit:${formId}:${ip}`, SUBMIT_WINDOW_MS);
      } catch (error) {
        logger.warn("Lead form rate limit unavailable", { error: error instanceof Error ? error.message : String(error) });
      }
      if (count > SUBMIT_LIMIT) throw HttpError.tooManyRequests("Too many tries. Please wait a few minutes and try again.", undefined, "LEAD_FORM_RATE_LIMITED");
      const doc = await formService.submit(formId, req.body, { ip, userAgent: req.get("user-agent"), headers: req.headers });
      httpResponse(req, res, 201, "Thanks", { doc });
    } catch (error) {
      handleRouteError("FormController.submit", error, next, req);
    }
  };
}
