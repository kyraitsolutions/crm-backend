import { NextFunction, Request, Response } from "express";
import { handleRouteError } from "../utils/asyncHandler.js";
import { ChatBotService } from "../services/chat-bot.service.js";
import { CreateChatBotDto, ResponseChatBotDto } from "../dtos/index.js";
import { isObjectId, parseChatbotCreate, parseChatbotUpdate } from "../dtos/chat-bot.schema.js";
import { HttpError } from "../utils/http.error.js";
import httpResponse from "../utils/http.response.js";
import { WebSocketServer, WebSocket } from "ws";
import { routeParam } from "../utils/route-param.js";

/** The chatbot id from the URL; a malformed id is a 404, like a missing one. */
function chatbotIdParam(req: Request) {
  const id = routeParam(req.params.chatbotId);
  if (!isObjectId(id)) throw HttpError.notFound("Chatbot not found", undefined, "CHATBOT_NOT_FOUND");
  return id;
}

export class ChatBotController {
  private chatBotService: ChatBotService;
  constructor() {
    this.chatBotService = new ChatBotService();
  }

  async getChatBotById(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const accountId = routeParam(req.params.accountId);
      const chatbotId = chatbotIdParam(req);
      const chatbot = await this.chatBotService.getChatBotById(
        accountId,
        chatbotId,
      );

      httpResponse(req, res, 200, "Chatbot details fetched successfully", {
        docs: chatbot,
      });
    } catch (error) {
      handleRouteError("ChatBotController", error, next, req);
    }
  }

  async getChatBots(req: Request, res: Response, next: NextFunction) {
    try {
      const accountId = routeParam(req.params.accountId);
      const query = {
        page: Math.max(1, Math.floor(Number(req.query.page)) || 1),
        limit: Math.min(100, Math.max(1, Math.floor(Number(req.query.limit)) || 50)),
        search: req.query.search?.toString(),
      };

      const result = await this.chatBotService.getChatBots(accountId, query);
      httpResponse(req, res, 200, "Chatbot fetched successfully", result);
    } catch (error) {
      handleRouteError("ChatBotController", error, next, req);
    }
  }

  async createChatBot(req: Request, res: Response, next: NextFunction) {
    try {
      const user = req.user as any;
      const accountId = routeParam(req.params.accountId);
      const chatBot = await this.chatBotService.createChatBot(
        user.id,
        accountId,
        new CreateChatBotDto(parseChatbotCreate(req.body) as any),
      );
      httpResponse(req, res, 201, "Chatbot Created successfully", {
        docs: chatBot,
      });
    } catch (error) {
      handleRouteError("ChatBotController", error, next, req);
    }
  }

  async getChatbotFlowById(req: Request, res: Response, next: NextFunction) {
    try {
      const accountId = routeParam(req.params.accountId);
      const chatbotId = chatbotIdParam(req);

      const chatbotFlow = await this.chatBotService.getChatBotFlowById(
        accountId,
        chatbotId,
      );

      httpResponse(req, res, 200, "Chatbot flow fetched successfully", {
        doc: chatbotFlow,
      });
    } catch (error) {
      handleRouteError("ChatBotController", error, next, req);
    }
  }

  async getChatBotWithFlow(req: Request, res: Response, next: NextFunction) {
    try {
      // Public: the website widget loads its settings and flow here (no sign-in).
      const accountId = routeParam(req.params.accountId);
      const chatbotId = routeParam(req.params.chatbotId);
      if (!isObjectId(accountId) || !isObjectId(chatbotId)) throw HttpError.notFound("Chatbot not found", undefined, "CHATBOT_NOT_FOUND");

      const chatBotsWithFlow = await this.chatBotService.getChatBotWithFlow(
        accountId,
        chatbotId,
      );

      httpResponse(req, res, 200, "Chatbot fetched successfully", {
        doc: chatBotsWithFlow,
      });
    } catch (error) {
      handleRouteError("ChatBotController", error, next, req);
    }
  }

  async updateChatBot(req: Request, res: Response, next: NextFunction) {
    try {
      const accountId = routeParam(req.params.accountId);
      const chatbotId = chatbotIdParam(req);
      const chatBot = await this.chatBotService.updateChatBot(
        accountId,
        chatbotId,
        parseChatbotUpdate(req.body),
        req.user as any,
      );
      httpResponse(req, res, 200, "Chatbot Updated successfully", {
        docs: new ResponseChatBotDto(chatBot),
      });
    } catch (error) {
      handleRouteError("ChatBotController", error, next, req);
    }
  }

  async deleteChatBot(req: Request, res: Response, next: NextFunction) {
    try {
      const accountId = routeParam(req.params.accountId);
      const chatbotId = chatbotIdParam(req);

      const result = await this.chatBotService.deleteChatBot(
        accountId,
        chatbotId,
        req.user as any,
      );
      httpResponse(req, res, 200, "Chatbot Deleted successfully", {
        status: result,
      });
    } catch (error) {
      handleRouteError("ChatBotController", error, next, req);
    }
  }

  // ws event handlers
  static async getAllChatBotMessages(
    data: any,
    ws: WebSocket,
    wss: WebSocketServer,
  ) {
    const messageArr = [];
    messageArr.push(data);
    const payload = {
      event: "chat:messages",
      data: messageArr,
    };

    wss.clients.forEach((client) => {
      if (client.readyState === ws.OPEN) {
        client.send(JSON.stringify(payload));
      }
    });
  }
}
