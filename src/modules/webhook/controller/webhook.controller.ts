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

  generateToken = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);

      const { response, msg } = await this.webhookService.createToken({
        accountId,
        organizationId: String(req.user?.organizationId || ""),
        createdBy: req.user?.id || "",
        name: req.body?.name,
        description: req.body?.description,
      });
      httpResponse(req, res, 201, msg, {
        doc: response,
      });
    } catch (error) {
      console.log(error);
      next(error);
    }
  };

  getToken = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const page = Math.max(Number(req.query.page) || 1, 1);
      const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);

      const response = await this.webhookService.listTokens({
        accountId,
        organizationId: String(req.user?.organizationId || ""),
        page,
        limit,
      });
      httpResponse(req, res, 200, "Token details fetched successfully", response);
    } catch (error) {
      console.log(error);
      next(error);
    }
  };

  deleteToken = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const tokenId = routeParam(req.params.tokenId);
      await this.webhookService.deleteToken({
        tokenId,
        accountId,
        organizationId: String(req.user?.organizationId || ""),
      });
      httpResponse(req, res, 200, "Webhook token deleted", { doc: { id: tokenId } });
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
      console.log(req.user);
      const accountId = routeParam(req.params.accountId);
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
        userId: String(req?.webhook?.organizationId),
        userName: String(req?.user?.name || ""),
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
