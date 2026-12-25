import { Router } from "express";

import { publicPlanCards } from "../shared/billing/services/public-plans.service.js";
import { handleRouteError } from "../utils/asyncHandler.js";
import httpResponse from "../utils/http.response.js";

// GET /api/public/plans: plan cards for the marketing website (no sign-in). Same plans, order and
// features as the CRM pricing page; managed in the admin (Plans, Billing › Features).
export class PublicPlansRouter {
  public router = Router();

  constructor() {
    this.router.get("/", async (req, res, next) => {
      try {
        const doc = await publicPlanCards();
        res.setHeader("Cache-Control", "public, max-age=120, stale-while-revalidate=600");
        httpResponse(req, res, 200, "Plans", { doc });
      } catch (error) {
        handleRouteError("PublicPlansRouter.list", error, next, req);
      }
    });
  }

  public getRouter(): Router {
    return this.router;
  }
}
