import { NextFunction, Request, Response } from "express";
import { handleRouteError } from "../../../../utils/asyncHandler.js";
import httpResponse from "../../../../utils/http.response.js";
import { RegisterPhoneNumberDto } from "../dtos/whatsapp.dto.js";
import { WhatsAppService } from "../services/whatsapp.service.js";
import { routeParam } from "../../../../utils/route-param.js";
import { whatsappOverviewService } from "../services/whatsapp-overview.service.js";

export class WhatsappAccountController {
  constructor(private service = new WhatsAppService()) {}

  registerPhoneNumber = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const registerPhoneNumberDtoPayload = new RegisterPhoneNumberDto({
        ...req.body,
        // The URL workspace (checked by accountGuard), never one from the body.
        accountId: routeParam(req.params.accountId),
      });

      const result = await this.service.registerPhoneNumber(
        registerPhoneNumberDtoPayload,
      );

      httpResponse(req, res, 200, "Phone number registered", {
        doc: result,
      });
    } catch (error) {
      handleRouteError(
        "WhatsappAccountController.registerPhoneNumber",
        error,
        next,
        req,
      );
    }
  };

  /** GET /whatsapp/account/:accountId/overview?days=7|30|90&tz=Asia/Kolkata */
  overview = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await whatsappOverviewService.overview(
        routeParam(req.params.accountId),
        { organizationId: req.user?.organizationId },
        { days: req.query.days, tz: req.query.tz, refresh: req.query.refresh },
      );
      httpResponse(req, res, 200, "WhatsApp overview", { doc: result });
    } catch (error) {
      handleRouteError("WhatsappAccountController.overview", error, next, req);
    }
  };

  /** POST /whatsapp/account/:accountId/webhook/subscribe: let messages reach Kyra again. */
  resubscribeWebhook = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await whatsappOverviewService.resubscribeWebhook(routeParam(req.params.accountId), { organizationId: req.user?.organizationId });
      httpResponse(req, res, 200, "Kyra is receiving WhatsApp messages again", { doc: result });
    } catch (error) {
      handleRouteError("WhatsappAccountController.resubscribeWebhook", error, next, req);
    }
  };

  syncContacts = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const result = await this.service.syncContacts(accountId);

      httpResponse(req, res, 200, "Contacts synced successfully", {
        doc: result,
      });
    } catch (error) {
      handleRouteError(
        "WhatsappAccountController.syncContacts",
        error,
        next,
        req,
      );
    }
  };
}
