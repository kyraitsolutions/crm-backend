// analytics.controller.ts
import { Request, Response, NextFunction } from "express";
import { handleRouteError } from "../utils/asyncHandler.js";
import AnalyticsService from "../services/analytics.service.js";
import { dashboardService } from "../services/dashboard.service.js";
import { parseDashboardQuery } from "../dtos/dashboard.dto.js";
import httpResponse from "../utils/http.response.js";
import { routeParam } from "../utils/route-param.js";

export default class AnalyticsController {
  private analyticsService: AnalyticsService;

  constructor() {
    this.analyticsService = new AnalyticsService();
  }

  getOverviewDashboard = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const accountId = routeParam(req.params.accountId);
      await dashboardService.assertAccount(accountId, req.user?.organizationId);
      const dashboardFilters = {
        module: req.query.module as string,
        range: req.query.range as string,
        startDate: req.query.startDate as string,
        endDate: req.query.endDate as string,
      };

      const analytics = await this.analyticsService.getDashboardAnalytics({
        accountId,
        filters: dashboardFilters,
      });

      httpResponse(req, res, 200, "Analytics fetched", {
        doc: analytics,
      });
    } catch (err) {
      handleRouteError("AnalyticsController", err, next, req);
    }
  };

  /** Dashboard home (Figma N4): every card in one cached call. */
  getHome = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const query = parseDashboardQuery(req.query);
      const doc = await dashboardService.getHome(accountId, req.user?.organizationId, query);
      res.setHeader("Cache-Control", "private, max-age=30");
      httpResponse(req, res, 200, "Dashboard fetched", { doc });
    } catch (err) {
      handleRouteError("AnalyticsController", err, next, req);
    }
  };

  // getOverview = async (req: Request, res: Response, next: NextFunction) => {
  //   try {
  //     const user = req.user as any;
  //     const { accountId } = req.params;
  //     const query = req.query;

  //     const queryParams = {
  //       module: req.query.module,
  //       startDate: req.query.startDate,
  //       endDate: req.query.endDate,
  //     };

  //     const result = await this.analyticsService.getFullAnalytics(
  //       user,
  //       accountId,
  //       query,
  //     );
  //     httpResponse(req, res, 200, "Analytics fetched", {
  //       doc: result,
  //     });
  //   } catch (err) {
  //     handleRouteError("AnalyticsController", err, next, req);
  //   }
  // };

  getSearch = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const accountId = routeParam(req.params.accountId);
            const {query} = req.query; // you may accept range filters here
            await dashboardService.assertAccount(accountId, req.user?.organizationId);
            const result = await this.analyticsService.getSearch(accountId, query);
            // `doc` for the search window; `docs` kept for older clients.
            httpResponse(req, res, 200, "Global search result fetched", { doc: result, docs: result });
        } catch (err) {
            handleRouteError("AnalyticsController", err, next, req);
        }
    };
}
