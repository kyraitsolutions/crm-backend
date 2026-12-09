// routes/conversation.route.ts

import { Router } from "express";
import { ConversationController } from "../controllers/conversations.controller.js";
import { AuthMiddleware } from "../middleware/auth.middleware.js";
import { requirePermission } from "../middleware/authorization.middleware.js";

export class ConversationRouter {
  private router: Router;
  private controller: ConversationController;

  constructor() {
    this.router = Router();
    this.controller = new ConversationController();

    this.initializeRoutes();
  }

  private initializeRoutes() {
    // INIT CONVERSATION
    this.router.post(
      "/init",
      this.controller.initConversation.bind(this.controller),
    );

    // GET SINGLE CONVERSATION
    // this.router.get(
    //   "/:conversationId",
    //   this.controller.getConversationById.bind(this.controller),
    // );

    // GET ALL CONVERSATIONS BY ACCOUNT ID (was public: anyone with an account id could
    // read its chats). The app now uses /account/:accountId/inbox/conversations.
    this.router.get(
      "/:accountId",
      AuthMiddleware.authenticate,
      requirePermission("liveChat.view"),
      this.controller.getConversationsByAccountId.bind(this.controller),
    );

    // GET VISITOR CONVERSATION
    this.router.get(
      "/visitor/:visitorId",
      this.controller.getConversationByVisitor.bind(this.controller),
    );

    this.router.post(
      "/:accountId/delete",
      AuthMiddleware.authenticate,
      requirePermission("liveChat.edit"),
      this.controller.deleteConversations.bind(this.controller),
    );

    this.router.patch(
      "/:accountId/:conversationId",
      AuthMiddleware.authenticate,
      requirePermission("liveChat.edit"),
      this.controller.updateConversationProfile.bind(this.controller),
    );
  }

  public getRouter() {
    return this.router;
  }
}
