import { Types } from "mongoose";

import { IntegrationModel, IntegrationProvider, IntegrationStatus } from "../../../models/integration.model.js";
import { MetaAdsClient } from "../../../providers/meta/meta-ads.client.js";
import logger from "../../../utils/logger.js";
import { NotificationDispatchService } from "../../notifications/services/notification-dispatch.service.js";
import { MetaAccountModel } from "../account/models/meta-account.model.js";
import { MetaAdsAlertLogModel, MetaAdsAlertSettingsModel } from "./models/meta-ads-alert.model.js";
import { MetaAdsService } from "./meta-ads.service.js";
import { budgetLeft, dayIn, fromMinor, isLow, spendCapLeft } from "./meta-ads.utils.js";

// The hourly "budget running low" check (workers/meta-ads-budget.worker.ts). For every workspace
// with Facebook connected and an ad account chosen, unless alerts are off:
//   • the ad account's spending limit has the threshold or less left      → meta_ads.budget_low
//   • a running campaign's / ad set's budget has the threshold or less left → meta_ads.budget_low
//   • the ad account is disabled, unpaid or under review                    → meta_ads.account_issue
// Each alert goes out once (MetaAdsAlertLog): per day for daily budgets, the limit and issues
// (in the ad account's time zone), once per budget amount for lifetime budgets.

export const ADS_PATHS = {
  OVERVIEW: "/dashboard/settings/facebook/ads",
  CAMPAIGNS: "/dashboard/settings/facebook/ads/campaigns",
  ACCOUNT: "/dashboard/settings/facebook/ads/account",
};

export type TBudgetFinding = {
  key: string;
  kind: "spend_cap" | "campaign_budget" | "adset_budget" | "account_issue";
  entityId: string;
  entityName: string;
  percentLeft: number | null;
  title: string;
  body: string;
  deepLink: string;
};

const money = (value: number, currency: string | null) => {
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency: currency || "INR", maximumFractionDigits: 2 }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency ?? ""}`.trim();
  }
};

/** Pure: what needs an alert, from the account row and its running campaigns / ad sets. */
export function findBudgetAlerts(input: {
  account: any;
  campaigns: any[];
  adSets: any[];
  settings: { accountThresholdPercent: number; campaignThresholdPercent: number; accountIssues: boolean };
  now: Date;
  describe: (row: any) => ReturnType<MetaAdsService["describeAdAccount"]>;
}): TBudgetFinding[] {
  const account = input.describe(input.account);
  const currency = account.currency;
  const day = dayIn(input.now, account.timezoneName);
  const name = account.name || account.accountId || "your ad account";
  const out: TBudgetFinding[] = [];

  if (input.settings.accountIssues && account.status.health !== "active") {
    out.push({
      key: `issue:${account.id}:${account.status.code}:${day}`,
      kind: "account_issue",
      entityId: account.id,
      entityName: name,
      percentLeft: null,
      title: `Meta ad account: ${account.status.label.toLowerCase()}`,
      body: `${name} is ${account.status.label.toLowerCase()}${account.disableReason ? ` (${account.disableReason})` : ""}. Ads may not run until it is fixed.`,
      deepLink: ADS_PATHS.ACCOUNT,
    });
  }

  const cap = spendCapLeft({ spendCap: account.spendCap, amountSpent: account.amountSpent });
  if (cap && isLow(cap.percentLeft, input.settings.accountThresholdPercent)) {
    out.push({
      key: `cap:${account.id}:${cap.cap}:${day}`,
      kind: "spend_cap",
      entityId: account.id,
      entityName: name,
      percentLeft: cap.percentLeft,
      title: cap.left <= 0 ? "Meta ads stopped: spending limit reached" : "Meta ads spending limit almost reached",
      body: `${name} has ${money(cap.left, currency)} left of its ${money(cap.cap, currency)} spending limit (${cap.percentLeft}%). Raise the limit or add funds so ads keep running.`,
      deepLink: ADS_PATHS.ACCOUNT,
    });
  }

  const budgetRows = [
    ...input.campaigns.map((row) => ({ row, kind: "campaign_budget" as const, label: "Campaign" })),
    ...input.adSets.map((row) => ({ row, kind: "adset_budget" as const, label: "Ad set" })),
  ];
  for (const { row, kind, label } of budgetRows) {
    const budget = budgetLeft({
      dailyBudget: fromMinor(row.daily_budget, currency),
      lifetimeBudget: fromMinor(row.lifetime_budget, currency),
      budgetRemaining: fromMinor(row.budget_remaining, currency),
    });
    if (!budget || !isLow(budget.percentLeft, input.settings.campaignThresholdPercent)) continue;
    const prefix = kind === "campaign_budget" ? "campaign" : "adset";
    out.push({
      key: budget.kind === "daily" ? `${prefix}:${row.id}:daily:${day}` : `${prefix}:${row.id}:lifetime:${budget.total}`,
      kind,
      entityId: String(row.id),
      entityName: row.name || label,
      percentLeft: budget.percentLeft,
      title: `${label} budget running low: ${row.name || label}`,
      body:
        budget.kind === "daily"
          ? `${money(budget.left, currency)} of today's ${money(budget.total, currency)} budget is left (${budget.percentLeft}%). It refills tomorrow; raise it to keep ads running today.`
          : `${money(budget.left, currency)} of the ${money(budget.total, currency)} total budget is left (${budget.percentLeft}%). The campaign stops when it runs out.`,
      deepLink: ADS_PATHS.CAMPAIGNS,
    });
  }
  return out;
}

