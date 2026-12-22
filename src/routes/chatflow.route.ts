import { Router } from "express";
import { ChatFlowController } from "../controllers/chatflow.controller.js";
import { AuthMiddleware } from "../middleware/index.js";
import { requirePermission } from "../middleware/authorization.middleware.js";

/** Chatflows (Automation › Chatflows and the flow editor). Every route is scoped to a workspace. */
export class ChatFlowRouter {
  public router: Router;
  private chatFlowController: ChatFlowController;
  constructor() {
    this.router = Router();
    this.chatFlowController = new ChatFlowController();
    this.initializeRoutes();
  }
  private initializeRoutes(): void {
    const c = this.chatFlowController;
    const auth = AuthMiddleware.authenticate;

    this.router.post("/:accountId/create", auth, requirePermission("chatbots.create"), c.createChatbotFlow.bind(c));
    this.router.post("/:accountId/generate", auth, requirePermission("chatbots.create"), c.generateChatFlow.bind(c));
    this.router.get("/:accountId", auth, requirePermission("chatbots.view"), c.getAllChatFlowByAccountId.bind(c));
    this.router.get("/:accountId/flow/:chatflowId", auth, requirePermission("chatbots.view"), c.getChatFlowById.bind(c));
    this.router.put("/:accountId/flow/:chatflowId", auth, requirePermission("chatbots.edit"), c.updateChatFlow.bind(c));
    this.router.delete("/:accountId/flow/:chatflowId", auth, requirePermission("chatbots.delete"), c.deleteChatFlowById.bind(c));
    this.router.post("/:accountId/flow/:chatflowId/duplicate", auth, requirePermission("chatbots.create"), c.duplicateChatFlow.bind(c));

    // Old addresses used by the current app: the flow's own workspace is looked up first, then checked.
    this.router.put("/:chatflowId", auth, c.resolveFlowAccount.bind(c), requirePermission("chatbots.edit"), c.updateChatFlow.bind(c));
    this.router.delete("/:chatflowId", auth, c.resolveFlowAccount.bind(c), requirePermission("chatbots.delete"), c.deleteChatFlowById.bind(c));
  }

  public getRouter(): Router {
    return this.router;
  }
}
