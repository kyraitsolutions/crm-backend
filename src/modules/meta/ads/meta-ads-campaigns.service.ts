import { MetaAdsClient, CAMPAIGN_FIELDS } from "../../../providers/meta/meta-ads.client.js";
import { ActivityLogService } from "../../../services/activityLog.service.js";
import { HttpError } from "../../../utils/http.error.js";
import { parsePeriod } from "../../integrations/utils/meta-overview.utils.js";
import { MetaAdsService, type TAdsContext } from "./meta-ads.service.js";
import {
  budgetLeft,
  deliveryStatus,
  fillSpendDays,
  fromMinor,
  objectiveLabel,
  periodRanges,
  resultFor,
  reviewFeedback,
  statusesFor,
  sumInsights,
  targetingSummary,
  toMinor,
  type TAdsTotals,
} from "./meta-ads.utils.js";

// Channels › Facebook › Ads › Campaigns: the list with spend and results, one campaign with its
// ad sets and ads, and the changes clients make without opening Facebook (pause / resume, budget,
// name, archive). Every change is checked against the chosen ad account and logged.

export type TActor = { id?: string; name?: string };
type TLevel = "campaign" | "adset" | "ad";

export class MetaAdsCampaignsService {
  constructor(
    private client = new MetaAdsClient(),
    private ads = new MetaAdsService(),
    private activityLog = new ActivityLogService(),
  ) {}

  async list(accountId: string, query: { period?: unknown; status?: unknown; search?: unknown }) {
    const context = await this.ads.resolve(accountId);
    const adAccount = context.adAccount!;
    const days = parsePeriod(query.period);
    const range = periodRanges(days, new Date(), adAccount.timezoneName).current;
    const [campaigns, insights] = await Promise.all([
      this.client.getCampaigns(adAccount.id, context.accessToken, statusesFor(query.status)),
      this.client.getCampaignInsights(adAccount.id, context.accessToken, range),
    ]);
    const byCampaign = new Map(insights.map((row: any) => [String(row.campaign_id), sumInsights([row])]));
    const search = String(query.search ?? "").trim().toLowerCase();
    const rows = campaigns
      .filter((row: any) => !search || String(row.name ?? "").toLowerCase().includes(search))
      .map((row: any) => this.campaignRow(row, byCampaign.get(String(row.id)), adAccount.currency));
    rows.sort((a, b) => Number(b.status.tone === "live") - Number(a.status.tone === "live") || b.spend - a.spend || String(b.createdTime).localeCompare(String(a.createdTime)));
    return {
      doc: {
        period: days,
        range,
        currency: adAccount.currency,
        campaigns: rows,
        totals: sumInsights(insights),
      },
    };
  }

