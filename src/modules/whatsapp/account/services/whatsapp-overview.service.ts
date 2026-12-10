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
import { buildDailyTrend, DAY_MS, parsePeriod, safeTimeZone } from "../utils/whatsapp-overview.utils.js";

export { OVERVIEW_PERIODS, type TOverviewPeriod } from "../utils/whatsapp-overview.utils.js";

// Settings › WhatsApp › Overview: one call for the page. The connected number and its health
// (quality, messaging tier, name review, webhook), message figures for the chosen period with
// the period before for comparison, a daily trend, and counts that point to the other pages
// (templates by status, saved replies, recent campaigns). Never returns tokens.

type Lean = Record<string, any>;

type Counts = { sent: number; delivered: number; read: number; failed: number; received: number };

const oid = (id: string) => new Types.ObjectId(id);

const rate = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

export class WhatsAppOverviewService {
  constructor(private whatsappRepo = new WhatsAppAccountRepository()) {}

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

  async overview(accountId: string, actor: { organizationId?: unknown }, options: { days?: unknown; tz?: unknown } = {}, now = new Date()) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const account = oid(accountId);
    const days = parsePeriod(options.days);
    const timezone = safeTimeZone(options.tz);
    const from = new Date(now.getTime() - days * DAY_MS);
    const previousFrom = new Date(from.getTime() - days * DAY_MS);

    const integration = await IntegrationModel.findOne({
      accountId: account,
      provider: IntegrationProvider.WHATSAPP,
      status: IntegrationStatus.CONNECTED,
    }).lean<Lean>();
    if (!integration) {
      throw new HttpError(424, "WhatsApp isn't connected for this workspace.", undefined, "WHATSAPP_NOT_CONNECTED");
    }

    const waAccount = await this.whatsappRepo.findByIntegrationId(String(integration._id));
    const wa = (waAccount && typeof (waAccount as Lean).toObject === "function" ? (waAccount as Lean).toObject() : waAccount) as Lean | null;

    const [current, previous, trendRows, chats, openChats, templates, canned, campaigns] = await Promise.all([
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
        webhookSubscribed: Boolean(wa?.webhookSubscribed),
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
          isOfficialBusinessAccount: Boolean(phone.isOfficialBusinessAccount),
          isOnBizApp: Boolean(phone.isOnBizApp),
        },
        business: { id: wa?.businessInfo?.id ?? null, name: wa?.businessInfo?.name ?? null },
        waba: { id: wa?.wabaInfo?.id ?? null, name: wa?.wabaInfo?.name ?? null, timezone: wa?.wabaInfo?.timezone ?? null },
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
