import { IntegrationProvider } from "../../../models/integration.model.js";
import { MetaClient } from "../../../providers/meta/meta.client.js";
import { MetaAdsClient } from "../../../providers/meta/meta-ads.client.js";
import { ActivityLogService } from "../../../services/activityLog.service.js";
import { HttpError } from "../../../utils/http.error.js";
import { IntegrationRepository } from "../../integrations/repositories/integration.repository.js";
import { getStoredFacebookPages } from "../../integrations/utils/meta-account.utils.js";
import { MetaAccountRepository } from "../account/repositories/meta-account.repository.js";
import { adSetBody, CALL_TO_ACTIONS, campaignBody, creativeBody, optimizationGoal, parseCreateInput, targetingSpec, type TCreateAdInput } from "./meta-ads-create.builders.js";
import type { TActor } from "./meta-ads-campaigns.service.js";
import { MetaAdsService } from "./meta-ads.service.js";
import { fromMinor } from "./meta-ads.utils.js";

// Channels › Facebook › Ads › Create ad. Everything the wizard needs (Pages, lead forms, posts,
// places, interests, picture upload, reach) and the create itself: campaign → ad set → creative →
// ad, all PAUSED. Publishing (turning all three on) is a separate call that needs metaAds.send.

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export class MetaAdsCreateService {
  constructor(
    private client = new MetaAdsClient(),
    private pageClient = new MetaClient(),
    private ads = new MetaAdsService(),
    private integrationRepo = new IntegrationRepository(),
    private metaRepo = new MetaAccountRepository(),
    private activityLog = new ActivityLogService(),
  ) {}

  private async pages(accountId: string) {
    const integration: any = await this.integrationRepo.findByAccountAndProvider(accountId, IntegrationProvider.FACEBOOK);
    const metaAccount: any = integration ? await this.metaRepo.findByIntegrationId(String(integration._id)) : null;
    return { pages: getStoredFacebookPages(metaAccount), activePageId: metaAccount?.activePageId ?? null };
  }

  private async page(accountId: string, pageId: string) {
    const { pages } = await this.pages(accountId);
    const page = pages.find((row) => row.id === pageId);
    if (!page?.accessToken) throw HttpError.notFound("That Facebook Page isn't on this connection. Reconnect Facebook and tick it.");
    return page;
  }

  /** Pages, the ad account's currency and smallest daily budget, and the buttons per ad type. */
  async options(accountId: string) {
    const context = await this.ads.resolve(accountId);
    const { pages, activePageId } = await this.pages(accountId);
    let minDailyBudget: number | null = null;
    try {
      const row: any = await this.client.getObject(context.adAccount!.id, context.accessToken, "min_daily_budget,currency");
      minDailyBudget = fromMinor(row?.min_daily_budget, row?.currency ?? context.adAccount!.currency);
    } catch {
      // Not essential: Meta checks the budget again on create.
    }
    return {
      doc: {
        adAccount: { id: context.adAccount!.id, name: context.adAccount!.name, currency: context.adAccount!.currency, timezoneName: context.adAccount!.timezoneName },
        minDailyBudget,
        canManage: context.grantedScopes.length ? context.grantedScopes.includes("ads_management") : true,
        pages: pages.map((page) => ({ id: page.id, name: page.name, picture: page.picture ?? null, instagram: page.instagram?.username ? { id: page.instagram.id, username: page.instagram.username } : null })),
        activePageId,
        callToActions: CALL_TO_ACTIONS,
      },
    };
  }

  /** The Page's lead forms (Lead ads step). */
  async leadForms(accountId: string, pageId: string) {
    const page = await this.page(accountId, pageId);
    const response = await this.pageClient.getLeadgenForms(page.id, page.accessToken as string, { limit: 50 });
    return {
      doc: {
        forms: (response.data ?? []).map((form: any) => ({ id: String(form.id), name: form.name ?? `Form ${form.id}`, status: form.status ?? null, leads: Number(form.leads_count ?? 0) })),
        warning: response.error?.message ? "Facebook didn't share this Page's lead forms. Reconnect and allow lead form access." : null,
      },
    };
  }

  /** The Page's recent posts (Boost a post step). */
  async posts(accountId: string, pageId: string) {
    const page = await this.page(accountId, pageId);
    const response = await this.pageClient.getPagePosts(page.id, page.accessToken as string, { limit: 24 });
    return {
      doc: {
        posts: (response.data ?? [])
          .filter((post: any) => post.is_published !== false)
          .map((post: any) => ({ id: String(post.id), message: post.message ?? post.story ?? "", picture: post.full_picture ?? null, createdTime: post.created_time ?? null, permalink: post.permalink_url ?? null })),
        warning: response.error?.message ? "Facebook didn't share this Page's posts. Reconnect and allow Page access." : null,
      },
    };
  }

  async search(accountId: string, kind: unknown, q: unknown) {
    const term = String(q ?? "").trim();
    if (term.length < 2) return { doc: { results: [] } };
    const type = kind === "interest" ? "interest" : "geo";
    const context = await this.ads.resolve(accountId);
    const rows = await this.client.searchTargeting(context.accessToken, type, term.slice(0, 60));
    return {
      doc: {
        results:
          type === "geo"
            ? rows
                .filter((row: any) => ["country", "region", "city"].includes(row.type))
                .map((row: any) => ({ key: String(row.key), type: row.type, name: row.name, detail: [row.region, row.country_name].filter(Boolean).join(", ") || null }))
            : rows.map((row: any) => ({ id: String(row.id), name: row.name, audience: Number(row.audience_size_upper_bound ?? row.audience_size ?? 0) || null, path: Array.isArray(row.path) ? row.path.join(" › ") : null })),
      },
    };
  }

  /** Picture for the ad: a data URL (JPG / PNG) up to 5 MB. */
  async uploadImage(accountId: string, body: any) {
    const match = /^data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=]+)$/.exec(String(body?.dataUrl ?? ""));
    if (!match) throw HttpError.badRequest("Choose a JPG or PNG picture.");
    const bytes = Math.floor((match[2].length * 3) / 4);
    if (bytes > MAX_IMAGE_BYTES) throw HttpError.badRequest("The picture is over 5 MB. Choose a smaller one.");
    const context = await this.ads.resolve(accountId);
    const name = String(body?.name ?? "kyra-ad").replace(/[^\w.-]+/g, "-").slice(0, 80) || "kyra-ad";
    return { doc: await this.client.uploadImage(context.adAccount!.id, context.accessToken, match[2], name) };
  }

  /** How many people the audience can reach, while the client builds it. */
  async estimate(accountId: string, body: any) {
    const context = await this.ads.resolve(accountId);
    let input: TCreateAdInput;
    try {
      input = parseCreateInput({ ...body, name: body?.name || "estimate", pageId: body?.pageId || "10000", budget: { kind: "daily", amount: 1 }, creative: { ...body?.creative, imageHash: "x", primaryText: "x", postId: "1_1", leadFormId: "10000", link: "https://example.com", channel: "whatsapp" } });
    } catch {
      return { doc: { reach: null } };
    }
    return { doc: { reach: await this.client.reachEstimate(context.adAccount!.id, context.accessToken, targetingSpec(input), optimizationGoal(input)) } };
  }

  /** Campaign → ad set → creative → ad, all paused. A failed step removes what was made. */
  async create(accountId: string, body: any, actor: TActor) {
    const input = parseCreateInput(body);
    const context = await this.ads.resolve(accountId);
    const adAccountId = context.adAccount!.id;
    const page = await this.page(accountId, input.pageId);
    const made: string[] = [];
    try {
      const campaign = await this.client.create(adAccountId, context.accessToken, "campaigns", campaignBody(input));
      made.push(campaign.id);
      const adSet = await this.client.create(adAccountId, context.accessToken, "adsets", adSetBody(input, campaign.id, context.adAccount!.currency));
      made.push(adSet.id);
      const creative = await this.client.create(adAccountId, context.accessToken, "adcreatives", creativeBody(input, page.instagram?.id ?? null));
      made.push(creative.id);
      const ad = await this.client.create(adAccountId, context.accessToken, "ads", { name: `${input.name} · ad`, adset_id: adSet.id, creative: JSON.stringify({ creative_id: creative.id }), status: "PAUSED" });
      made.push(ad.id);

      await this.activityLog
        .logCreate({
          accountId,
          organizationId: context.organizationId,
          entityType: "integration",
          entityId: context.integrationId as any,
          actor: { type: "user", ...(actor.id ? { id: actor.id } : {}), ...(actor.name ? { name: actor.name } : {}) },
          metadata: { provider: "facebook", change: "meta_ads.campaign.created", adAccountId, campaignId: campaign.id, name: input.name, type: input.type, budget: input.budget },
        })
        .catch(() => undefined);

      return { doc: { campaignId: campaign.id, adSetId: adSet.id, adId: ad.id, creativeId: creative.id, status: "PAUSED" } };
    } catch (error) {
      for (const id of made.reverse()) await this.client.remove(id, context.accessToken);
      throw error;
    }
  }

  /** Turns a new campaign, its ad sets and its ads on (spends money: metaAds.send). */
  async publish(accountId: string, campaignId: string, actor: TActor) {
    if (!/^\d{5,25}$/.test(campaignId)) throw HttpError.badRequest("Unknown campaign.");
    const context = await this.ads.resolve(accountId);
    const campaign: any = await this.client.getObject(campaignId, context.accessToken, "id,name,account_id", true);
    const expected = context.adAccount!.accountId ?? context.adAccount!.id.replace(/^act_/, "");
    if (campaign?.metadata?.type !== "campaign" || String(campaign.account_id) !== String(expected)) throw HttpError.notFound("That campaign isn't on the chosen ad account.");
    const [adSets, ads] = await Promise.all([this.client.getCampaignAdSets(campaignId, context.accessToken), this.client.getCampaignAds(campaignId, context.accessToken)]);
    // Ads and ad sets first, so nothing half-on starts spending before the rest is ready.
    for (const ad of ads.filter((row: any) => row.status === "PAUSED")) await this.client.updateObject(ad.id, context.accessToken, { status: "ACTIVE" });
    for (const adSet of adSets.filter((row: any) => row.status === "PAUSED")) await this.client.updateObject(adSet.id, context.accessToken, { status: "ACTIVE" });
    await this.client.updateObject(campaignId, context.accessToken, { status: "ACTIVE" });
    await this.activityLog
      .logUpdate({
        accountId,
        organizationId: context.organizationId,
        entityType: "integration",
        entityId: context.integrationId as any,
        actor: { type: "user", ...(actor.id ? { id: actor.id } : {}), ...(actor.name ? { name: actor.name } : {}) },
        oldDoc: { status: "PAUSED" },
        newDoc: { status: "ACTIVE" },
        metadata: { provider: "facebook", change: "meta_ads.campaign.published", adAccountId: context.adAccount!.id, campaignId, name: campaign.name ?? null },
      })
      .catch(() => undefined);
    return { doc: { campaignId, status: "ACTIVE" } };
  }
}
