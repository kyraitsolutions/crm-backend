import { NextFunction, Request, Response } from "express";

import { AiComposeDto, AttachmentUploadDto, SendComposeEmailDto } from "../dtos/email-compose.dto.js";
import { emailComposeService } from "../services/email-compose.service.js";
import { handleRouteError } from "../utils/asyncHandler.js";
import httpResponse from "../utils/http.response.js";
import { routeParam } from "../utils/route-param.js";

const sender = (req: Request) => {
  const user = req.user as { id: string; name?: string; email?: string };
  return { id: String(user?.id ?? ""), name: user?.name, email: user?.email };
};

/** Compose window (lead / contact pages): send, attachments, AI, cancel a scheduled email. */
export class EmailComposeController {
  send = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const result = await emailComposeService.send(accountId, sender(req), new SendComposeEmailDto(req.body, accountId));
      httpResponse(req, res, 202, result.doc.scheduledAt ? "Email scheduled" : "Email queued", result);
    } catch (error) {
      handleRouteError("EmailComposeController", error, next, req);
    }
  };

  senderInfo = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await emailComposeService.sender(routeParam(req.params.accountId), sender(req));
      httpResponse(req, res, 200, "Sender", { doc });
    } catch (error) {
      handleRouteError("EmailComposeController", error, next, req);
    }
  };

  attachmentUrl = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await emailComposeService.attachmentUploadUrl(routeParam(req.params.accountId), new AttachmentUploadDto(req.body));
      httpResponse(req, res, 200, "Upload URL created", { doc: result });
    } catch (error) {
      handleRouteError("EmailComposeController", error, next, req);
    }
  };

  ai = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await emailComposeService.aiCompose(routeParam(req.params.accountId), sender(req), new AiComposeDto(req.body));
      httpResponse(req, res, 200, "Draft written", result);
    } catch (error) {
      handleRouteError("EmailComposeController", error, next, req);
    }
  };

  cancel = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await emailComposeService.cancelScheduled(routeParam(req.params.accountId), routeParam(req.params.emailId));
      httpResponse(req, res, 200, "Scheduled email cancelled", result);
    } catch (error) {
      handleRouteError("EmailComposeController", error, next, req);
    }
  };
}
