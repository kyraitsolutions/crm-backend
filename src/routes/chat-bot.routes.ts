import { Router } from "express";
import { ChatBotController } from "../controllers/chat-bot.controller.js";

/**
 * Public chatbot routes for the website widget. Managing chatbots lives under
 * /account/:accountId/chatbot(s) with workspace and permission checks. The old signed-in routes
 * here (GET / PUT / DELETE /chatbot/:id, POST /chatbot/:accountId) had no workspace check and,
 * with no accountId in the URL, matched the first chatbot of any company: removed.
 */
export class ChatBotRouter {
  public router: Router;
  private chatBotController: ChatBotController;
  constructor() {
    this.router = Router();
    this.chatBotController = new ChatBotController();
    this.initializeRoutes();
  }
  private initializeRoutes(): void {
    // Widget: settings + published flow of one chatbot
    this.router.get(
      "/:accountId/:chatbotId/flow",
      this.chatBotController.getChatBotWithFlow.bind(this.chatBotController),
    );
  }

  public getRouter(): Router {
    return this.router;
  }
}
