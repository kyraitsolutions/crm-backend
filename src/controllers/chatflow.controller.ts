import { NextFunction, Request, Response } from "express";
import { handleRouteError } from "../utils/asyncHandler.js";
import { chatflowService } from "../container.js";
import { chatFlowGenerateService } from "../modules/whatsapp/chatflow/services/chatflow-generate.service.js";
import httpResponse from "../utils/http.response.js";
import { routeParam } from "../utils/route-param.js";

export class ChatFlowController {
  /**
   * Old routes (`PUT|DELETE /chatflow/:chatflowId`) carry only the flow id. This runs before the
   * permission check: it finds the flow's workspace and puts it in `req.params.accountId`, so the
   * usual workspace + permission check applies (it used to match any company's flow).
   */
  async resolveFlowAccount(req: Request, _res: Response, next: NextFunction) {
    try {
      const accountId = await chatflowService.accountIdOf(routeParam(req.params.chatflowId));
      (req.params as Record<string, string>).accountId = accountId;
      next();
    } catch (error) {
      handleRouteError("ChatFlowController", error, next, req);
    }
  }

  async createChatbotFlow(req: Request, res: Response, next: NextFunction) {
    try {
      const doc = await chatflowService.createChatFlow(routeParam(req.params.accountId), req.body, req.user as any);
      return httpResponse(req, res, 201, doc.status === "published" ? "Chat flow published" : "Chat flow saved as draft", { doc });
    } catch (error) {
      handleRouteError("ChatFlowController", error, next, req);
      return;
    }
  }

  async getAllChatFlowByAccountId(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await chatflowService.getAllChatFlowByAccountId(routeParam(req.params.accountId), req.query as Record<string, unknown>);
      httpResponse(req, res, 200, "Chat flow fetched successfully", result);
    } catch (error) {
      handleRouteError("ChatFlowController", error, next, req);
    }
  }

  async getChatFlowById(req: Request, res: Response, next: NextFunction) {
    try {
      const doc = await chatflowService.getChatFlowById(routeParam(req.params.accountId), routeParam(req.params.chatflowId));
      httpResponse(req, res, 200, "Chat flow fetched successfully", { doc });
    } catch (error) {
      handleRouteError("ChatFlowController", error, next, req);
    }
  }

  async updateChatFlow(req: Request, res: Response, next: NextFunction) {
    try {
      const doc = await chatflowService.updateChatFlow(routeParam(req.params.accountId), routeParam(req.params.chatflowId), req.body, req.user as any);
      httpResponse(req, res, 200, "Chat flow updated successfully", { doc });
    } catch (error) {
      handleRouteError("ChatFlowController", error, next, req);
    }
  }

  async duplicateChatFlow(req: Request, res: Response, next: NextFunction) {
    try {
      const doc = await chatflowService.duplicateChatFlow(routeParam(req.params.accountId), routeParam(req.params.chatflowId), req.user as any);
      httpResponse(req, res, 201, "Chat flow copied", { doc });
    } catch (error) {
      handleRouteError("ChatFlowController", error, next, req);
    }
  }

  async generateChatFlow(req: Request, res: Response, next: NextFunction) {
    try {
      const generated = await chatFlowGenerateService.generate({ name: req.body?.name, prompt: req.body?.prompt });
      return httpResponse(req, res, 200, "Chat flow generated", { doc: generated });
    } catch (error) {
      handleRouteError("ChatFlowController", error, next, req);
      return;
    }
  }

  async deleteChatFlowById(req: Request, res: Response, next: NextFunction) {
    try {
      const doc = await chatflowService.deleteChatFlow(routeParam(req.params.accountId), routeParam(req.params.chatflowId), req.user as any);
      httpResponse(req, res, 200, "Chat flow deleted successfully", { doc });
    } catch (error) {
      handleRouteError("ChatFlowController", error, next, req);
    }
  }
}
