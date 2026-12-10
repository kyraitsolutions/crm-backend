import { IntegrationProvider } from "../../../../models/integration.model.js";
import { MessageRepository } from "../../../../repositories/messages.repository.js";
import { conversationService } from "../../../../services/conversations.service.js";
import { IntegrationCredentialRepository } from "../../../integrations/repositories/integration-credential.repository.js";
import { IntegrationRepository } from "../../../integrations/repositories/integration.repository.js";
import { WhatsAppAccountRepository } from "../../account/repositories/whatsapp-account.repository.js";
import { WhatsappMessageClient } from "../client/whatsapp-message.client.js";
import { mediaService } from "./media.service.js";
import { MessagePayloadService } from "./message-payload.service.js";
import { metaPayloadService } from "./meta-payload.service.js";
import { AccountModel } from "../../../../models/accounts.model.js";
import { SubscriptionService } from "../../../../services/subscription.service.js";
import { USAGE_METRIC } from "../../../../constants/subscription.constant.js";
import { HttpError } from "../../../../utils/http.error.js";
import { WhatsappTemplateModel } from "../../templates/models/template.model.js";
import { assertTemplateParams } from "../utils/verify-template-params.js";

export class WhatsappMessageService {
  private integrationRepository = new IntegrationRepository();
  private integrationCredentialRepository =
    new IntegrationCredentialRepository();
  private whatsappAccountRepository = new WhatsAppAccountRepository();
  private whatsappMessageClient = new WhatsappMessageClient();
  private messageRepository = new MessageRepository();

  constructor() {
    this.integrationRepository = new IntegrationRepository();
    this.integrationCredentialRepository =
      new IntegrationCredentialRepository();
    this.whatsappAccountRepository = new WhatsAppAccountRepository();
    this.messageRepository = new MessageRepository();
  }

  async send(
    accountId: string,
    payload: any,
    actor?: { userId?: string; name?: string; email?: string },
  ) {
    const account = await AccountModel.findById(accountId).select("organizationId");
    if (account?.organizationId) {
      await new SubscriptionService().checkLimit(
        String(account.organizationId),
        USAGE_METRIC.WHATSAPP_MESSAGES,
      );
    }

    // 1. Find Integration
    const integration =
      await this.integrationRepository.findByAccountAndProvider(
        accountId,
        IntegrationProvider.WHATSAPP,
      );

    if (!integration) {
      throw new HttpError(424, "WhatsApp isn't connected for this account. Connect it from Integrations.", undefined, "WHATSAPP_NOT_CONNECTED");
    }

    // 2. Get Access Token
    const credential =
      await this.integrationCredentialRepository.findByIntegrationId(
        integration._id.toString(),
      );

    if (!credential?.accessToken) {
      throw new HttpError(424, "The WhatsApp connection is missing its access token. Reconnect WhatsApp from Integrations.", undefined, "WHATSAPP_TOKEN_MISSING");
    }

    // 3. Get WhatsApp Account By Phone Number Id
    const whatsappAccount =
      await this.whatsappAccountRepository.findByPhoneNumberId(
        integration?.providerResourceId,
      );

    if (!whatsappAccount) {
      throw new HttpError(424, "The connected WhatsApp number couldn't be found. Reconnect WhatsApp from Integrations.", undefined, "WHATSAPP_ACCOUNT_MISSING");
    }

    // 4. Get Or Create Conversation
    const { conversation } = await conversationService.getOrCreateConversation({
      filter: {
        accountId,
        platform: "whatsapp",
        "contact.phoneNumber": payload.to,
      },

      create: {
        accountId,
        platform: "whatsapp",
        identifiers: {
          whatsappUserId: payload.to,
        },
        contact: {
          phoneNumber: payload.to,
        },
        status: "open",
      },
    });

    if (payload.type === "template" && payload.template?.name) {
      const languageCode =
        typeof payload.template.language === "string" ? payload.template.language : payload.template.language?.code;
      const name = String(payload.template.name).toLowerCase();
      const stored =
        (await WhatsappTemplateModel.findOne({ accountId, name, ...(languageCode ? { language: languageCode } : {}) })
          .select("components")
          .lean()) ??
        (await WhatsappTemplateModel.findOne({ accountId, name }).select("components").lean());
      assertTemplateParams(stored as any, payload.template.components ?? []);
    }

    let media: any = null;

    if (
      ["image", "video", "audio", "document", "sticker"].includes(payload.type)
    ) {
      media = await mediaService.resolve({
        media: payload[payload.type],
        file: payload.file,
        phoneNumberId: whatsappAccount.phoneNumberInfo.id,
        accessToken: credential.accessToken,
      });
    }

    const metaPayload = metaPayloadService.build(payload, media);
    console.log("payload", JSON.stringify(payload, null, 2)); 

    console.log("metaPayload", JSON.stringify(metaPayload, null, 2));
   

    const result = await this.whatsappMessageClient.sendMessage({
      accessToken: credential.accessToken,
      phoneNumberId: whatsappAccount?.phoneNumberInfo?.id,
      payload: metaPayload,
    });

    const messagePayload = await MessagePayloadService.build(payload, {
      conversationId: conversation?.id,
      accountId: accountId,
      messageId: result.messages[0].id,
      media: media,
    });


    await this.messageRepository.createMessage(messagePayload as any);

    if (payload.source !== "automation" && conversation?.id) {
      try {
        // Lazy import — breaks circular init with WhatsAppLiveChatService
        const { whatsappLiveChatService } = await import(
          "../../live-chat/services/whatsapp-live-chat.service.js"
        );
        await whatsappLiveChatService.markHumanIntervention(
          String(conversation.id),
          actor?.userId
            ? {
                userId: actor.userId,
                name: actor.name,
                email: actor.email,
              }
            : undefined,
        );
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw error;
      }
    }

    if (account?.organizationId) {
      await new SubscriptionService().recordUsage(
        String(account.organizationId),
        USAGE_METRIC.WHATSAPP_MESSAGES,
      );
    }

    return {
      doc: result,
    };
  }

