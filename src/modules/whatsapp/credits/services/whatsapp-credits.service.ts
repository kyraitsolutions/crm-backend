import { Types } from "mongoose";

import redisClient from "../../../../config/redis.js";
import { IntegrationModel, IntegrationProvider, IntegrationStatus } from "../../../../models/integration.model.js";
import { WhatsAppClient } from "../../../../providers/whatsapp/whatsapp.client.js";
import { dashboardService } from "../../../../services/dashboard.service.js";
import { HttpError } from "../../../../utils/http.error.js";
import { logger } from "../../../../utils/logger.js";
import { IntegrationCredentialRepository } from "../../../integrations/repositories/integration-credential.repository.js";
import { WhatsAppAccountRepository } from "../../account/repositories/whatsapp-account.repository.js";
import { liveCheckError, safeTimeZone } from "../../account/utils/whatsapp-overview.utils.js";
import { WHATSAPP_RATE_CURRENCY } from "../../broadcast/constants/broadcast.constant.js";
import { WhatsAppBalanceEntryModel, type WhatsAppBalanceEntry } from "../models/whatsapp-balance-entry.model.js";
import {
  byCategory,
  byCountry,
  computeBalance,
  dailySpend,
  DAY_MS,
  MAX_LOOKBACK_DAYS,
  parseCreditPeriod,
  percentChange,
  RUNWAY_WINDOW_DAYS,
  totals,
  type TBalanceEntry,
  type TPricingPoint,
} from "../utils/whatsapp-credits.utils.js";

// Settings › WhatsApp › Credits & spend: Meta's per-message spend (pricing_analytics) for the
// chosen period with the one before, by category / country / day, and "balance left" from the
// workspace's own entries (Meta has no balance API). Never returns tokens.

type Lean = Record<string, any>;

const META_TIMEOUT_MS = 10_000;
/** Meta updates pricing analytics a few times a day; a 15-minute copy keeps the page fast. */
const CACHE_TTL_SECONDS = 15 * 60;
const ENTRY_LIMIT = 50;
/** Meta's Billing Hub, where the real balance and invoices live. */
export const BILLING_HUB_URL = "https://business.facebook.com/billing_hub/accounts";

const oid = (id: string) => new Types.ObjectId(id);

/**
 * Points whose day bucket falls in [from, to), placed by the bucket's middle so a day is never
 * counted in two periods. Today's bucket is still open (its middle can be later than now), so
 * it is placed at `now`: this morning's spend counts in the current period.
 */
const inRange = (points: TPricingPoint[], from: Date, to: Date, now: Date) => {
  const a = from.getTime() / 1000;
  const b = to.getTime() / 1000;
  const latest = now.getTime() / 1000 - 0.001;
  return points.filter((p) => {
    const at = Math.min((p.start + p.end) / 2, latest);
    return at >= a && at < b;
  });
};

const toPoint = (raw: Record<string, unknown>): TPricingPoint => ({
  start: Number(raw.start) || 0,
  end: Number(raw.end) || 0,
  country: typeof raw.country === "string" ? raw.country : undefined,
  pricing_type: typeof raw.pricing_type === "string" ? raw.pricing_type : undefined,
  pricing_category: typeof raw.pricing_category === "string" ? raw.pricing_category : undefined,
  volume: Number(raw.volume) || 0,
  cost: raw.cost === undefined || raw.cost === null ? undefined : Number(raw.cost) || 0,
});

type TMetaSpend = { points: TPricingPoint[]; currency: string | null; fetchedAt: string };

export class WhatsAppCreditsService {
  constructor(
    private whatsappRepo = new WhatsAppAccountRepository(),
    private credentialRepo = new IntegrationCredentialRepository(),
    private client = new WhatsAppClient(),
  ) {}

  private async connection(accountId: string) {
    const integration = await IntegrationModel.findOne({
      accountId: oid(accountId),
      provider: IntegrationProvider.WHATSAPP,
      status: IntegrationStatus.CONNECTED,
    }).lean<Lean>();
    if (!integration) {
      throw new HttpError(424, "WhatsApp isn't connected for this workspace.", undefined, "WHATSAPP_NOT_CONNECTED");
    }
    const integrationId = String(integration._id);
    const wa = (await this.whatsappRepo.findByIntegrationId(integrationId)) as Lean | null;
    const credential = await this.credentialRepo.findByIntegrationId(integrationId);
    return {
      wabaId: (wa?.wabaInfo?.id as string | undefined) ?? null,
      token: credential?.accessToken ? String(credential.accessToken) : null,
    };
  }