export class MetaAdsBudgetService {
  constructor(
    private client = new MetaAdsClient(),
    private ads = new MetaAdsService(),
    private dispatcher = new NotificationDispatchService(),
  ) {}

  /** Every connected workspace with an ad account; one at a time so Meta's rate limits hold. */
  async sweep(now = new Date()) {
    const metaAccounts: any[] = await MetaAccountModel.find(
      { isConnected: true, activeAdAccountId: { $ne: null } },
      { integrationId: 1 },
    ).lean();
    let checked = 0;
    let sent = 0;
    for (const metaAccount of metaAccounts) {
      const integration: any = await IntegrationModel.findOne({
        _id: metaAccount.integrationId,
        provider: IntegrationProvider.FACEBOOK,
        status: IntegrationStatus.CONNECTED,
      }).lean();
      if (!integration?.accountId) continue;
      try {
        sent += await this.checkAccount(String(integration.accountId), now);
        checked += 1;
      } catch (error) {
        logger.warn("Meta ads budget check failed", { accountId: String(integration.accountId), error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { checked, sent };
  }

  /** Checks one workspace; returns how many alerts went out. */
  async checkAccount(accountId: string, now = new Date()) {
    const settings = await this.ads.readAlertSettings(accountId);
    if (!settings.enabled) return 0;
    const context = await this.ads.resolve(accountId, false);
    if (!context.adAccount) return 0;
    const filter = { accountId: new Types.ObjectId(accountId) };
    const onInsert = Types.ObjectId.isValid(context.organizationId) ? { organizationId: new Types.ObjectId(context.organizationId) } : {};

    try {
      const adAccountId = context.adAccount.id;
      const [account, campaigns, adSets] = await Promise.all([
        this.client.getAdAccount(adAccountId, context.accessToken),
        this.client.getCampaigns(adAccountId, context.accessToken, ["ACTIVE"]),
        this.client.getActiveAdSets(adAccountId, context.accessToken),
      ]);
      const findings = findBudgetAlerts({ account, campaigns, adSets, settings, now, describe: (row) => this.ads.describeAdAccount(row) });

      let sent = 0;
      for (const finding of findings) {
        if (!(await this.claim(accountId, finding))) continue;
        await this.dispatcher.dispatch({
          eventKey: finding.kind === "account_issue" ? "meta_ads.account_issue" : "meta_ads.budget_low",
          organizationId: context.organizationId,
          accountId,
          source: "meta_ads",
          entityType: finding.kind,
          entityId: finding.entityId,
          title: finding.title,
          body: finding.body,
          deepLink: finding.deepLink,
          groupKey: finding.kind === "account_issue" ? null : `meta_ads.budget_low:${accountId}`,
          isPriority: finding.kind === "account_issue" || (finding.percentLeft ?? 100) <= 5,
          payload: { percentLeft: finding.percentLeft, name: finding.entityName },
        });
        sent += 1;
      }
      await MetaAdsAlertSettingsModel.updateOne(filter, { $set: { lastCheckedAt: now, lastCheckError: null }, $setOnInsert: onInsert }, { upsert: true });
      return sent;
    } catch (error) {
      await MetaAdsAlertSettingsModel.updateOne(
        filter,
        { $set: { lastCheckedAt: now, lastCheckError: error instanceof Error ? error.message : String(error) }, $setOnInsert: onInsert },
        { upsert: true },
      );
      throw error;
    }
  }

  /** True the first time a finding is seen (unique key per workspace). */
  private async claim(accountId: string, finding: TBudgetFinding) {
    try {
      await MetaAdsAlertLogModel.create({
        accountId: new Types.ObjectId(accountId),
        key: finding.key,
        kind: finding.kind,
        entityId: finding.entityId,
        entityName: finding.entityName,
        percentLeft: finding.percentLeft,
        sentAt: new Date(),
      });
      return true;
    } catch (error: any) {
      if (error?.code === 11000) return false;
      throw error;
    }
  }
}
