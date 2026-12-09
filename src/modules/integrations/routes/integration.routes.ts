import { Router } from "express";
import { IntegrationController } from "../controllers/integration.controller.js";
import { AuthMiddleware } from "../../../middleware/auth.middleware.js";
import { requirePermission } from "../../../middleware/authorization.middleware.js";
import { accountGuard } from "../middleware/account-guard.js";


export class IntegrationRouter {
  public router: Router;
  private integrationController = new IntegrationController();

  constructor() {
    this.router = Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    // Settings › Integrations: every integration's status, details and 30-day numbers.
    this.router.get(
      "/:accountId",
      AuthMiddleware.authenticate,
      requirePermission(["integrations.view", "whatsapp.view", "facebook.view", "instagram.view"]),
      accountGuard("params"),
      this.integrationController.overview,
    );
    this.router.get(
      "/:accountId/:provider",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      this.integrationController.getIntegration.bind(
        this.integrationController,
      ),
    );
  }

  public getRouter(): Router {
    return this.router;
  }
}
