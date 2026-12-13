import { Router } from "express";
import { AuthMiddleware } from "../middleware/auth.middleware.js";
import { ContactController } from "../controllers/contact.controller.js";
import { requirePermission } from "../middleware/authorization.middleware.js";
import { accountGuard } from "../modules/integrations/middleware/account-guard.js";

export class ContactRouter {
  public router: Router;
  private contactController: ContactController;
  constructor() {
    this.router = Router();
    this.contactController = new ContactController();
    this.initializeRoutes();
  }
  private initializeRoutes(): void {

    this.router.post(
      "/",
      AuthMiddleware.authenticate,
      // The workspace comes from the body: make sure it's in the caller's organisation.
      accountGuard("body"),
      requirePermission("contacts.view"),
      this.contactController.getContacts.bind(
        this.contactController,
      ),
    );
    this.router.post(
      "/create",
      AuthMiddleware.authenticate,
      accountGuard("body"),
      requirePermission("contacts.create"),
      this.contactController.createContact.bind(
        this.contactController,
      ),
    );
    this.router.put(
      "/update",
      AuthMiddleware.authenticate,
      accountGuard("body"),
      requirePermission("contacts.create"),
      this.contactController.updateContact.bind(
        this.contactController,
      ),
    );
    this.router.get(
      "/:accountId/:contactId/profile",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("contacts.view"),
      this.contactController.profile.bind(this.contactController),
    );
  }
  public getRouter(): Router {
    return this.router;
  }
}
