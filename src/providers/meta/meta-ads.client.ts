// providers/meta/meta-ads.client.ts
// Meta Marketing API calls for Channels › Facebook › Ads. Uses the connected person's
// long-lived user token (ads_read / ads_management), not a Page token.

import axios, { AxiosInstance } from "axios";
import { config } from "../../config/index.js";
import { HttpError } from "../../utils/http.error.js";

export const AD_ACCOUNT_LIST_FIELDS = "id,account_id,name,currency,timezone_name,account_status,business{id,name}";

export const AD_ACCOUNT_FIELDS = [
  "id",
  "account_id",
  "name",
  "currency",
  "timezone_name",
  "account_status",
  "disable_reason",
  "amount_spent",
  "spend_cap",
  "balance",
  "is_prepay_account",
  "funding_source_details",
  "min_daily_budget",
  "business{id,name}",
  "created_time",
].join(",");

export const CAMPAIGN_FIELDS = [
  "id",
  "name",
  "objective",
  "status",
  "effective_status",
  "daily_budget",
  "lifetime_budget",
  "budget_remaining",
  "start_time",
  "stop_time",
  "created_time",
  "updated_time",
].join(",");

export const ADSET_FIELDS = [
  "id",
  "name",
  "campaign_id",
  "status",
  "effective_status",
  "daily_budget",
  "lifetime_budget",
  "budget_remaining",
  "optimization_goal",
  "billing_event",
  "destination_type",
  "start_time",
  "end_time",
  "targeting",
].join(",");

export const AD_FIELDS = [
  "id",
  "name",
  "adset_id",
  "campaign_id",
  "status",
  "effective_status",
  "created_time",
  "ad_review_feedback",
  "preview_shareable_link",
  "creative{id,name,title,body,thumbnail_url,image_url,call_to_action_type,object_story_spec,effective_object_story_id}",
].join(",");

export const ADSET_BUDGET_FIELDS = "id,name,campaign_id,effective_status,daily_budget,lifetime_budget,budget_remaining";

const INSIGHT_FIELDS = "spend,impressions,reach,clicks,actions";

type TGraphParams = Record<string, string | number | boolean | undefined>;

/** Meta errors in words a client understands; `code` lets the dashboard show the right fix. */
export function toAdsHttpError(error: any): HttpError {
  const graph = error?.response?.data?.error;
  if (!graph) return HttpError.badRequest(error?.message || "Meta did not answer. Try again in a minute.", undefined, "META_UNREACHABLE");
  const code = Number(graph.code);
  const message = String(graph.error_user_msg || graph.message || "Meta refused the request");
  if (code === 190) return HttpError.badRequest("The Facebook connection has expired. Reconnect Facebook to keep managing ads.", graph, "META_TOKEN_EXPIRED");
  if (code === 200 || code === 10 || /ads_management|ads_read|permission/i.test(message))
    return HttpError.forbidden("Facebook has not allowed Kyra to manage ads yet. Reconnect Facebook and allow ad account access.", graph, "META_ADS_PERMISSION");
  if (code === 17 || code === 4 || code === 613 || code === 80004)
    return HttpError.badRequest("Meta is limiting requests for this ad account. Try again in a few minutes.", graph, "META_RATE_LIMIT");
  return HttpError.badRequest(message, graph, "META_ERROR");
}

export class MetaAdsClient {
  private readonly graphApi: AxiosInstance;

  constructor() {
    this.graphApi = axios.create({
      baseURL: `${config.meta.GRAPH_BASE_URL}/${config.meta.GRAPH_VERSION}`,
      timeout: 30000,
    });
  }