  async detail(accountId: string, campaignId: string, query: { period?: unknown }) {
    const context = await this.ads.resolve(accountId);
    const adAccount = context.adAccount!;
    const { level } = await this.assertInAccount(context, campaignId);
    if (level !== "campaign") throw HttpError.notFound("That isn't a campaign.");
    const campaign: any = await this.client.getObject(campaignId, context.accessToken, `${CAMPAIGN_FIELDS},special_ad_categories,bid_strategy`);
    const days = parsePeriod(query.period);
    const range = periodRanges(days, new Date(), adAccount.timezoneName).current;
    const currency = adAccount.currency;
    const [adSets, ads, daily, perAdSet, perAd] = await Promise.all([
      this.client.getCampaignAdSets(campaignId, context.accessToken),
      this.client.getCampaignAds(campaignId, context.accessToken),
      this.client.getCampaignBreakdown(campaignId, context.accessToken, "campaign", range, true),
      this.client.getCampaignBreakdown(campaignId, context.accessToken, "adset", range),
      this.client.getCampaignBreakdown(campaignId, context.accessToken, "ad", range),
    ]);
    const adSetInsights = new Map(perAdSet.map((row: any) => [String(row.adset_id), sumInsights([row])]));
    const adInsights = new Map(perAd.map((row: any) => [String(row.ad_id), sumInsights([row])]));
    const totals = sumInsights(daily);

    return {
      doc: {
        period: days,
        range,
        currency,
        campaign: {
          ...this.campaignRow(campaign, totals, currency),
          bidStrategy: campaign.bid_strategy ?? null,
          specialAdCategories: campaign.special_ad_categories ?? [],
        },
        totals,
        daily: fillSpendDays(daily, range.since, range.until),
        adSets: adSets.map((row: any) => {
          const t = adSetInsights.get(String(row.id));
          return {
            id: String(row.id),
            name: row.name ?? "Ad set",
            status: deliveryStatus(row.effective_status),
            isOn: row.status === "ACTIVE",
            budget: budgetLeft({
              dailyBudget: fromMinor(row.daily_budget, currency),
              lifetimeBudget: fromMinor(row.lifetime_budget, currency),
              budgetRemaining: fromMinor(row.budget_remaining, currency),
            }),
            optimization: row.optimization_goal ?? null,
            destination: row.destination_type ?? null,
            startTime: row.start_time ?? null,
            endTime: row.end_time ?? null,
            audience: targetingSummary(row.targeting),
            spend: t?.spend ?? 0,
            result: resultFor(campaign.objective, t ?? EMPTY),
            costPerResult: this.costPer(t, campaign.objective),
          };
        }),
        ads: ads.map((row: any) => {
          const t = adInsights.get(String(row.id));
          const creative = row.creative ?? {};
          const story = creative.object_story_spec ?? {};
          const link = story.link_data ?? story.video_data ?? {};
          return {
            id: String(row.id),
            name: row.name ?? "Ad",
            adSetId: row.adset_id ? String(row.adset_id) : null,
            status: deliveryStatus(row.effective_status),
            isOn: row.status === "ACTIVE",
            rejectedBecause: reviewFeedback(row.ad_review_feedback),
            thumbnail: creative.thumbnail_url || creative.image_url || link.picture || link.image_url || null,
            headline: creative.title || link.name || link.title || null,
            text: creative.body || link.message || null,
            callToAction: creative.call_to_action_type || link.call_to_action?.type || null,
            previewUrl: row.preview_shareable_link ?? null,
            spend: t?.spend ?? 0,
            result: resultFor(campaign.objective, t ?? EMPTY),
            costPerResult: this.costPer(t, campaign.objective),
            ctr: t?.ctr ?? null,
          };
        }),
      },
    };
  }

  /** Pause (metaAds.edit) or turn on (metaAds.send) a campaign, ad set or ad. */
  async setStatus(accountId: string, objectId: string, on: boolean, actor: TActor) {
    const context = await this.ads.resolve(accountId);
    const { object, level } = await this.assertInAccount(context, objectId);
    const next = on ? "ACTIVE" : "PAUSED";
    if (object.status !== next) await this.client.updateObject(objectId, context.accessToken, { status: next });
    await this.log(context, actor, `meta_ads.${level}.${on ? "activated" : "paused"}`, objectId, { status: object.status }, { status: next }, object.name);
    return { doc: { id: objectId, level, status: next, ...deliveryStatus(next) } };
  }

