import { NextFunction, Request, Response } from "express";

import { handleRouteError } from "../../../utils/asyncHandler.js";
import { HttpError } from "../../../utils/http.error.js";
import httpResponse from "../../../utils/http.response.js";
import { MetaAdsBudgetService } from "./meta-ads-budget.service.js";
import { MetaAdsService } from "./meta-ads.service.js";

// /api/integration/meta/:accountId/ads/* (Channels › Facebook › Ads).
export class MetaAdsController {
  constructor(
    private service = new MetaAdsService(),
    private budget = new MetaAdsBudgetService(),
  ) {}

  private run =
    (name: string, message: string, work: (req: Request) => Promise<unknown>) =>
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        return httpResponse(req, res, 200, message, await work(req));
      } catch (error) {
        return handleRouteError(`MetaAdsController.${name}`, error, next, req);
      }
    };

  private account = (req: Request) => String(req.params.accountId);

  status = this.run("status", "Meta ads status", (req) => this.service.getStatus(this.account(req)));

  syncAdAccounts = this.run("syncAdAccounts", "Ad accounts refreshed", (req) => this.service.syncAdAccounts(this.account(req)));

  setActiveAdAccount = this.run("setActiveAdAccount", "Ad account selected", (req) =>
    this.service.setActiveAdAccount(this.account(req), req.body?.adAccountId),
  );

  adAccount = this.run("adAccount", "Ad account details", (req) => this.service.getAdAccount(this.account(req)));

  updateSpendCap = this.run("updateSpendCap", "Spending limit updated", (req) =>
    this.service.updateSpendCap(this.account(req), { id: req.user?.id ? String(req.user.id) : undefined, name: (req.user as any)?.name }, req.body),
  );

  overview = this.run("overview", "Meta ads overview", (req) => this.service.getOverview(this.account(req), { period: req.query.period }));

  alertSettings = this.run("alertSettings", "Budget alert settings", (req) => this.service.getAlertSettings(this.account(req)));

  updateAlertSettings = this.run("updateAlertSettings", "Budget alert settings saved", (req) =>
    this.service.updateAlertSettings(this.account(req), String(req.user?.organizationId ?? ""), req.user?.id ? String(req.user.id) : undefined, req.body),
  );

  /** "Check now" on Budget alerts: runs the hourly check for this workspace straight away. */
  checkNow = this.run("checkNow", "Budgets checked", async (req) => {
    const last = (await this.service.readAlertSettings(this.account(req))).lastCheckedAt;
    if (last && Date.now() - new Date(last).getTime() < 60_000) throw HttpError.badRequest("Budgets were checked less than a minute ago. Try again shortly.", undefined, "META_CHECK_COOLDOWN");
    const sent = await this.budget.checkAccount(this.account(req));
    return { doc: { sent, ...(await this.service.getAlertSettings(this.account(req))).doc } };
  });
}
