import { Router } from "express";
import { accountGuard } from "../middleware/account-guard.js";
import { AuthMiddleware } from "../../../middleware/auth.middleware.js";
import { requirePermission } from "../../../middleware/authorization.middleware.js";
import { MetaIntegrationController } from "../controllers/integration.meta.controller.js";
import { MetaAdsController } from "../../meta/ads/meta-ads.controller.js";

export class MetaIntegrationRouter {
  public router: Router;
  private controller = new MetaIntegrationController();
  private ads = new MetaAdsController();

  constructor() {
    this.router = Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    const metaView = ["facebook.view", "instagram.view"] as const;
    const metaEdit = ["facebook.edit", "instagram.edit"] as const;

    this.router.post(
      "/auth/connect",
      AuthMiddleware.authenticate,
      requirePermission([...metaEdit]),
      accountGuard("body"),
      this.controller.connect.bind(this.controller),
    );

    this.router.get(
      "/auth/callback",
      this.controller.callback.bind(this.controller),
    );

    this.router.post(
      "/auth/disconnect",
      AuthMiddleware.authenticate,
      requirePermission([...metaEdit]),
      accountGuard("body"),
      this.controller.disconnect.bind(this.controller),
    );

    this.router.get(
      "/:accountId/posts",
      AuthMiddleware.authenticate,
      requirePermission([...metaView]),
      this.controller.getPosts.bind(this.controller),
    );

    this.router.get(
      "/:accountId/lead-forms",
      AuthMiddleware.authenticate,
      requirePermission([...metaView]),
      this.controller.getLeadForms.bind(this.controller),
    );

    this.router.get(
      "/:accountId/leads",
      AuthMiddleware.authenticate,
      requirePermission([...metaView]),
      this.controller.getLeads.bind(this.controller),
    );

    this.router.get(
      "/:accountId/overview",
      AuthMiddleware.authenticate,
      requirePermission([...metaView]),
      this.controller.getOverview.bind(this.controller),
    );

    this.router.get(
      "/:accountId/insights",
      AuthMiddleware.authenticate,
      requirePermission([...metaView]),
      this.controller.getInsights.bind(this.controller),
    );

    // Posts › comments: reading needs view; replying, hiding and deleting act on Facebook (edit).
    this.router.get(
      "/:accountId/posts/:postId/comments",
      AuthMiddleware.authenticate,
      requirePermission([...metaView]),
      this.controller.getComments.bind(this.controller),
    );
    this.router.get(
      "/:accountId/comments/:commentId/replies",
      AuthMiddleware.authenticate,
      requirePermission([...metaView]),
      this.controller.getCommentReplies.bind(this.controller),
    );
    this.router.post(
      "/:accountId/comments/:commentId/reply",
      AuthMiddleware.authenticate,
      requirePermission([...metaEdit]),
      this.controller.replyToComment.bind(this.controller),
    );
    this.router.put(
      "/:accountId/comments/:commentId/hidden",
      AuthMiddleware.authenticate,
      requirePermission([...metaEdit]),
      this.controller.setCommentHidden.bind(this.controller),
    );
    this.router.delete(
      "/:accountId/comments/:commentId",
      AuthMiddleware.authenticate,
      requirePermission([...metaEdit]),
      this.controller.deleteComment.bind(this.controller),
    );

    // What Facebook granted the connected token (Page & connection › Permissions).
    this.router.get(
      "/:accountId/permissions",
      AuthMiddleware.authenticate,
      requirePermission([...metaView]),
      this.controller.getPermissions.bind(this.controller),
    );

    this.router.post(
      "/:accountId/active-page",
      AuthMiddleware.authenticate,
      requirePermission([...metaEdit]),
      this.controller.setActivePage.bind(this.controller),
    );

    // Channels › Facebook › Ads. metaAds.* is its own permission: ads spend the client's money.
    const auth = AuthMiddleware.authenticate;
    const adsView = requirePermission("metaAds.view");
    const adsEdit = requirePermission("metaAds.edit");
    this.router.get("/:accountId/ads/status", auth, adsView, this.ads.status);
    this.router.post("/:accountId/ads/accounts/sync", auth, adsEdit, this.ads.syncAdAccounts);
    this.router.post("/:accountId/ads/active-account", auth, adsEdit, this.ads.setActiveAdAccount);
    this.router.get("/:accountId/ads/account", auth, adsView, this.ads.adAccount);
    this.router.put("/:accountId/ads/account/spend-cap", auth, requirePermission("metaAds.send"), this.ads.updateSpendCap);
    this.router.get("/:accountId/ads/overview", auth, adsView, this.ads.overview);
    this.router.get("/:accountId/ads/alerts", auth, adsView, this.ads.alertSettings);
    this.router.put("/:accountId/ads/alerts", auth, adsEdit, this.ads.updateAlertSettings);
    this.router.post("/:accountId/ads/alerts/check", auth, adsEdit, this.ads.checkNow);

    // Campaigns, ad sets and ads (objectId is any of the three; checked against the ad account).
    // Turning on and budgets spend money (send); pausing, renaming and archiving only stop it (edit).
    const adsSend = requirePermission("metaAds.send");
    this.router.get("/:accountId/ads/campaigns", auth, adsView, this.ads.listCampaigns);
    this.router.get("/:accountId/ads/campaigns/:campaignId", auth, adsView, this.ads.campaignDetail);
    this.router.post("/:accountId/ads/objects/:objectId/pause", auth, adsEdit, this.ads.pause);
    this.router.post("/:accountId/ads/objects/:objectId/activate", auth, adsSend, this.ads.activate);
    this.router.put("/:accountId/ads/objects/:objectId/budget", auth, adsSend, this.ads.setBudget);
    this.router.put("/:accountId/ads/objects/:objectId/name", auth, adsEdit, this.ads.rename);
    this.router.post("/:accountId/ads/objects/:objectId/archive", auth, adsEdit, this.ads.archive);

    // Create ad: saved paused (metaAds.create); publishing turns it on and spends (metaAds.send).
    const adsCreate = requirePermission("metaAds.create");
    this.router.get("/:accountId/ads/create/options", auth, adsCreate, this.ads.createOptions);
    this.router.get("/:accountId/ads/create/lead-forms", auth, adsCreate, this.ads.createLeadForms);
    this.router.get("/:accountId/ads/create/posts", auth, adsCreate, this.ads.createPosts);
    this.router.get("/:accountId/ads/create/search", auth, adsCreate, this.ads.createSearch);
    this.router.post("/:accountId/ads/create/image", auth, adsCreate, this.ads.createImage);
    this.router.post("/:accountId/ads/create/estimate", auth, adsCreate, this.ads.createEstimate);
    this.router.post("/:accountId/ads/create", auth, adsCreate, this.ads.createAd);
    this.router.post("/:accountId/ads/campaigns/:campaignId/publish", auth, adsSend, this.ads.publish);
  }

  public getRouter(): Router {
    return this.router;
  }
}
