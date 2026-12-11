import { Request, Response, NextFunction } from "express";
import { LeadService } from "../../../services/lead.service.js";
import { getMetaData } from "../../../utils/request-meta.utils.js";
import { LeadDto } from "../../../dtos/lead.dto.js";
import httpResponse from "../../../utils/http.response.js";
import { WebhookService } from "../service/webhook.service.js";
import { routeParam } from "../../../utils/route-param.js";

export class WebhookController {
  constructor(
    private leadService = new LeadService(),
    private webhookService = new WebhookService(),
  ) {}

  private scope(req: Request) {
    return { accountId: routeParam(req.params.accountId), organizationId: String(req.user?.organizationId || "") };
  }

  private user(req: Request) {
    return { id: String(req.user?.id || ""), email: req.user?.email };
  }

  listTokens = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await this.webhookService.listTokens(this.scope(req), this.user(req));
      httpResponse(req, res, 200, "Tokens fetched", result);
    } catch (error) {
      next(error);
    }
  };

  createToken = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await this.webhookService.createToken(this.scope(req), this.user(req), req.body);
      httpResponse(req, res, 201, "Token created", result);
    } catch (error) {
      next(error);
    }
  };

  updateToken = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await this.webhookService.updateToken(this.scope(req), routeParam(req.params.tokenId), req.body);
      httpResponse(req, res, 200, doc.isActive ? "Token is active" : "Token paused", { doc });
    } catch (error) {
      next(error);
    }
  };

  deleteToken = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await this.webhookService.deleteToken(this.scope(req), routeParam(req.params.tokenId));
      httpResponse(req, res, 200, "Token deleted", { doc });
    } catch (error) {
      next(error);
    }
  };

  sendRevealCode = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await this.webhookService.sendRevealCode(this.scope(req), this.user(req));
      httpResponse(req, res, 200, `We sent a code to ${doc.sentTo}`, { doc });
    } catch (error) {
      next(error);
    }
  };

  revealToken = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await this.webhookService.revealToken(this.scope(req), this.user(req), routeParam(req.params.tokenId), req.body);
      // The token is a secret: don't let any cache keep this response.
      res.setHeader("Cache-Control", "no-store");
      httpResponse(req, res, 200, "Token", { doc });
    } catch (error) {
      next(error);
    }
  };

  createWebhookLead = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      // The token's own workspace (the middleware checked it matches the address).
      const accountId = String(req.webhook?.accountId);
      const meta = await getMetaData(req);

      const leadData = {
        ...req.body,
        phone:
          req.body?.phone ||
          req.body?.phoneNumber ||
          req.body?.phone_number ||
          req.body?.mobile ||
          req.body?.mobileNumber,
        mobile:
          req.body?.mobile ||
          req.body?.mobileNumber ||
          req.body?.mobile_number ||
          req.body?.phone,
        email: req.body?.email || req.body?.email_address,
        name: req.body?.name || req.body?.full_name || req.body?.fullName,
      };
      const leadDto = new LeadDto(leadData);

      const leadDataPayload = {
        ...leadDto,
        accountId: String(accountId),
        source: {
          ...leadDto.source,
          name: "webhook" as const,
          url: leadDto.source.url || "https://www.google.com",
        },
        meta: {
          ...meta,
          location: {
            ...meta.location,
            address: leadData.address,
            country: leadData.country,
            city: leadData.city,
          },
        },
      };

      const context = {
        accountId: String(accountId),
        organizationId: String(req?.webhook?.organizationId),
        userId: String(req?.webhook?.createdBy || ""),
        userName: "Webhook",
      };

      const result = await this.leadService.createLead(
        context,
        leadDataPayload,
      );
      httpResponse(req, res, 200, "Lead create successfully", result);
    } catch (error) {
      next(error);
    }
  };
}
