import { Types } from "mongoose";

import { ChatbotModel } from "../../../models/chatbot.model.js";
import { ConversationModel } from "../../../models/conversations.model.js";
import { FormModel } from "../../../models/form.model.js";
import { IntegrationModel, IntegrationProvider, IntegrationStatus } from "../../../models/integration.model.js";
import { LeadModel } from "../../../models/lead.model.js";
import { dashboardService } from "../../../services/dashboard.service.js";
import { MetaAccountRepository } from "../../meta/account/repositories/meta-account.repository.js";
import { WebhookTokenModel } from "../../webhook/models/webhookToken.model.js";
import { WhatsAppAccountRepository } from "../../whatsapp/account/repositories/whatsapp-account.repository.js";
import { getStoredFacebookPages, toPublicMetaAccount } from "../utils/meta-account.utils.js";

// Settings › Integrations: one call for the whole page. For each integration this workspace
// can use: is it connected, to what (number, pages, accounts, tokens), and what it brought in
// over the last 30 days. Never returns tokens or secrets.

type Actor = { organizationId?: unknown };
type Lean = Record<string, any>;

export type TIntegrationState = "connected" | "not_connected" | "built_in" | "needs_attention";

const DAY_MS = 86_400_000;
const oid = (id: string) => new Types.ObjectId(id);

export class IntegrationHubService {
  constructor(
    private whatsappRepo = new WhatsAppAccountRepository(),
    private metaRepo = new MetaAccountRepository(),
  ) {}

  async overview(accountId: string, actor: Actor, now = new Date()) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const account = oid(accountId);
    const since = new Date(now.getTime() - 30 * DAY_MS);

    const [integrations, leadsBySource, chatsByChannel, chatbots, forms, tokens] = await Promise.all([
      IntegrationModel.find({ accountId: account }).sort({ connectedAt: -1 }).lean<Lean[]>(),
      LeadModel.aggregate<{ _id: string; n: number }>([
        { $match: { accountId: account, createdAt: { $gte: since }, isDeleted: { $ne: true } } },
        { $group: { _id: "$source.name", n: { $sum: 1 } } },
      ]),
      ConversationModel.aggregate<{ _id: string; n: number }>([
        { $match: { accountId: account, createdAt: { $gte: since } } },
        { $group: { _id: "$platform", n: { $sum: 1 } } },
      ]),
      ChatbotModel.find({ accountId: account }).select("status").lean<Lean[]>(),
      FormModel.find({ accountId: account }).select("status").lean<Lean[]>(),
      WebhookTokenModel.find({ accountId: account }).select("isActive lastUsedAt name tokenPrefix").lean<Lean[]>(),
    ]);

    const leads = (source: string) => leadsBySource.find((row) => row._id === source)?.n ?? 0;
    const chats = (platform: string) => chatsByChannel.find((row) => row._id === platform)?.n ?? 0;
    const live = (provider: IntegrationProvider) => integrations.find((i) => i.provider === provider && i.status === IntegrationStatus.CONNECTED) ?? null;

    // WhatsApp
    const wa = live(IntegrationProvider.WHATSAPP);
    const waAccount = wa ? await this.whatsappRepo.findByIntegrationId(String(wa._id)) : null;
    const waDoc = (waAccount && typeof (waAccount as Lean).toObject === "function" ? (waAccount as Lean).toObject() : waAccount) as Lean | null;
    const quality = waDoc?.phoneNumberInfo?.qualityRating ? String(waDoc.phoneNumberInfo.qualityRating).toUpperCase() : null;

    // Facebook + Instagram (one Meta connection)
    const fb = live(IntegrationProvider.FACEBOOK) ?? live(IntegrationProvider.INSTAGRAM);
    const meta = fb ? toPublicMetaAccount(await this.metaRepo.findByIntegrationId(String(fb._id))) : null;
    const pages = meta ? getStoredFacebookPages(meta) : [];
    const instagram = pages.filter((page) => page.instagram?.id).map((page) => ({ id: page.instagram!.id, username: page.instagram!.username, name: page.instagram!.name, pageName: page.name }));
    const unsubscribed = pages.filter((page) => !page.webhookSubscribed).length;

    const activeTokens = tokens.filter((t) => t.isActive !== false);
    const lastUsed = tokens.map((t) => t.lastUsedAt).filter(Boolean).sort((a, b) => +new Date(b) - +new Date(a))[0] ?? null;

    return {
      checkedAt: now,
      items: {
        whatsapp: {
          status: (wa ? (quality === "RED" ? "needs_attention" : "connected") : "not_connected") as TIntegrationState,
          integrationId: wa ? String(wa._id) : null,
          connectedAt: wa?.connectedAt ?? null,
          details: waDoc
            ? {
                phone: waDoc.phoneNumberInfo?.displayPhoneNumber ?? null,
                verifiedName: waDoc.phoneNumberInfo?.verifiedName ?? null,
                qualityRating: quality,
                messagingLimit: waDoc.phoneNumberInfo?.messagingLimitTier ?? null,
                business: waDoc.businessInfo?.name ?? null,
                waba: waDoc.wabaInfo?.name ?? null,
              }
            : null,
          stats: { chats30d: chats("whatsapp"), leads30d: leads("whatsapp") },
        },
        facebook: {
          status: (fb ? (pages.length && unsubscribed === pages.length ? "needs_attention" : "connected") : "not_connected") as TIntegrationState,
          integrationId: fb ? String(fb._id) : null,
          connectedAt: fb?.connectedAt ?? null,
          details: meta
            ? {
                pages: pages.map((page) => ({ id: page.id, name: page.name, picture: page.picture, webhookSubscribed: !!page.webhookSubscribed, active: page.id === meta.activePageId })),
                pagesWithoutLeads: unsubscribed,
              }
            : null,
          stats: { leads30d: leads("facebook"), chats30d: chats("messenger") },
        },
        instagram: {
          status: (instagram.length ? "connected" : "not_connected") as TIntegrationState,
          integrationId: instagram.length && fb ? String(fb._id) : null,
          connectedAt: instagram.length ? (fb?.connectedAt ?? null) : null,
          details: instagram.length ? { accounts: instagram } : null,
          stats: { chats30d: chats("instagram"), leads30d: leads("instagram") },
        },
        website_chat: {
          status: "built_in" as TIntegrationState,
          details: { chatbots: chatbots.length, live: chatbots.filter((bot) => bot.status !== false).length },
          stats: { chats30d: chats("chatbot"), leads30d: leads("chatbot") + leads("website") },
        },
        lead_forms: {
          status: "built_in" as TIntegrationState,
          details: { forms: forms.length, live: forms.filter((form) => form.status !== false).length },
          stats: { leads30d: leads("webform") },
        },
        webhooks: {
          status: (activeTokens.length ? "connected" : "not_connected") as TIntegrationState,
          details: { tokens: tokens.length, active: activeTokens.length, lastUsedAt: lastUsed },
          stats: { leads30d: leads("webhook") },
        },
        email: {
          status: "built_in" as TIntegrationState,
          // Sent through Kyra's own Amazon SES sender; "send from your domain" comes later.
          details: { sender: "kyra", customDomain: null },
          stats: {},
        },
      },
    };
  }
}

export const integrationHubService = new IntegrationHubService();
