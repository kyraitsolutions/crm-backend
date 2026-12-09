import { Router } from "express";

import { FormController } from "../controllers/form.controller.js";

// Public lead forms (website embeds and shared links): no sign-in.
export class PublicFormRouter {
  public router = Router();
  private controller = new FormController();

  constructor() {
    this.router.get("/:formId", this.controller.publicForm);
    this.router.post("/:formId/submit", this.controller.submit);
  }

  public getRouter(): Router {
    return this.router;
  }
}
