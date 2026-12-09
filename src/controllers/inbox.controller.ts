import { NextFunction, Request, Response } from "express";

import { parseInboxListQuery, parseInboxMessagesQuery, parseInboxNote, parseInboxUpdate } from "../dtos/inbox.dto.js";
import { inboxService } from "../services/inbox.service.js";
import { handleRouteError } from "../utils/asyncHandler.js";
import httpResponse from "../utils/http.response.js";
import { routeParam } from "../utils/route-param.js";

/** Inbox (Figma "N6"): conversations, a page of messages, notes, assign / status / block. */
export class InboxController {
  private actor(req: Request) {
    const user = req.user;
    return { id: user?.id ? String(user.id) : null, name: user?.name, email: user?.email, organizationId: user?.organizationId };
  }

  list = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await inboxService.list(routeParam(req.params.accountId), this.actor(req), parseInboxListQuery(req.query));
      httpResponse(req, res, 200, "Conversations fetched", result);
    } catch (err) {
      handleRouteError("InboxController.list", err, next, req);
    }
  };

  getOne = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await inboxService.getOne(routeParam(req.params.accountId), this.actor(req), routeParam(req.params.conversationId));
      httpResponse(req, res, 200, "Conversation fetched", { doc });
    } catch (err) {
      handleRouteError("InboxController.getOne", err, next, req);
    }
  };

  messages = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await inboxService.messages(routeParam(req.params.accountId), this.actor(req), routeParam(req.params.conversationId), parseInboxMessagesQuery(req.query));
      httpResponse(req, res, 200, "Messages fetched", result);
    } catch (err) {
      handleRouteError("InboxController.messages", err, next, req);
    }
  };

  markRead = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await inboxService.markRead(routeParam(req.params.accountId), this.actor(req), routeParam(req.params.conversationId));
      httpResponse(req, res, 200, "Marked as read", { doc });
    } catch (err) {
      handleRouteError("InboxController.markRead", err, next, req);
    }
  };

  addNote = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { text } = parseInboxNote(req.body);
      const doc = await inboxService.addNote(routeParam(req.params.accountId), this.actor(req), routeParam(req.params.conversationId), text);
      httpResponse(req, res, 201, "Note added", { doc });
    } catch (err) {
      handleRouteError("InboxController.addNote", err, next, req);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const doc = await inboxService.update(routeParam(req.params.accountId), this.actor(req), routeParam(req.params.conversationId), parseInboxUpdate(req.body));
      httpResponse(req, res, 200, "Conversation updated", { doc });
    } catch (err) {
      handleRouteError("InboxController.update", err, next, req);
    }
  };
}