  /** Meta's spend from `start` to now, from a 15-minute Redis copy unless `refresh`. */
  private async metaSpend(wabaId: string, token: string, start: Date, now: Date, refresh: boolean): Promise<TMetaSpend & { cached: boolean }> {
    // Keyed by the first day asked for, so a new older entry fetches the longer range.
    const key = `wa:pricing:v1:${wabaId}:${start.toISOString().slice(0, 10)}`;
    if (!refresh) {
      try {
        const hit = (await redisClient.get(key)) as TMetaSpend | null;
        if (hit && Array.isArray(hit.points)) return { ...hit, cached: true };
      } catch {
        // Redis down: ask Meta.
      }
    }
    const [raw, currency] = await Promise.all([
      this.client.getPricingAnalytics(wabaId, token, { start: start.getTime() / 1000, end: now.getTime() / 1000 }, META_TIMEOUT_MS),
      this.client.getWabaCurrency(wabaId, token, META_TIMEOUT_MS).catch(() => null),
    ]);
    const fresh: TMetaSpend = { points: raw.map(toPoint), currency, fetchedAt: now.toISOString() };
    try {
      await redisClient.set(key, fresh as never, CACHE_TTL_SECONDS);
    } catch {
      // Caching is optional.
    }
    return { ...fresh, cached: false };
  }

  private serialize(entry: Lean) {
    return {
      id: String(entry._id),
      kind: entry.kind as "topup" | "balance",
      amount: Number(entry.amount) || 0,
      currency: String(entry.currency || ""),
      at: entry.at as Date,
      note: entry.note || "",
      createdByName: entry.createdByName || "",
      createdAt: entry.createdAt as Date,
    };
  }

  /** GET …/credits?days=7|30|90&tz=Asia/Kolkata&refresh=1 */
  async overview(accountId: string, actor: { organizationId?: unknown }, options: { days?: unknown; tz?: unknown; refresh?: unknown } = {}, now = new Date()) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const days = parseCreditPeriod(options.days);
    const timezone = safeTimeZone(options.tz);
    const refresh = options.refresh === true || options.refresh === "1" || options.refresh === "true";
    const from = new Date(now.getTime() - days * DAY_MS);
    const previousFrom = new Date(from.getTime() - days * DAY_MS);
    const earliestData = new Date(now.getTime() - MAX_LOOKBACK_DAYS * DAY_MS + DAY_MS); // a day inside Meta's limit

    const { wabaId, token } = await this.connection(accountId);
    const entryDocs = await WhatsAppBalanceEntryModel.find({ accountId: oid(accountId) }).sort({ at: -1, _id: -1 }).lean<Lean[]>();
    const entries = entryDocs.map((e) => this.serialize(e));

    // One Meta call covers the period, the period before, and everything since the balance anchor.
    const anchorAt = (() => {
      const lastBalance = entries.find((e) => e.kind === "balance");
      if (lastBalance) return new Date(lastBalance.at);
      const oldest = entries.at(-1);
      return oldest ? new Date(oldest.at) : null;
    })();
    const wanted = new Date(Math.min(previousFrom.getTime(), (anchorAt ?? previousFrom).getTime()) - DAY_MS);
    const start = wanted < earliestData ? earliestData : wanted;

    let meta: { ok: boolean; error: string | null; fetchedAt: string | null; cached: boolean } = { ok: false, error: null, fetchedAt: null, cached: false };
    let spend: TMetaSpend | null = null;
    if (!wabaId || !token) {
      meta.error = "WhatsApp access is missing. Reconnect WhatsApp from Integrations.";
    } else {
      try {
        const result = await this.metaSpend(wabaId, token, start, now, refresh);
        spend = result;
        meta = { ok: true, error: null, fetchedAt: result.fetchedAt, cached: result.cached };
      } catch (error) {
        logger.warn("WhatsApp credits: Meta pricing analytics failed", { accountId, reason: (error as Error)?.message });
        meta.error = liveCheckError(error).replace("Showing the last saved details.", "Try again in a few minutes.");
      }
    }

    const currency = spend?.currency || entries.find((e) => e.currency)?.currency || WHATSAPP_RATE_CURRENCY;
    const points = spend?.points ?? [];
    // Accounts on a partner's credit line get message counts but no cost from Meta.
    const costAvailable = !spend || points.length === 0 || points.some((p) => p.cost !== undefined);