  private async post<T = any>(path: string, accessToken: string, body: TGraphParams = {}): Promise<T> {
    try {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(body)) if (value !== undefined) params.set(key, String(value));
      params.set("access_token", accessToken);
      const { data } = await this.graphApi.post(path, params);
      return data;
    } catch (error) {
      throw toAdsHttpError(error);
    }
  }

  private async get<T = any>(path: string, accessToken: string, params: TGraphParams = {}): Promise<T> {
    try {
      const { data } = await this.graphApi.get(path, { params: { ...params, access_token: accessToken } });
      return data;
    } catch (error) {
      throw toAdsHttpError(error);
    }
  }

  /** Follows `paging.next` up to `max` rows (ad accounts and campaigns are small lists). */
  private async getAll<T = any>(path: string, accessToken: string, params: TGraphParams, max = 500): Promise<T[]> {
    const rows: T[] = [];
    let after: string | undefined;
    do {
      const page: any = await this.get(path, accessToken, { limit: 100, ...params, ...(after ? { after } : {}) });
      rows.push(...(page?.data ?? []));
      after = page?.paging?.next ? page?.paging?.cursors?.after : undefined;
    } while (after && rows.length < max);
    return rows.slice(0, max);
  }

  /** Ad accounts the person can use (their own and their businesses'). */
  getAdAccounts(accessToken: string) {
    return this.getAll("/me/adaccounts", accessToken, { fields: AD_ACCOUNT_LIST_FIELDS }, 200);
  }

  getAdAccount(adAccountId: string, accessToken: string) {
    return this.get(`/${adAccountId}`, accessToken, { fields: AD_ACCOUNT_FIELDS });
  }

  /**
   * Sets the ad account's spending limit, or removes it (null). Unlike the figures Meta reads back
   * (minor units), this value is in the currency's basic unit (rupees, dollars).
   */
  updateSpendCap(adAccountId: string, accessToken: string, spendCap: number | null) {
    return this.post(adAccountId.startsWith("act_") ? `/${adAccountId}` : `/act_${adAccountId}`, accessToken, spendCap === null ? { spend_cap_action: "delete" } : { spend_cap: spendCap });
  }

  /** Account-level insights for a date range; `daily` splits it by day. */
  async getAccountInsights(adAccountId: string, accessToken: string, range: { since: string; until: string }, daily = false) {
    const data: any = await this.get(`/${adAccountId}/insights`, accessToken, {
      fields: INSIGHT_FIELDS,
      level: "account",
      time_range: JSON.stringify(range),
      ...(daily ? { time_increment: 1 } : {}),
      limit: 100,
    });
    return data?.data ?? [];
  }

  /** One row per campaign for the range (only campaigns with delivery appear). */
  async getCampaignInsights(adAccountId: string, accessToken: string, range: { since: string; until: string }) {
    return this.getAll(`/${adAccountId}/insights`, accessToken, {
      fields: `campaign_id,campaign_name,${INSIGHT_FIELDS}`,
      level: "campaign",
      time_range: JSON.stringify(range),
    });
  }

  getCampaigns(adAccountId: string, accessToken: string, statuses?: string[]) {
    return this.getAll(`/${adAccountId}/campaigns`, accessToken, {
      fields: CAMPAIGN_FIELDS,
      ...(statuses?.length ? { effective_status: JSON.stringify(statuses) } : {}),
    });
  }

  /** `withType` adds Meta's metadata.type: "campaign", "adset" or "adgroup" (an ad). */
  getObject(objectId: string, accessToken: string, fields: string, withType = false) {
    return this.get(`/${objectId}`, accessToken, { fields, ...(withType ? { metadata: 1 } : {}) });
  }

  /** Changes a campaign, ad set or ad (status, name, budgets). Budgets are in minor units. */
  updateObject(objectId: string, accessToken: string, body: TGraphParams) {
    return this.post(`/${objectId}`, accessToken, body);
  }

  getCampaignAdSets(campaignId: string, accessToken: string) {
    return this.getAll(`/${campaignId}/adsets`, accessToken, { fields: ADSET_FIELDS }, 200);
  }

  getCampaignAds(campaignId: string, accessToken: string) {
    return this.getAll(`/${campaignId}/ads`, accessToken, { fields: AD_FIELDS }, 200);
  }

  /** Insights inside one campaign, per ad set or per ad, for the range. */
  getCampaignBreakdown(campaignId: string, accessToken: string, level: "campaign" | "adset" | "ad", range: { since: string; until: string }, daily = false) {
    return this.getAll(`/${campaignId}/insights`, accessToken, {
      fields: `${level === "adset" ? "adset_id," : level === "ad" ? "ad_id," : ""}${INSIGHT_FIELDS}`,
      level,
      time_range: JSON.stringify(range),
      ...(daily ? { time_increment: 1 } : {}),
    });
  }

  /** Creates a campaign / ad set / creative / ad under the ad account (`edge`: campaigns, adsets, adcreatives, ads). */
  create(adAccountId: string, accessToken: string, edge: "campaigns" | "adsets" | "adcreatives" | "ads", body: TGraphParams) {
    return this.post<{ id: string }>(`/${adAccountId}/${edge}`, accessToken, body);
  }

  /** Removes an object made by an unfinished create (best effort). */
  async remove(objectId: string, accessToken: string) {
    try {
      await this.graphApi.delete(`/${objectId}`, { params: { access_token: accessToken } });
    } catch {
      // Left behind paused; nothing spends.
    }
  }

  /** Uploads an image (base64) to the ad account's library; returns its hash and URL. */
  async uploadImage(adAccountId: string, accessToken: string, base64: string, name: string) {
    const data: any = await this.post(`/${adAccountId}/adimages`, accessToken, { bytes: base64, name });
    const image: any = Object.values(data?.images ?? {})[0];
    if (!image?.hash) throw HttpError.badRequest("Meta didn't accept the picture. Try a JPG or PNG under 5 MB.");
    return { hash: String(image.hash), url: image.url ? String(image.url) : null };
  }

  /** Places (countries, regions, cities) and interests for targeting. */
  async searchTargeting(accessToken: string, kind: "geo" | "interest", q: string) {
    const params: TGraphParams =
      kind === "geo"
        ? { type: "adgeolocation", q, location_types: JSON.stringify(["country", "region", "city"]), limit: 12 }
        : { type: "adinterest", q, limit: 12 };
    const data: any = await this.get("/search", accessToken, params);
    return data?.data ?? [];
  }

  /** How many people an audience can reach (Meta's estimate; null when Meta has none). */
  async reachEstimate(adAccountId: string, accessToken: string, targeting: object, optimizationGoal: string) {
    try {
      const data: any = await this.get(`/${adAccountId}/delivery_estimate`, accessToken, {
        targeting_spec: JSON.stringify(targeting),
        optimization_goal: optimizationGoal,
      });
      const row = data?.data?.[0];
      return row ? { lower: Number(row.estimate_mau_lower_bound ?? row.estimate_mau ?? 0) || null, upper: Number(row.estimate_mau_upper_bound ?? row.estimate_mau ?? 0) || null } : null;
    } catch {
      return null;
    }
  }

  /** Ad sets that carry their own budget (campaigns without campaign budget). */
  getActiveAdSets(adAccountId: string, accessToken: string) {
    return this.getAll(`/${adAccountId}/adsets`, accessToken, {
      fields: ADSET_BUDGET_FIELDS,
      effective_status: JSON.stringify(["ACTIVE"]),
    });
  }
}
