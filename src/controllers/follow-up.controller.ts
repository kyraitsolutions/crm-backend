import { NextFunction, Request, Response } from "express";

import { parseFollowUpCreate, parseFollowUpUpdate, type FollowUpEntity } from "../dtos/follow-up.dto.js";
import { followUpService } from "../services/follow-up.service.js";
import { handleRouteError } from "../utils/asyncHandler.js";
import httpResponse from "../utils/http.response.js";
import { routeParam } from "../utils/route-param.js";

/** Follow-ups on a lead or a chat, and the lead ↔ chat link. */
export class FollowUpController {
  private actor(req: Request) {
    const user = req.user;
    return { id: user?.id ? String(user.id) : null, organizationId: user?.organizationId };
  }

  private target(req: Request): { type: FollowUpEntity; id: string } {
    return req.params.leadId ? { type: "lead", id: routeParam(req.params.leadId) } : { type: "conversation", id: routeParam(req.params.conversationId) };
  }

  list = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { type, id } = this.target(req);
      const docs = await followUpService.list(routeParam(req.params.accountId), this.actor(req), type, id);
      httpResponse(req, res, 200, "Follow-ups fetched", { docs });
    } catch (err) {
      handleRouteError("FollowUpController.list", err, next, req);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { type, id } = this.target(req);
      const doc = await followUpService.create(routeParam(req.params.accountId), this.actor(req), type, id, parseFollowUpCreate(req.body));
      httpResponse(req, res, 201, "Follow-up added", { doc });
    } catch (err) {
      handleRouteError("FollowUpController.create", err, next, req);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await followUpService.update(routeParam(req.params.accountId), this.actor(req), routeParam(req.params.taskId), parseFollowUpUpdate(req.body));
      httpResponse(req, res, 200, "Follow-up updated", { doc });
    } catch (err) {
      handleRouteError("FollowUpController.update", err, next, req);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await followUpService.remove(routeParam(req.params.accountId), this.actor(req), routeParam(req.params.taskId));
      httpResponse(req, res, 200, "Follow-up removed", { doc });
    } catch (err) {
      handleRouteError("FollowUpController.remove", err, next, req);
    }
  };

  leadOfConversation = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await followUpService.leadOfConversation(routeParam(req.params.accountId), this.actor(req), routeParam(req.params.conversationId));
      httpResponse(req, res, 200, "Lead fetched", { doc });
    } catch (err) {
      handleRouteError("FollowUpController.leadOfConversation", err, next, req);
    }
  };

  conversationsOfLead = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const docs = await followUpService.conversationsOfLead(routeParam(req.params.accountId), this.actor(req), routeParam(req.params.leadId));
      httpResponse(req, res, 200, "Conversations fetched", { docs });
    } catch (err) {
      handleRouteError("FollowUpController.conversationsOfLead", err, next, req);
    }
  };
}
