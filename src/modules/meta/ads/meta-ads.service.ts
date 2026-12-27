import { Types } from "mongoose";

import { IntegrationProvider } from "../../../models/integration.model.js";
import { MetaAdsClient } from "../../../providers/meta/meta-ads.client.js";
import { ActivityLogService } from "../../../services/activityLog.service.js";
import { HttpError } from "../../../utils/http.error.js";
import { parsePeriod, percentChange } from "../../integrations/utils/meta-overview.utils.js";
import { IntegrationCredentialRepository } from "../../integrations/repositories/integration-credential.repository.js";
import { IntegrationRepository } from "../../integrations/repositories/integration.repository.js";
import { MetaAccountRepository } from "../account/repositories/meta-account.repository.js";
import { MetaAccountModel } from "../account/models/meta-account.model.js";
import {
  DEFAULT_ALERT_THRESHOLD,
  MetaAdsAlertLogModel,
  MetaAdsAlertSettingsModel,
  type TMetaAdsAlertSettings,
} from "./models/meta-ads-alert.model.js";
import {
  accountStatus,
  budgetLeft,
  clampThreshold,
  deliveryStatus,
  disableReason,
  fillSpendDays,
  fromMinor,
  objectiveLabel,
  periodRanges,
  spendCapLeft,
  sumInsights,
} from "./meta-ads.utils.js";

/** Facebook permissions ads need. ads_read alone shows figures; ads_management changes them. */
export const META_ADS_SCOPES = ["ads_read", "ads_management", "business_management", "pages_manage_ads"];

export type TStoredAdAccount = {
  id: string;
  accountId: string | null;
  name: string | null;
  currency: string | null;
  timezoneName: string | null;
  accountStatus: number | null;
  businessId: string | null;
  businessName: string | null;
};

export type TAdsContext = {
  accountId: string;
  organizationId: string;
  integrationId: string;
  accessToken: string;
  adAccounts: TStoredAdAccount[];
  adAccount: TStoredAdAccount | null;
  grantedScopes: string[];
};

export const mapGraphAdAccount = (row: any): TStoredAdAccount => ({
  id: String(row.id),
  accountId: row.account_id ? String(row.account_id) : null,
  name: row.name ?? null,
  currency: row.currency ?? null,
  timezoneName: row.timezone_name ?? null,
  accountStatus: row.account_status == null ? null : Number(row.account_status),
  businessId: row.business?.id ?? null,
  businessName: row.business?.name ?? null,
});

/** The ad account to keep active: the current one if still listed, else the first active one. */
export function pickActiveAdAccount(accounts: TStoredAdAccount[], current?: string | null) {
  if (current && accounts.some((account) => account.id === current)) return current;
  return (accounts.find((account) => account.accountStatus === 1) ?? accounts[0])?.id ?? null;
}

export class MetaAdsService {
  constructor(
    private client = new MetaAdsClient(),
    private integrationRepo = new IntegrationRepository(),
    private credentialRepo = new IntegrationCredentialRepository(),
    private metaRepo = new MetaAccountRepository(),
    private activityLog = new ActivityLogService(),
  ) {}

  /** The connection, its user token and the selected ad account. */
  async resolve(accountId: string, requireAdAccount = true): Promise<TAdsContext> {
    const integration: any = await this.integrationRepo.findByAccountAndProvider(accountId, IntegrationProvider.FACEBOOK);
    if (!integration) throw HttpError.notFound("Connect Facebook first to manage ads.", undefined, "META_NOT_CONNECTED");

    const [credential, metaAccount]: any[] = await Promise.all([
      this.credentialRepo.findByIntegrationId(String(integration._id)),
      this.metaRepo.findByIntegrationId(String(integration._id)),
    ]);
    const accessToken = credential?.accessToken;
    if (!accessToken || !metaAccount) throw HttpError.notFound("Connect Facebook first to manage ads.", undefined, "META_NOT_CONNECTED");

    const adAccounts: TStoredAdAccount[] = (metaAccount.adAccounts ?? []).map((row: any) => (row.toObject ? row.toObject() : row));
    const adAccount = adAccounts.find((row) => row.id === metaAccount.activeAdAccountId) ?? null;
    if (requireAdAccount && !adAccount)
      throw HttpError.notFound("Choose an ad account in Page & connection to see ads.", undefined, "META_NO_AD_ACCOUNT");

    return {
      accountId,
      organizationId: String(integration.organizationId ?? ""),
      integrationId: String(integration._id),
      accessToken,
      adAccounts,
      adAccount,
      grantedScopes: metaAccount.grantedScopes ?? [],
    };
  }