  async sendTypingIndicator(accountId: string, inboundMessageId: string) {
    const integration =
      await this.integrationRepository.findByAccountAndProvider(
        accountId,
        IntegrationProvider.WHATSAPP,
      );
    if (!integration) return;

    const credential =
      await this.integrationCredentialRepository.findByIntegrationId(
        integration._id.toString(),
      );
    if (!credential?.accessToken) return;

    const whatsappAccount =
      await this.whatsappAccountRepository.findByPhoneNumberId(
        integration?.providerResourceId,
      );
    const phoneNumberId = whatsappAccount?.phoneNumberInfo?.id;
    if (!phoneNumberId) return;

    await this.whatsappMessageClient.sendMessage({
      accessToken: credential.accessToken,
      phoneNumberId,
      payload: {
        messaging_product: "whatsapp",
        status: "read",
        message_id: inboundMessageId,
        typing_indicator: { type: "text" },
      },
    });
  }

  async getMedia(accountId: string, mediaId: string) {
    if (!mediaId) {
      throw HttpError.badRequest("Media ID is required.");
    }

    // 1. Find WhatsApp Integration
    const integration =
      await this.integrationRepository.findByAccountAndProvider(
        accountId,
        IntegrationProvider.WHATSAPP,
      );

    if (!integration) {
      throw new HttpError(424, "WhatsApp isn't connected for this account. Connect it from Integrations.", undefined, "WHATSAPP_NOT_CONNECTED");
    }

    // 2. Get Access Token
    const credential =
      await this.integrationCredentialRepository.findByIntegrationId(
        integration._id.toString(),
      );

    if (!credential?.accessToken) {
      throw new HttpError(424, "The WhatsApp connection is missing its access token. Reconnect WhatsApp from Integrations.", undefined, "WHATSAPP_TOKEN_MISSING");
    }

    // 3. Get Media Details From Meta
    const media = await this.whatsappMessageClient.getMedia({
      accessToken: credential.accessToken,
      mediaId,
    });

    // 4. Download Binary
    return this.whatsappMessageClient.downloadMedia({
      accessToken: credential.accessToken,
      url: media.url,
    });
  }
}
