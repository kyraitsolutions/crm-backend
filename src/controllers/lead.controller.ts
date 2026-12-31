import { Request, Response, NextFunction } from "express";
import httpResponse from "../utils/http.response.js";
import { LeadService } from "../services/lead.service.js";
import { WebSocketServer } from "ws";
import { WEBSOCKET_EVENTS } from "../constants/wsEvent.constants.js"; 
import { AuthenticatedWebSocket } from "../types/websocket.type.js";
import { getMetaData, trackingMeta } from "../utils/request-meta.utils.js";
import { LeadDto } from "../dtos/lead.dto.js";
import { handleRouteError } from "../utils/asyncHandler.js";
import { buildRequestContext } from "../utils/request-context.utils.js";
import { buildPagination } from "../utils/paginationBuilder.js";
import { routeParam } from "../utils/route-param.js";
import { LeadListService } from "../services/lead-list.service.js";
import { buildLeadBulkUpdate } from "../dtos/lead-list.dto.js";
import { HttpError } from "../utils/http.error.js";
import { conversationService } from "../services/conversations.service.js";
import { emitToAccount } from "../config/wsServer/wsEmitter.js";
import { replyWindow } from "../dtos/inbox.dto.js";
import logger from "../utils/logger.js";

export class LeadController {
  private leadService: LeadService; 

  private leadListService = new LeadListService();

  constructor() {
    this.leadService = new LeadService();
  }