  /** What the dashboard needs to decide which Ads screen to show. */
  async getStatus(accountId: string) {
    const integration: any = await this.integrationRepo.findByAccountAndProvider(accountId, IntegrationProvider.FACEBOOK);
    if (!integration) return { doc: { connected: false, adsAllowed: false, canManage: false, missingScopes: META_ADS_SCOPES, adAccounts: [], activeAdAccountId: null, syncedAt: null } };
    const metaAccount: any = await this.metaRepo.findByIntegrationId(String(integration._id));
    const scopes: string[] = metaAccount?.grantedScopes ?? [];
    const adAccounts = metaAccount?.adAccounts ?? [];
    // Connections made before ads existed have no scope list: having ad accounts proves ads_read.
    const adsAllowed = scopes.includes("ads_read") || scopes.includes("ads_management") || adAccounts.length > 0;
    return {
      doc: {
        connected: true,
        adsAllowed,
        canManage: scopes.includes("ads_management"),
        missingScopes: scopes.length ? META_ADS_SCOPES.filter((scope) => !scopes.includes(scope)) : adsAllowed ? [] : META_ADS_SCOPES,
        adAccounts: adAccounts.map((row: any) => this.publicAdAccount(row.toObject ? row.toObject() : row)),
        activeAdAccountId: metaAccount?.activeAdAccountId ?? null,
        syncedAt: metaAccount?.adAccountsSyncedAt ?? null,
      },
    };
  }

  /** Reads the ad accounts again from Meta (new accounts, renamed, status changes). */
  async syncAdAccounts(accountId: string) {
    const context = await this.resolve(accountId, false);
    const rows = await this.client.getAdAccounts(context.accessToken);
    const adAccounts = rows.map(mapGraphAdAccount);
    const activeAdAccountId = pickActiveAdAccount(adAccounts, context.adAccount?.id);
    await MetaAccountModel.updateOne(
      { integrationId: new Types.ObjectId(context.integrationId) },
      { $set: { adAccounts, activeAdAccountId, adAccountsSyncedAt: new Date() } },
    );
    return this.getStatus(accountId);
  }

  async setActiveAdAccount(accountId: string, adAccountId: unknown) {
    const id = String(adAccountId ?? "").trim();
    if (!id) throw HttpError.badRequest("Choose an ad account.");
    const context = await this.resolve(accountId, false);
    if (!context.adAccounts.some((row) => row.id === id))
      throw HttpError.notFound("That ad account is not on this Facebook connection. Refresh the list and try again.");
    await MetaAccountModel.updateOne({ integrationId: new Types.ObjectId(context.integrationId) }, { $set: { activeAdAccountId: id } });
    return this.getStatus(accountId);
  }

  /** Ad account details with live money figures, in the account's currency (major units). */
  async getAdAccount(accountId: string) {
    const context = await this.resolve(accountId);
    const row = await this.client.getAdAccount(context.adAccount!.id, context.accessToken);
    return { doc: this.describeAdAccount(row) };
  }

