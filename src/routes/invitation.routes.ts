import { NextFunction, Request, Response, Router } from "express";

import { invitationService } from "../services/invitation.service.js";
import httpResponse from "../utils/http.response.js";

// Public (no sign-in): the token from the invitation email is the proof. POST, so the token is
// never in a URL or an access log.
export class InvitationRouter {
  public router = Router();

  constructor() {
    this.router.post("/check", this.handle((req) => invitationService.check(req.body?.token), "Invitation found"));
    this.router.post("/accept", this.handle((req) => invitationService.accept(req.body?.token), "Invitation accepted"));
    this.router.post("/decline", this.handle((req) => invitationService.decline(req.body?.token), "Invitation declined"));
  }

  private handle(run: (req: Request) => Promise<unknown>, message: string) {
    return async (req: Request, res: Response, next: NextFunction) => {
      try {
        const doc = await run(req);
        httpResponse(req, res, 200, message, { doc });
      } catch (error) {
        next(error);
      }
    };
  }

  public getRouter(): Router {
    return this.router;
  }
}
