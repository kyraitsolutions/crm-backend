import type { NextFunction, Request, Response } from "express";

import { handleRouteError } from "../../../../utils/asyncHandler.js";
import httpResponse from "../../../../utils/http.response.js";
import { buildRequestContext } from "../../../../utils/request-context.utils.js";
import { routeParam } from "../../../../utils/route-param.js";
import { whatsappCreditsService } from "../services/whatsapp-credits.service.js";

export class WhatsAppCreditsController {
  /** GET /whatsapp/account/:accountId/credits?days=7|30|90&tz=Asia/Kolkata&refresh=1 */
  overview = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await whatsappCreditsService.overview(
        routeParam(req.params.accountId),
        { organizationId: req.user?.organizationId },
        { days: req.query.days, tz: req.query.tz, refresh: req.query.refresh },
      );
      httpResponse(req, res, 200, "WhatsApp credits", { doc });
    } catch (error) {
      handleRouteError("WhatsAppCreditsController.overview", error, next, req);
    }
  };

  /** POST /whatsapp/account/:accountId/credits/entries { kind: "topup" | "balance", amount, at, note, currency } */
  addEntry = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const context = buildRequestContext(req, accountId);
      const doc = await whatsappCreditsService.addEntry(accountId, context, req.body ?? {});
      httpResponse(req, res, 201, doc.kind === "topup" ? "Top-up added" : "Balance updated", { doc });
    } catch (error) {
      handleRouteError("WhatsAppCreditsController.addEntry", error, next, req);
    }
  };

  /** DELETE /whatsapp/account/:accountId/credits/entries/:entryId */
  removeEntry = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await whatsappCreditsService.removeEntry(
        routeParam(req.params.accountId),
        { organizationId: req.user?.organizationId },
        routeParam(req.params.entryId),
      );
      httpResponse(req, res, 200, "Entry removed", { doc });
    } catch (error) {
      handleRouteError("WhatsAppCreditsController.removeEntry", error, next, req);
    }
  };
}