  /** Ad account › Spending limit: set a new limit (major units) or remove it. Needs metaAds.send. */
  async updateSpendCap(accountId: string, actor: { id?: string; name?: string }, body: any) {
    const context = await this.resolve(accountId);
    const remove = body?.spendCap === null || body?.remove === true;
    const value = Number(body?.spendCap);
    if (!remove && (!Number.isFinite(value) || value <= 0)) throw HttpError.badRequest("Enter a spending limit above zero, or remove the limit.");
    const before = this.describeAdAccount(await this.client.getAdAccount(context.adAccount!.id, context.accessToken));
    if (!remove && value <= before.amountSpent)
      throw HttpError.badRequest(`The limit must be more than what this account has already spent (${before.amountSpent.toFixed(2)} ${before.currency ?? ""}).`.trim());
    await this.client.updateSpendCap(context.adAccount!.id, context.accessToken, remove ? null : Math.round(value * 100) / 100);
    const after = this.describeAdAccount(await this.client.getAdAccount(context.adAccount!.id, context.accessToken));
    await this.activityLog.logUpdate({
      accountId,
      organizationId: context.organizationId,
      entityType: "integration",
      entityId: context.integrationId as any,
      actor: { type: "user", ...(actor.id ? { id: actor.id } : {}), ...(actor.name ? { name: actor.name } : {}) },
      oldDoc: { spendCap: before.spendCap == null ? "none" : String(before.spendCap) },
      newDoc: { spendCap: after.spendCap == null ? "none" : String(after.spendCap) },
      metadata: { provider: "facebook", adAccountId: context.adAccount!.id, change: "meta_ads.spend_cap" },
    });
    return { doc: after };
  }

  describeAdAccount(row: any) {
    const currency = row.currency ?? null;
    const amountSpent = fromMinor(row.amount_spent, currency) ?? 0;
    const spendCap = fromMinor(row.spend_cap, currency);
    const status = accountStatus(row.account_status);
    return {
      id: String(row.id),
      accountId: row.account_id ?? null,
      name: row.name ?? null,
      currency,
      timezoneName: row.timezone_name ?? null,
      status: { code: Number(row.account_status) || null, ...status },
      disableReason: disableReason(row.disable_reason),
      amountSpent,
      spendCap: spendCap && spendCap > 0 ? spendCap : null,
      spendCapLeft: spendCapLeft({ spendCap, amountSpent }),
      /** Postpaid: the bill so far. */
      balanceDue: fromMinor(row.balance, currency),
      isPrepay: Boolean(row.is_prepay_account),
      paymentMethod: row.funding_source_details?.display_string ?? null,
      minDailyBudget: fromMinor(row.min_daily_budget, currency),
      businessName: row.business?.name ?? null,
      createdTime: row.created_time ?? null,
      manageUrl: row.account_id ? `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${row.account_id}` : null,
      billingUrl: row.account_id ? `https://business.facebook.com/billing_hub/payment_settings?asset_id=${row.account_id}` : null,
    };
  }

  /** Ads › Overview: spend and results for the period against the one before, by day and by campaign. */
  async getOverview(accountId: string, query: { period?: unknown }) {
    const context = await this.resolve(accountId);
    const adAccountId = context.adAccount!.id;
    const days = parsePeriod(query.period);
    const ranges = periodRanges(days, new Date(), context.adAccount!.timezoneName);

    const [accountRow, daily, previous, byCampaign, campaigns, alerts] = await Promise.all([
      this.client.getAdAccount(adAccountId, context.accessToken),
      this.client.getAccountInsights(adAccountId, context.accessToken, ranges.current, true),
      this.client.getAccountInsights(adAccountId, context.accessToken, ranges.previous),
      this.client.getCampaignInsights(adAccountId, context.accessToken, ranges.current),
      this.client.getCampaigns(adAccountId, context.accessToken, ["ACTIVE", "PAUSED", "WITH_ISSUES", "PENDING_REVIEW", "DISAPPROVED", "IN_PROCESS"]),
      this.recentAlerts(accountId, 5),
    ]);

    const account = this.describeAdAccount(accountRow);
    const current = sumInsights(daily);
    const before = sumInsights(previous);
    const insightByCampaign = new Map(byCampaign.map((row: any) => [String(row.campaign_id), sumInsights([row])]));
    const currency = account.currency;

    const campaignRows = campaigns.map((row: any) => {
      const totals = insightByCampaign.get(String(row.id));
      const budget = budgetLeft({
        dailyBudget: fromMinor(row.daily_budget, currency),
        lifetimeBudget: fromMinor(row.lifetime_budget, currency),
        budgetRemaining: fromMinor(row.budget_remaining, currency),
      });
      return {
        id: String(row.id),
        name: row.name ?? "Campaign",
        objective: objectiveLabel(row.objective),
        status: deliveryStatus(row.effective_status),
        budget,
        spend: totals?.spend ?? 0,
        results: totals ? totals.leads || totals.messages || totals.linkClicks || totals.engagement : 0,
        leads: totals?.leads ?? 0,
        costPerLead: totals?.costPerLead ?? null,
      };
    });

    return {
      doc: {
        period: days,
        range: ranges.current,
        account,
        totals: current,
        change: {
          spend: percentChange(current.spend, before.spend),
          leads: percentChange(current.leads, before.leads),
          clicks: percentChange(current.clicks, before.clicks),
          impressions: percentChange(current.impressions, before.impressions),
          costPerLead: current.costPerLead && before.costPerLead ? percentChange(current.costPerLead, before.costPerLead) : null,
        },
        daily: fillSpendDays(daily, ranges.current.since, ranges.current.until),
        campaigns: {
          active: campaignRows.filter((row: any) => row.status.tone === "live").length,
          needsAttention: campaignRows.filter((row: any) => row.status.tone === "issue").length,
          total: campaignRows.length,
          top: [...campaignRows].sort((a: any, b: any) => b.spend - a.spend || Number(b.status.tone === "live") - Number(a.status.tone === "live")).slice(0, 6),
        },
        alerts,
      },
    };
  }

