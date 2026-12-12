import { Router } from "express";
import { EmailController } from "../controllers/email.controller.js";
import { AuthMiddleware } from "../middleware/auth.middleware.js";
import { requirePermission } from "../middleware/authorization.middleware.js";
import { accountGuard } from "../modules/integrations/middleware/account-guard.js";
import { EmailComposeController } from "../controllers/email-compose.controller.js";

// Writing to one person from a lead / contact page, or sending marketing email.
const CAN_SEND = ["leads.edit", "contacts.edit", "emailMarketing.send"];

export class EmailRouter {
  public router: Router;
  private emailController: EmailController;
  private compose: EmailComposeController;

  constructor() {
    this.router = Router();
    this.emailController = new EmailController();
    this.compose = new EmailComposeController();
    this.initializeRoutes();
  }

  private initializeRoutes(): void {
    this.router.post("/verify",
      AuthMiddleware.authenticate,
      this.emailController.verifyEmail.bind(this.emailController)
    );
    // 🚀 Start Email Campaign
    this.router.post(
      "/:accountId/campaigns/start",
      AuthMiddleware.authenticate,
      requirePermission("emailMarketing.send"),
      accountGuard("params"),
      this.emailController.startEmailCampaign.bind(this.emailController)
    );


    // Template Routes
    this.router.post(
      "/:accountId/template",
      AuthMiddleware.authenticate,
      requirePermission("emailMarketing.create"),
      accountGuard("params"),
      this.emailController.createTemplate.bind(this.emailController)
    );
    // this.router.post(
    //   "/:accountId/templates",
    //   AuthMiddleware.authenticate,
    //   this.emailController.createTemplate.bind(this.emailController)
    // );

    // Compose window. send-email had no permission or workspace check: any signed-in user
    // could send from any workspace.
    this.router.post("/:accountId/send-email", AuthMiddleware.authenticate, requirePermission(CAN_SEND), accountGuard("params"), this.compose.send);
    this.router.get("/:accountId/sender", AuthMiddleware.authenticate, requirePermission(CAN_SEND), accountGuard("params"), this.compose.senderInfo);
    this.router.post("/:accountId/attachments", AuthMiddleware.authenticate, requirePermission(CAN_SEND), accountGuard("params"), this.compose.attachmentUrl);
    this.router.post("/:accountId/ai/compose", AuthMiddleware.authenticate, requirePermission(CAN_SEND), accountGuard("params"), this.compose.ai);
    this.router.post("/:accountId/emails/:emailId/cancel", AuthMiddleware.authenticate, requirePermission(CAN_SEND), accountGuard("params"), this.compose.cancel);

  }

  public getRouter(): Router {
    return this.router;
  }
}
