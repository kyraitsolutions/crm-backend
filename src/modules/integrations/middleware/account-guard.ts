import { NextFunction, Request, Response } from "express";

import { dashboardService } from "../../../services/dashboard.service.js";

// Integration routes take the workspace from the URL (/:accountId) or the body ({ accountId }).
// requirePermission only looks at the URL (and lets owners through), so a body accountId was
// never checked: this makes sure it belongs to the signed-in user's organisation.
export const accountGuard = (from: "params" | "body") => async (req: Request, _res: Response, next: NextFunction) => {
  try {
    const accountId = String((from === "params" ? req.params.accountId : req.body?.accountId) ?? "");
    await dashboardService.assertAccount(accountId, req.user?.organizationId);
    next();
  } catch (error) {
    next(error);
  }
};
