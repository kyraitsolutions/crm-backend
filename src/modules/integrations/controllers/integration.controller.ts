import { NextFunction, Request, Response } from "express";

import { IntegrationProvider } from "../../../models/integration.model.js";
import { handleRouteError } from "../../../utils/asyncHandler.js";
import httpResponse from "../../../utils/http.response.js";
import { routeParam } from "../../../utils/route-param.js";
import { integrationHubService } from "../services/integration-hub.service.js";
import { IntegrationService } from "../services/integration.service.js";

export class IntegrationController {
  constructor(private service = new IntegrationService()) {}

  getIntegration = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await this.service.getIntegration({
        accountId: String(routeParam(req.params.accountId)),
        provider: routeParam(req.params.provider).toLowerCase() as IntegrationProvider,
      });
      httpResponse(req, res, 200, "Integration details", result);
    } catch (error) {
      handleRouteError("IntegrationController.getIntegration", error, next, req);
    }
  };

  overview = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await integrationHubService.overview(routeParam(req.params.accountId), { organizationId: req.user?.organizationId });
      httpResponse(req, res, 200, "Integrations", { doc });
    } catch (error) {
      handleRouteError("IntegrationController.overview", error, next, req);
    }
  };
}
