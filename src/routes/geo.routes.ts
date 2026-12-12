import { Router } from "express";

import { GeoController } from "../controllers/geo.controller.js";
import { AuthMiddleware } from "../middleware/auth.middleware.js";

// Address form helpers (onboarding, company details).
export class GeoRouter {
  public router: Router;
  private geoController = new GeoController();

  constructor() {
    this.router = Router();
    // Public, static, cached a week.
    this.router.get("/cities", this.geoController.getCities);
    // Calls India Post / Google: signed-in users only.
    this.router.get("/postal-code", AuthMiddleware.authenticate, this.geoController.lookupPostalCode);
  }

  public getRouter(): Router {
    return this.router;
  }
}