  /**
   * New daily or total budget for a campaign (campaign budget) or an ad set (its own budget).
   * The kind cannot change here (Meta refuses switching daily ↔ lifetime on a running object).
   */
  async setBudget(accountId: string, objectId: string, body: any, actor: TActor) {
    const context = await this.ads.resolve(accountId);
    const { level } = await this.assertInAccount(context, objectId);
    if (level === "ad") throw HttpError.badRequest("Ads don't have their own budget. Change it on the ad set or campaign.");
    const object: any = await this.client.getObject(objectId, context.accessToken, "id,name,daily_budget,lifetime_budget");
    const currency = context.adAccount!.currency;
    const amount = Number(body?.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw HttpError.badRequest("Enter a budget above zero.");
    const kind = object.daily_budget && Number(object.daily_budget) > 0 ? "daily" : object.lifetime_budget && Number(object.lifetime_budget) > 0 ? "lifetime" : null;
    if (!kind)
      throw HttpError.badRequest(level === "campaign" ? "This campaign's budget is set on its ad sets. Change it on an ad set." : "This ad set uses the campaign budget. Change it on the campaign.");
    const before = fromMinor(kind === "daily" ? object.daily_budget : object.lifetime_budget, currency);
    await this.client.updateObject(objectId, context.accessToken, { [kind === "daily" ? "daily_budget" : "lifetime_budget"]: toMinor(amount, currency) });
    await this.log(context, actor, `meta_ads.${level}.budget_changed`, objectId, { [`${kind}Budget`]: String(before) }, { [`${kind}Budget`]: String(amount) }, object.name);
    return { doc: { id: objectId, level, kind, amount } };
  }

  async rename(accountId: string, objectId: string, name: unknown, actor: TActor) {
    const value = String(name ?? "").trim();
    if (!value) throw HttpError.badRequest("Enter a name.");
    if (value.length > 200) throw HttpError.badRequest("Keep the name under 200 characters.");
    const context = await this.ads.resolve(accountId);
    const { object, level } = await this.assertInAccount(context, objectId);
    await this.client.updateObject(objectId, context.accessToken, { name: value });
    await this.log(context, actor, `meta_ads.${level}.renamed`, objectId, { name: object.name ?? "" }, { name: value }, value);
    return { doc: { id: objectId, level, name: value } };
  }

  /** Archive: stops delivery for good and moves it out of the list (Meta keeps its results). */
  async archive(accountId: string, objectId: string, actor: TActor) {
    const context = await this.ads.resolve(accountId);
    const { object, level } = await this.assertInAccount(context, objectId);
    await this.client.updateObject(objectId, context.accessToken, { status: "ARCHIVED" });
    await this.log(context, actor, `meta_ads.${level}.archived`, objectId, { status: object.status }, { status: "ARCHIVED" }, object.name);
    return { doc: { id: objectId, level, status: "ARCHIVED" } };
  }

  // ── helpers ─────────────────────────────────────────────────────────────────────────────

  private campaignRow(row: any, totals: TAdsTotals | undefined, currency: string | null) {
    return {
      id: String(row.id),
      name: row.name ?? "Campaign",
      objective: objectiveLabel(row.objective),
      objectiveCode: row.objective ?? null,
      status: deliveryStatus(row.effective_status),
      isOn: row.status === "ACTIVE",
      budget: budgetLeft({
        dailyBudget: fromMinor(row.daily_budget, currency),
        lifetimeBudget: fromMinor(row.lifetime_budget, currency),
        budgetRemaining: fromMinor(row.budget_remaining, currency),
      }),
      startTime: row.start_time ?? null,
      stopTime: row.stop_time ?? null,
      createdTime: row.created_time ?? null,
      spend: totals?.spend ?? 0,
      impressions: totals?.impressions ?? 0,
      clicks: totals?.clicks ?? 0,
      ctr: totals?.ctr ?? null,
      result: resultFor(row.objective, totals ?? EMPTY),
      costPerResult: this.costPer(totals, row.objective),
    };
  }

  private costPer(totals: TAdsTotals | undefined, objective: string | null | undefined) {
    if (!totals) return null;
    const result = resultFor(objective, totals).value;
    return result > 0 ? Math.round((totals.spend / result) * 100) / 100 : null;
  }

  /**
   * The object must belong to the chosen ad account (the token may reach other accounts); also
   * tells what it is, from Meta's metadata.type.
   */
  private async assertInAccount(context: TAdsContext, objectId: string): Promise<{ object: any; level: TLevel }> {
    if (!/^\d{5,25}$/.test(objectId)) throw HttpError.badRequest("Unknown campaign, ad set or ad.");
    const object: any = await this.client.getObject(objectId, context.accessToken, "id,name,status,account_id", true);
    const expected = context.adAccount!.accountId ?? context.adAccount!.id.replace(/^act_/, "");
    if (String(object?.account_id ?? "") !== String(expected)) throw HttpError.notFound("That campaign, ad set or ad isn't on the chosen ad account.");
    return { object, level: levelFromType(object?.metadata?.type) };
  }

  private async log(context: TAdsContext, actor: TActor, change: string, objectId: string, oldDoc: Record<string, string>, newDoc: Record<string, string>, name?: string) {
    await this.activityLog
      .logUpdate({
        accountId: context.accountId,
        organizationId: context.organizationId,
        entityType: "integration",
        entityId: context.integrationId as any,
        actor: { type: "user", ...(actor.id ? { id: actor.id } : {}), ...(actor.name ? { name: actor.name } : {}) },
        oldDoc,
        newDoc,
        metadata: { provider: "facebook", adAccountId: context.adAccount!.id, objectId, name: name ?? null, change },
      })
      .catch(() => undefined);
  }
}

const EMPTY = { leads: 0, messages: 0, linkClicks: 0, engagement: 0 };

/** Meta's metadata.type → our level ("adgroup" is Meta's old name for an ad). */
export function levelFromType(type: unknown): TLevel {
  if (type === "adgroup" || type === "ad") return "ad";
  if (type === "adset") return "adset";
  if (type === "campaign") return "campaign";
  throw HttpError.badRequest("That isn't a campaign, ad set or ad.");
}