  // ── Budget alert settings ───────────────────────────────────────────────────────────────

  async getAlertSettings(accountId: string) {
    const settings = await this.readAlertSettings(accountId);
    return { doc: { ...settings, recent: await this.recentAlerts(accountId, 20) } };
  }

  async readAlertSettings(accountId: string): Promise<Omit<TMetaAdsAlertSettings, "_id" | "organizationId" | "accountId">> {
    const row: any = await MetaAdsAlertSettingsModel.findOne({ accountId: new Types.ObjectId(accountId) }).lean();
    return {
      enabled: row?.enabled ?? true,
      accountThresholdPercent: row?.accountThresholdPercent ?? DEFAULT_ALERT_THRESHOLD,
      campaignThresholdPercent: row?.campaignThresholdPercent ?? DEFAULT_ALERT_THRESHOLD,
      accountIssues: row?.accountIssues ?? true,
      lastCheckedAt: row?.lastCheckedAt ?? null,
      lastCheckError: row?.lastCheckError ?? null,
    };
  }

  async updateAlertSettings(accountId: string, organizationId: string, userId: string | undefined, body: any) {
    const update: Record<string, unknown> = {};
    if (body?.enabled !== undefined) update.enabled = Boolean(body.enabled);
    if (body?.accountIssues !== undefined) update.accountIssues = Boolean(body.accountIssues);
    if (body?.accountThresholdPercent !== undefined) update.accountThresholdPercent = clampThreshold(body.accountThresholdPercent, DEFAULT_ALERT_THRESHOLD);
    if (body?.campaignThresholdPercent !== undefined) update.campaignThresholdPercent = clampThreshold(body.campaignThresholdPercent, DEFAULT_ALERT_THRESHOLD);
    await MetaAdsAlertSettingsModel.updateOne(
      { accountId: new Types.ObjectId(accountId) },
      {
        $set: { ...update, ...(userId && Types.ObjectId.isValid(userId) ? { updatedBy: new Types.ObjectId(userId) } : {}) },
        $setOnInsert: { organizationId: new Types.ObjectId(organizationId) },
      },
      { upsert: true },
    );
    return this.getAlertSettings(accountId);
  }

  async recentAlerts(accountId: string, limit: number) {
    const rows: any[] = await MetaAdsAlertLogModel.find({ accountId: new Types.ObjectId(accountId) }).sort({ sentAt: -1 }).limit(limit).lean();
    return rows.map((row) => ({
      id: String(row._id),
      kind: row.kind,
      entityId: row.entityId ?? null,
      entityName: row.entityName ?? null,
      percentLeft: row.percentLeft ?? null,
      sentAt: row.sentAt,
    }));
  }

  private publicAdAccount(row: TStoredAdAccount) {
    return { ...row, status: accountStatus(row.accountStatus) };
  }
}
