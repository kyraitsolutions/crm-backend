import { Types } from "mongoose";

import { ConversationModel } from "../../../../models/conversations.model.js";
import { IntegrationModel, IntegrationProvider, IntegrationStatus } from "../../../../models/integration.model.js";
import { MessageModel } from "../../../../models/messages.model.js";
import { dashboardService } from "../../../../services/dashboard.service.js";
import { HttpError } from "../../../../utils/http.error.js";
import { WhatsAppCampaignModel } from "../../broadcast/models/whatsapp-campaign.model.js";
import { WhatsAppCannedMessageModel } from "../../canned/models/whatsapp-canned-message.model.js";
import { WhatsappTemplateModel } from "../../templates/models/template.model.js";
import { WhatsAppAccountRepository } from "../repositories/whatsapp-account.repository.js";
import { config } from "../../../../config/index.js";
import { WhatsAppClient } from "../../../../providers/whatsapp/whatsapp.client.js";
import { logger } from "../../../../utils/logger.js";
import { IntegrationCredentialRepository } from "../../../integrations/repositories/integration-credential.repository.js";
import { buildDailyTrend, DAY_MS, isAppSubscribed, isStale, liveCheckError, mapPhoneNumber, parsePeriod, safeTimeZone } from "../utils/whatsapp-overview.utils.js";

export { OVERVIEW_PERIODS, type TOverviewPeriod } from "../utils/whatsapp-overview.utils.js";

// Settings › WhatsApp › Overview: one call for the page. The connected number and its health
// (quality, messaging tier, name review, webhook), message figures for the chosen period with
// the period before for comparison, a daily trend, and counts that point to the other pages
// (templates by status, saved replies, recent campaigns). Never returns tokens.

type Lean = Record<string, any>;

type Counts = { sent: number; delivered: number; read: number; failed: number; received: number };

const oid = (id: string) => new Types.ObjectId(id);

const rate = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

const LIVE_TIMEOUT_MS = 8_000;

const withTimeout = <T>(promise: Promise<T>, ms = LIVE_TIMEOUT_MS) =>
  Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })), ms))]);

export type TLiveCheck = { checkedAt: Date | null; ok: boolean; error: string | null };

export class WhatsAppOverviewService {
  constructor(
    private whatsappRepo = new WhatsAppAccountRepository(),
    private credentialRepo = new IntegrationCredentialRepository(),
    private client = new WhatsAppClient(),
  ) {}

  private async connected(accountId: string) {
    const integration = await IntegrationModel.findOne({
      accountId: oid(accountId),
      provider: IntegrationProvider.WHATSAPP,
      status: IntegrationStatus.CONNECTED,
    }).lean<Lean>();
    if (!integration) {
      throw new HttpError(424, "WhatsApp isn't connected for this workspace.", undefined, "WHATSAPP_NOT_CONNECTED");
    }
    return integration;
  }

  private async token(integrationId: string) {
    const credential = await this.credentialRepo.findByIntegrationId(integrationId);
    return credential?.accessToken ? String(credential.accessToken) : null;
  }

  /**
   * Ask Meta for the number, WABA, webhook subscription and profile, and save what comes back.
   * The stored copy was written once at connect time and never refreshed, so the page showed
   * "not receiving" and old quality / tier / name status. Each call is separate: one failing
   * keeps the others. Never throws; the page falls back to the saved copy.
   */
  private async liveCheck(integrationId: string, wa: Lean | null, now: Date): Promise<TLiveCheck> {
    const phoneId = wa?.phoneNumberInfo?.id;
    const wabaId = wa?.wabaInfo?.id;
    if (!phoneId || !wabaId) return { checkedAt: null, ok: false, error: "This WhatsApp connection is incomplete. Reconnect WhatsApp from Integrations." };
    const token = await this.token(integrationId);
    if (!token) return { checkedAt: null, ok: false, error: "WhatsApp access is missing. Reconnect WhatsApp from Integrations." };

    const [phone, waba, apps, profile] = await Promise.allSettled([
      withTimeout(this.client.getPhoneNumber(phoneId, token, LIVE_TIMEOUT_MS)),
      withTimeout(this.client.getWabaInfo(wabaId, token)),
      withTimeout(this.client.getSubscribedApps(wabaId, token)),
      withTimeout(this.client.getBusinessProfile(phoneId, token)),
    ]);

    const set: Record<string, unknown> = {};
    if (phone.status === "fulfilled") {
      for (const [key, value] of Object.entries(mapPhoneNumber(phone.value))) set[`phoneNumberInfo.${key}`] = value;
    }
    if (waba.status === "fulfilled" && waba.value) {
      if (waba.value.name) set["wabaInfo.name"] = waba.value.name;
      if (waba.value.timezone != null) set["wabaInfo.timezone"] = String(waba.value.timezone);
      if (waba.value.marketingMessagesOnboardingStatus !== undefined) set["wabaInfo.marketingMessagesOnboardingStatus"] = waba.value.marketingMessagesOnboardingStatus ?? null;
    }
    if (apps.status === "fulfilled") set.webhookSubscribed = isAppSubscribed(apps.value, config.meta.APP_ID);
    if (profile.status === "fulfilled" && profile.value) {
      const p = profile.value as Lean;
      set.profile = {
        about: p.about ?? "",
        address: p.address ?? "",
        description: p.description ?? "",
        email: p.email ?? "",
        websites: Array.isArray(p.websites) ? p.websites : [],
        vertical: p.vertical ?? "",
        profilePictureUrl: p.profile_picture_url ?? "",
      };
    }

    const failures = [phone, waba, apps, profile].filter((r): r is PromiseRejectedResult => r.status === "rejected");
    // Meta answered for the number itself: the connection works.
    if (phone.status === "fulfilled") set.isConnected = true;
    if (Object.keys(set).length) {
      set.lastProfileSyncAt = now;
      await this.whatsappRepo.updateByIntegrationId(integrationId, set);
    }
    if (failures.length) {
      logger.warn("WhatsApp overview live check: some Meta calls failed", { integrationId, failed: failures.length, reason: failures[0].reason?.message });
    }
    return {
      checkedAt: Object.keys(set).length ? now : null,
      ok: failures.length === 0,
      error: failures.length ? liveCheckError(failures[0].reason) : null,
    };
  }

