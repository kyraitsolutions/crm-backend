import { NextFunction, Request, Response } from "express";

import { handleRouteError } from "../../../utils/asyncHandler.js";
import { HttpError } from "../../../utils/http.error.js";
import httpResponse from "../../../utils/http.response.js";
import { MetaAdsBudgetService } from "./meta-ads-budget.service.js";
import { MetaAdsCampaignsService } from "./meta-ads-campaigns.service.js";
import { MetaAdsCreateService } from "./meta-ads-create.service.js";
import { MetaAdsService } from "./meta-ads.service.js";

// /api/integration/meta/:accountId/ads/* (Channels › Facebook › Ads).
export class MetaAdsController {
  constructor(
    private service = new MetaAdsService(),
    private budget = new MetaAdsBudgetService(),
    private campaigns = new MetaAdsCampaignsService(),
    private creator = new MetaAdsCreateService(),
  ) {}

  private actor = (req: Request) => ({ id: req.user?.id ? String(req.user.id) : undefined, name: (req.user as any)?.name });
  private object = (req: Request) => String(req.params.objectId ?? "");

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

  // ── Campaigns ──
  listCampaigns = this.run("listCampaigns", "Campaigns", (req) =>
    this.campaigns.list(this.account(req), { period: req.query.period, status: req.query.status, search: req.query.search }),
  );

  campaignDetail = this.run("campaignDetail", "Campaign", (req) => this.campaigns.detail(this.account(req), String(req.params.campaignId), { period: req.query.period }));

  pause = this.run("pause", "Paused", (req) => this.campaigns.setStatus(this.account(req), this.object(req), false, this.actor(req)));

  activate = this.run("activate", "Turned on", (req) => this.campaigns.setStatus(this.account(req), this.object(req), true, this.actor(req)));

  setBudget = this.run("setBudget", "Budget updated", (req) => this.campaigns.setBudget(this.account(req), this.object(req), req.body, this.actor(req)));

  rename = this.run("rename", "Renamed", (req) => this.campaigns.rename(this.account(req), this.object(req), req.body?.name, this.actor(req)));

  archive = this.run("archive", "Archived", (req) => this.campaigns.archive(this.account(req), this.object(req), this.actor(req)));

  // ── Create ad ──
  createOptions = this.run("createOptions", "Create ad options", (req) => this.creator.options(this.account(req)));

  createLeadForms = this.run("createLeadForms", "Lead forms", (req) => this.creator.leadForms(this.account(req), String(req.query.pageId ?? "")));

  createPosts = this.run("createPosts", "Posts", (req) => this.creator.posts(this.account(req), String(req.query.pageId ?? "")));

  createSearch = this.run("createSearch", "Search", (req) => this.creator.search(this.account(req), req.query.kind, req.query.q));

  createImage = this.run("createImage", "Picture uploaded", (req) => this.creator.uploadImage(this.account(req), req.body));

  createEstimate = this.run("createEstimate", "Reach estimate", (req) => this.creator.estimate(this.account(req), req.body));

  createAd = this.run("createAd", "Ad created (paused)", (req) => this.creator.create(this.account(req), req.body, this.actor(req)));

  publish = this.run("publish", "Campaign published", (req) => this.creator.publish(this.account(req), String(req.params.campaignId), this.actor(req)));

  /** "Check now" on Budget alerts: runs the hourly check for this workspace straight away. */
  checkNow = this.run("checkNow", "Budgets checked", async (req) => {
    const last = (await this.service.readAlertSettings(this.account(req))).lastCheckedAt;
    if (last && Date.now() - new Date(last).getTime() < 60_000) throw HttpError.badRequest("Budgets were checked less than a minute ago. Try again shortly.", undefined, "META_CHECK_COOLDOWN");
    const sent = await this.budget.checkAccount(this.account(req));
    return { doc: { sent, ...(await this.service.getAlertSettings(this.account(req))).doc } };
  });
}
