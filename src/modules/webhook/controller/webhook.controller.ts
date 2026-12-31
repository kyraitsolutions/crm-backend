import { Request, Response, NextFunction } from "express";
import { LeadService } from "../../../services/lead.service.js";
import { getMetaData } from "../../../utils/request-meta.utils.js";
import { LeadDto } from "../../../dtos/lead.dto.js";
import httpResponse from "../../../utils/http.response.js";
import { WebhookService } from "../service/webhook.service.js";
import { routeParam } from "../../../utils/route-param.js";
import { extraFields, safeCustomFields } from "../../../utils/lead-tracking.util.js";

/** Body keys that are lead fields; anything else a website sends is kept as a custom field. */
const LEAD_KEYS = new Set([
  "name", "full_name", "fullName", "first_name", "firstName", "last_name", "lastName",
  "email", "email_address", "emailAddress",
  "phone", "phoneNumber", "phone_number", "mobile", "mobileNumber", "mobile_number",
  "message", "description", "company", "title", "website",
  "address", "city", "state", "region", "country",
  "customFields", "tags", "source", "stage", "status", "assignedTo", "notes", "attachments",
  "accountId", "organizationId", "userId", "meta", "score", "scoreLevel", "isDeleted", "id", "_id",
]);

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

  /**
   * POST /webhook/:accountId/lead: a lead from a website or tool. Besides the lead fields it
   * records where the visitor came from (page, campaign, device, place: see
   * utils/lead-tracking.util.ts), and keeps any other field the website sent as a custom field.
   */
  createWebhookLead = async (req: Request, res: Response, next: NextFunction) => {
    try {
      // The token's own workspace (the middleware checked it matches the address).
      const accountId = String(req.webhook?.accountId);
      const body = (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}) as Record<string, any>;
      const meta = await getMetaData(req, { input: body });

      const text = (...keys: string[]) => {
        for (const key of keys) {
          const value = body[key];
          if ((typeof value === "string" && value.trim()) || typeof value === "number") return String(value).trim();
        }
        return "";
      };
      const name =
        text("name", "full_name", "fullName") ||
        [text("first_name", "firstName"), text("last_name", "lastName")].filter(Boolean).join(" ");
      const customFields = {
        ...extraFields(body, LEAD_KEYS),
        // A free-text "source" ("Google Ads", "webform:contact") is kept; the lead's source is "webhook".
        ...(typeof body.source === "string" && body.source.trim() ? { source: body.source.trim().slice(0, 200) } : {}),
        ...safeCustomFields(body.customFields),
      };

      const leadDto = new LeadDto({
        ...body,
        name,
        phone: text("phone", "phoneNumber", "phone_number", "mobile", "mobileNumber"),
        mobile: text("mobile", "mobileNumber", "mobile_number", "phone"),
        email: text("email", "email_address", "emailAddress"),
        customFields,
      });

      // An address the website typed in wins over the IP's place, but only when it sent one
      // (before, a missing city or country wiped the looked-up place).
      const typed = {
        ...(text("address") && { address: text("address") }),
        ...(text("city") && { city: text("city") }),
        ...(text("state", "region") && { region: text("state", "region") }),
        ...(text("country") && { country: text("country") }),
      };

      const leadDataPayload = {
        ...leadDto,
        accountId,
        source: {
          ...leadDto.source,
          name: "webhook" as const,
          url: meta.page.url || leadDto.source.url || "",
          webhookId: req.webhook?.webhookId ? String(req.webhook.webhookId) : "",
        },
        meta: { ...meta, location: { ...meta.location, ...typed } },
      };

      const context = {
        accountId,
        organizationId: String(req?.webhook?.organizationId),
        userId: String(req?.webhook?.createdBy || ""),
        userName: "Webhook",
      };

      const result = await this.leadService.createLead(context, leadDataPayload as never);
      httpResponse(req, res, 200, "Lead create successfully", result);
    } catch (error) {
      next(error);
    }
  };
}