  getLeads = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const accountId = routeParam(req.params.accountId);
      const { query, docs, totalDocs, statusCounts, summary, followUpCounts } = await this.leadListService.list(accountId, req.body);
      httpResponse(req, res, 200, "Leads fetched successfully", {
        docs,
        pagination: {
          ...buildPagination({ page: query.page, limit: query.limit, totalDocs, docsCount: docs.length }),
          skip: query.skip,
        },
        ...(statusCounts ? { counts: { status: statusCounts, followUp: followUpCounts }, summary } : {}),
      });
    } catch (error) {
      handleRouteError("LeadController.getLeads", error, next, req);
    }
  };

  leadReport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const accountId = routeParam(req.params.accountId);
      const report = await this.leadListService.report(accountId, req.body);
      httpResponse(req, res, 200, "Lead report ready", { doc: report });
    } catch (error) {
      handleRouteError("LeadController.leadReport", error, next, req);
    }
  };

  exportLeads = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const accountId = routeParam(req.params.accountId);
      const { csv, count } = await this.leadListService.exportCsv(accountId, req.body);
      const day = new Date().toISOString().slice(0, 10);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="leads-${day}.csv"`);
      res.setHeader("X-Export-Count", String(count));
      res.setHeader("Cache-Control", "no-store");
      res.status(200).send(csv);
    } catch (error) {
      handleRouteError("LeadController.exportLeads", error, next, req);
    }
  };

  bulkUpdateLeads = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const accountId = routeParam(req.params.accountId);
      const input = buildLeadBulkUpdate(req.body);
      const result = await this.leadListService.bulkUpdate(accountId, input, req.user);
      const message = result.failed.length
        ? `${result.updated.length} updated, ${result.failed.length} could not be updated`
        : `${result.updated.length} lead${result.updated.length === 1 ? "" : "s"} updated`;
      httpResponse(req, res, 200, message, result);
    } catch (error) {
      handleRouteError("LeadController.bulkUpdateLeads", error, next, req);
    }
  };

  getLead = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const leadId = routeParam(req.params.leadId);
      const lead = await this.leadService.getLead(accountId, leadId);

      httpResponse(req, res, 200, "Lead fetched successfully", {
        doc: lead,
      });
    } catch (error) {
      handleRouteError("LeadController.getLead", error, next, req);
    }
  };

  createBulkLead = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const { leads, uniqueKey, mode } = req.body;
      const context = buildRequestContext(req, accountId);

      const result = await this.leadService.createBulkLead(
        context,
        leads,
        uniqueKey,
        mode,
      );

      httpResponse(req, res, 200, "Leads created successfully", {
        doc: result,
      });
    } catch (error) {
      handleRouteError("LeadController.createBulkLead", error, next, req);
    }
  };

  createLead = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      // A teammate adds this lead: the request's IP is theirs, not the lead's, so no place is
      // looked up (it used to put every hand-added lead at the office). Only what they typed.
      const { ip, userAgent, location } = await getMetaData(req, { lookupGeo: false });
      const leadData = req.body;
      const leadDto = new LeadDto(leadData);
      const typed = (value: unknown) => (typeof value === "string" ? value.trim() : "");

      const leadDataPayload = {
        ...leadDto,
        accountId: String(accountId),
        source: {
          ...leadDto.source,
          name: leadDto.source.name,
          url: leadDto.source.url,
        },
        meta: {
          ip,
          userAgent,
          location: {
            ...location,
            address: typed(leadData.address),
            country: typed(leadData.country),
            city: typed(leadData.city),
          },
        },
      };

      const result = await this.leadService.createLead(
        buildRequestContext(req, accountId),
        leadDataPayload,
      );
      httpResponse(req, res, 200, "Lead created successfully", result);
    } catch (error) {
      handleRouteError("LeadController.createLead", error, next, req);
    }
  };

  /**
   * A chat visitor's lead with its source details: IP and browser from the socket, the page
   * and campaign from the widget (`tracking`, see utils/lead-tracking.util.ts). The visitor
   * can't set `meta` themselves.
   */
  private async chatLead(ws: AuthenticatedWebSocket, data: any) {
    const { tracking, meta: _ignored, chatbotId, ...lead } = (data && typeof data === "object" ? data : {}) as Record<string, any>;
    const client = ws.client ?? { facts: { ip: "", userAgent: "" }, headers: {} };
    const meta = await trackingMeta(client.facts, client.headers, { tracking });
    const source = lead.source && typeof lead.source === "object" ? lead.source : {};
    return {
      ...lead,
      source: {
        ...source,
        name: "chatbot",
        ...(typeof (source.chatbotId || chatbotId) === "string" && { chatbotId: String(source.chatbotId || chatbotId).slice(0, 64) }),
        ...(meta.page.url && { url: meta.page.url }),
      },
      meta,
    } as never;
  }

  /** Once the chatbot has the visitor's name (or phone), the inbox shows it. Never fails the lead. */
  private async nameVisitorChat(ws: AuthenticatedWebSocket, lead: unknown) {
    const doc = lead as { accountId?: unknown; name?: unknown; phone?: unknown } | null;
    if (!ws.visitorId || !doc) return;
    const accountId = String(doc.accountId || "");
    try {
      const updated = await conversationService.fillVisitorContact(accountId, ws.visitorId, { name: doc.name, phone: doc.phone });
      if (!updated) return;
      const { _id, ...rest } = updated as typeof updated & { platform: string; customerWindowExpiresAt?: Date | null };
      emitToAccount(accountId, "CONVERSATION_UPDATED", {
        conversation: { ...rest, id: String(_id), window: replyWindow(rest.platform, rest.customerWindowExpiresAt) },
      });
    } catch (error) {
      logger.warn("Couldn't put the chat visitor's name on their conversation", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  createLeadWs = async (
    ws: AuthenticatedWebSocket,
    wss: WebSocketServer,
    data: any,
  ) => {
    try {
      const created = await this.leadService.createLeadWs(await this.chatLead(ws, data));
      await this.nameVisitorChat(ws, created);
    } catch (error) {
      handleRouteError("LeadController.createLeadWs", error, () => {
        wss.clients.forEach((client) => {
          if (client.readyState === ws.OPEN) {
            client.send(
              JSON.stringify({
                event: "error",
                data: error,
              }),
            );
          }
        });
      });
    }
    return null;
  };

  updateLead = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const leadId = routeParam(req.params.leadId);
      // An owner must be on this workspace's team.
      const assignee = (req.body as { assignedTo?: unknown } | undefined)?.assignedTo;
      if (assignee != null && assignee !== "") {
        if (typeof assignee !== "string" || !(await this.leadListService.isAssignable(accountId, assignee).catch(() => false))) {
          throw HttpError.badRequest("That person is not on this workspace's team.", { field: "assignedTo" }, "INVALID_ASSIGNEE");
        }
      }
      const result = await this.leadService.updateLead(
        accountId,
        leadId,
        req.body,
        req.user,
      );
      httpResponse(req, res, 200, "Lead updated successfully", result);
    } catch (error) {
      handleRouteError("LeadController.updateLead", error, next, req);
    }
  };

  updateLeadWs = async (
    ws: AuthenticatedWebSocket,
    wss: WebSocketServer,
    data: any,
  ) => {
    try {
      // Source details are set once, when the lead is created; a visitor can't rewrite them.
      const { meta: _meta, tracking: _tracking, ...changes } = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
      const lead = await this.leadService.updateLeadWs(changes as never);
      await this.leadService.notifyLeadUpdated(lead);
      await this.nameVisitorChat(ws, lead);

      wss.clients.forEach((client) => {
        if (client.readyState === ws.OPEN) {
          client.send(
            JSON.stringify({
              event: WEBSOCKET_EVENTS["Chatbot Lead Updated"],
              data: {
                lead: {
                  ...lead,
                },
              },
            }),
          );
        }
      });
    } catch (error) {
      handleRouteError("LeadController.updateLeadWs", error, () => {
        wss.clients.forEach((client) => {
          if (client.readyState === ws.OPEN) {
            client.send(
              JSON.stringify({
                event: "error",
                data: error,
              }),
            );
          }
        });
      });
    }
    return null;
  };

  getLeadSummary = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const accountId = routeParam(req.params.accountId);
      const leadId = routeParam(req.params.leadId);
      const leadSummary = await this.leadService.getLeadSummary(
        accountId,
        leadId,
      );

      httpResponse(req, res, 200, "Lead summary fetched successfully", {
        doc: leadSummary,
      });
    } catch (error) {
      handleRouteError("LeadController.getLeadSummary", error, next, req);
    }
  };
}