  /** POST …/webhook/subscribe: add our app to the WABA's subscribed apps so messages reach Kyra. */
  async resubscribeWebhook(accountId: string, actor: { organizationId?: unknown }) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const integration = await this.connected(accountId);
    const integrationId = String(integration._id);
    const wa = (await this.whatsappRepo.findByIntegrationId(integrationId)) as Lean | null;
    const wabaId = wa?.wabaInfo?.id;
    const token = await this.token(integrationId);
    if (!wabaId || !token) throw new HttpError(424, "WhatsApp access is missing. Reconnect WhatsApp from Integrations.", undefined, "WHATSAPP_RECONNECT");
    try {
      await this.client.subscribeWebhook(wabaId, token);
      const apps = await this.client.getSubscribedApps(wabaId, token);
      const webhookSubscribed = isAppSubscribed(apps, config.meta.APP_ID);
      await this.whatsappRepo.updateByIntegrationId(integrationId, { webhookSubscribed, lastProfileSyncAt: new Date() });
      if (!webhookSubscribed) throw new HttpError(502, "WhatsApp accepted the request but Kyra still isn't subscribed. Reconnect WhatsApp from Integrations.", undefined, "WHATSAPP_WEBHOOK");
      return { webhookSubscribed };
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(424, liveCheckError(error), undefined, "WHATSAPP_WEBHOOK");
    }
  }

  private async counts(account: Types.ObjectId, from: Date, to: Date): Promise<Counts> {
    const rows = await MessageModel.aggregate<{ _id: { direction: string; status: string }; n: number }>([
      { $match: { accountId: account, platform: "whatsapp", createdAt: { $gte: from, $lt: to } } },
      { $group: { _id: { direction: "$direction", status: "$status" }, n: { $sum: 1 } } },
    ]);
    const sum = (direction: string, statuses?: string[]) =>
      rows.filter((r) => r._id.direction === direction && (!statuses || statuses.includes(r._id.status))).reduce((total, r) => total + r.n, 0);
    return {
      sent: sum("outbound"),
      delivered: sum("outbound", ["delivered", "read"]),
      read: sum("outbound", ["read"]),
      failed: sum("outbound", ["failed"]),
      received: sum("inbound"),
    };
  }

  async overview(accountId: string, actor: { organizationId?: unknown }, options: { days?: unknown; tz?: unknown; refresh?: unknown } = {}, now = new Date()) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const account = oid(accountId);
    const days = parsePeriod(options.days);
    const timezone = safeTimeZone(options.tz);
    const from = new Date(now.getTime() - days * DAY_MS);
    const previousFrom = new Date(from.getTime() - days * DAY_MS);

    const integration = await this.connected(accountId);
    const integrationId = String(integration._id);
    const plain = (doc: unknown) => (doc && typeof (doc as Lean).toObject === "function" ? (doc as Lean).toObject() : doc) as Lean | null;
    let wa = plain(await this.whatsappRepo.findByIntegrationId(integrationId));

    const forceRefresh = options.refresh === true || options.refresh === "1" || options.refresh === "true";
    let live: TLiveCheck = { checkedAt: wa?.lastProfileSyncAt ?? null, ok: true, error: null };
    if (forceRefresh || isStale(wa?.lastProfileSyncAt, now)) {
      live = await this.liveCheck(integrationId, wa, now);
      if (live.checkedAt) wa = plain(await this.whatsappRepo.findByIntegrationId(integrationId));
    }

    const [current, previous, trendRows, chats, openChats, templates, canned, campaigns, lastInbound] = await Promise.all([
      this.counts(account, from, now),
      this.counts(account, previousFrom, from),
      MessageModel.aggregate<{ _id: { day: string; direction: string }; n: number }>([
        { $match: { accountId: account, platform: "whatsapp", createdAt: { $gte: from, $lt: now } } },
        { $group: { _id: { day: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone } }, direction: "$direction" }, n: { $sum: 1 } } },
      ]),
      ConversationModel.countDocuments({ accountId: account, platform: "whatsapp", createdAt: { $gte: from, $lt: now } }),
      ConversationModel.countDocuments({ accountId: account, platform: "whatsapp", customerWindowExpiresAt: { $gt: now } }),
      WhatsappTemplateModel.aggregate<{ _id: string; n: number }>([{ $match: { accountId: account } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
      WhatsAppCannedMessageModel.countDocuments({ accountId: account }),
      WhatsAppCampaignModel.find({ accountId: account })
        .sort({ createdAt: -1 })
        .limit(5)
        .select("name status totalRecipients sentCount deliveredCount readCount repliedCount failedCount createdAt completedAt")
        .lean<Lean[]>(),
      MessageModel.findOne({ accountId: account, platform: "whatsapp", direction: "inbound" }).sort({ createdAt: -1 }).select("createdAt").lean<Lean>(),
    ]);

    const trend = buildDailyTrend(trendRows, days, now, timezone);

    const templateCount = (status: string) => templates.find((t) => t._id === status)?.n ?? 0;
    const phone = wa?.phoneNumberInfo ?? {};
    const quality = phone.qualityRating ? String(phone.qualityRating).toUpperCase() : null;

    return {
      checkedAt: now,
      period: { days, from, to: now, timezone },
      account: {
        integrationId: String(integration._id),
        connectedAt: integration.connectedAt ?? wa?.connectedAt ?? null,
        isConnected: wa?.isConnected !== false,
        webhookSubscribed: Boolean(wa?.webhookSubscribed),
        lastInboundAt: lastInbound?.createdAt ?? null,
        live,
        onboardingCompleted: Boolean(wa?.onboardingCompleted),
        lastProfileSyncAt: wa?.lastProfileSyncAt ?? null,
        phone: {
          id: phone.id ?? null,
          display: phone.displayPhoneNumber ?? null,
          verifiedName: phone.verifiedName ?? null,
          qualityRating: quality,
          messagingLimitTier: phone.messagingLimitTier ?? null,
          accountMode: phone.accountMode ?? null,
          nameStatus: phone.nameStatus ?? null,
          codeVerificationStatus: phone.codeVerificationStatus ?? null,
          newNameStatus: phone.newNameStatus ?? null,
          platformType: phone.platformType ?? null,
          status: phone.status ?? null,
          throughputLevel: phone.throughputLevel ?? null,
          isOfficialBusinessAccount: Boolean(phone.isOfficialBusinessAccount),
          isOnBizApp: Boolean(phone.isOnBizApp),
        },
        business: { id: wa?.businessInfo?.id ?? null, name: wa?.businessInfo?.name ?? null },
        waba: {
          id: wa?.wabaInfo?.id ?? null,
          name: wa?.wabaInfo?.name ?? null,
          timezone: wa?.wabaInfo?.timezone ?? null,
          marketingMessagesStatus: wa?.wabaInfo?.marketingMessagesOnboardingStatus ?? null,
        },
        profile: {
          about: wa?.profile?.about ?? "",
          description: wa?.profile?.description ?? "",
          email: wa?.profile?.email ?? "",
          address: wa?.profile?.address ?? "",
          websites: wa?.profile?.websites ?? [],
          vertical: wa?.profile?.vertical ?? "",
          profilePictureUrl: wa?.profile?.profilePictureUrl ?? "",
        },
      },
      messages: {
        current: { ...current, deliveredRate: rate(current.delivered, current.sent), readRate: rate(current.read, current.sent), failedRate: rate(current.failed, current.sent) },
        previous: { ...previous, deliveredRate: rate(previous.delivered, previous.sent), readRate: rate(previous.read, previous.sent), failedRate: rate(previous.failed, previous.sent) },
        trend,
      },
      chats: { started: chats, replyWindowOpen: openChats },
      templates: {
        total: templates.reduce((total, t) => total + t.n, 0),
        approved: templateCount("APPROVED"),
        pending: templateCount("PENDING"),
        rejected: templateCount("REJECTED"),
        paused: templateCount("PAUSED") + templateCount("DISABLED"),
        draft: templateCount("DRAFT"),
      },
      cannedReplies: canned,
      campaigns: campaigns.map((c) => ({
        id: String(c._id),
        name: c.name,
        status: c.status,
        recipients: c.totalRecipients ?? 0,
        sent: c.sentCount ?? 0,
        delivered: c.deliveredCount ?? 0,
        read: c.readCount ?? 0,
        replied: c.repliedCount ?? 0,
        failed: c.failedCount ?? 0,
        createdAt: c.createdAt,
      })),
    };
  }
}

export const whatsappOverviewService = new WhatsAppOverviewService();