    const sameCurrency = entries.filter((e) => e.currency === currency);
    const balanceEntries: TBalanceEntry[] = sameCurrency.map((e) => ({ ...e, at: new Date(e.at) }));
    const recent = inRange(points, new Date(now.getTime() - RUNWAY_WINDOW_DAYS * DAY_MS), now, now);
    const recentDaily = spend && costAvailable ? totals(recent).cost / RUNWAY_WINDOW_DAYS : null;
    const balance = computeBalance(
      balanceEntries,
      (since) => (spend && costAvailable ? totals(points.filter((p) => p.end * 1000 > since.getTime())).cost : null),
      recentDaily,
      { now, earliestData },
    );

    const current = inRange(points, from, now, now);
    const previous = inRange(points, previousFrom, from, now);
    const currentTotals = totals(current);
    const previousTotals = totals(previous);

    return {
      checkedAt: now,
      currency,
      period: { days, from, to: now, timezone },
      meta: { ...meta, costAvailable },
      balance,
      spend: spend
        ? {
            current: currentTotals,
            previous: previousTotals,
            costChange: percentChange(currentTotals.cost, previousTotals.cost),
            byCategory: byCategory(current),
            byCountry: byCountry(current),
            daily: dailySpend(current, days, now, timezone),
          }
        : null,
      entries: entries.slice(0, ENTRY_LIMIT),
      entriesInOtherCurrency: entries.length - sameCurrency.length,
      billingHubUrl: BILLING_HUB_URL,
    };
  }

  /** POST …/credits/entries { kind, amount, at, note } */
  async addEntry(accountId: string, actor: { organizationId?: unknown; userId?: string; userName?: string }, body: Record<string, unknown>, now = new Date()) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const kind = body.kind === "balance" ? "balance" : body.kind === "topup" ? "topup" : null;
    if (!kind) throw HttpError.badRequest("Choose a top-up or a balance from Billing Hub.", undefined, "CREDIT_INVALID");
    const amount = Math.round(Number(body.amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount < 0 || (kind === "topup" && amount === 0) || amount > 100_000_000) {
      throw HttpError.badRequest(kind === "topup" ? "Enter the amount you added (more than 0)." : "Enter the balance shown in Billing Hub.", undefined, "CREDIT_INVALID");
    }
    const at = body.at ? new Date(String(body.at)) : now;
    if (Number.isNaN(at.getTime()) || at.getTime() > now.getTime() + 5 * 60_000) {
      throw HttpError.badRequest("Pick a date that isn't in the future.", undefined, "CREDIT_INVALID");
    }
    if (at.getTime() < now.getTime() - MAX_LOOKBACK_DAYS * DAY_MS) {
      throw HttpError.badRequest("Pick a date within the last year: Meta keeps spend for one year.", undefined, "CREDIT_INVALID");
    }
    const note = String(body.note ?? "").trim().slice(0, 200);

    // Entries are kept in the account's billing currency (from Meta when we can ask, else the last one used).
    let currency = typeof body.currency === "string" && /^[A-Za-z]{3}$/.test(body.currency) ? body.currency.toUpperCase() : null;
    if (!currency) {
      const last = await WhatsAppBalanceEntryModel.findOne({ accountId: oid(accountId) }).sort({ at: -1 }).select("currency").lean<Lean>();
      currency = (last?.currency as string | undefined) ?? WHATSAPP_RATE_CURRENCY;
    }

    const created = await WhatsAppBalanceEntryModel.create({
      organizationId: oid(String(actor.organizationId)),
      accountId: oid(accountId),
      kind,
      amount,
      currency,
      at,
      note,
      createdBy: actor.userId && Types.ObjectId.isValid(actor.userId) ? oid(actor.userId) : null,
      createdByName: actor.userName ?? "",
    });
    return this.serialize(created.toObject() as WhatsAppBalanceEntry as unknown as Lean);
  }

  /** DELETE …/credits/entries/:entryId */
  async removeEntry(accountId: string, actor: { organizationId?: unknown }, entryId: string) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    if (!Types.ObjectId.isValid(entryId)) throw HttpError.notFound("Entry not found", undefined, "CREDIT_NOT_FOUND");
    const removed = await WhatsAppBalanceEntryModel.findOneAndDelete({ _id: oid(entryId), accountId: oid(accountId) }).lean<Lean>();
    if (!removed) throw HttpError.notFound("Entry not found", undefined, "CREDIT_NOT_FOUND");
    return { id: entryId };
  }
}

export const whatsappCreditsService = new WhatsAppCreditsService();
