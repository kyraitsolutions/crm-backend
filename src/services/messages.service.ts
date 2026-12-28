import { HttpError } from "../utils/http.error.js";
import mongoose from "mongoose";
import { emitToAccount } from "../config/wsServer/wsEmitter.js";
import { ConversationRepository } from "../repositories/conversations.repository.js";
import { MessageRepository } from "../repositories/messages.repository.js";
import { buildMessageSearchText } from "../utils/buildMessageSearchTextPayload.js";
import { TPaginatedResponse } from "../types/api-response.type.js";
import { TMessage } from "../types/message.type.js";
import { notificationService } from "../container.js";
import { AccountRepository } from "../repositories/account.repository.js";

export class MessageService {
  private messageRepository: MessageRepository;
  private conversationRepository = new ConversationRepository();
  private accountRepository = new AccountRepository();

  constructor() {
    this.messageRepository = new MessageRepository();
  }

  /**
   * Public history for the website chat widget (no login). Only chat-bot conversations
   * are served: WhatsApp / Instagram chats are read through the signed-in inbox API
   * (/account/:accountId/inbox/...). Capped at the latest 200 messages.
   */
  public async getMessagesByConversationId(
    conversationId: string,
  ): Promise<TPaginatedResponse<TMessage>> {
    if (!mongoose.Types.ObjectId.isValid(conversationId)) {
      throw HttpError.notFound("Conversation not found");
    }
    const { ConversationModel } = await import("../models/conversations.model.js");
    const conversation = await ConversationModel.findOne({ _id: conversationId, isDeleted: false })
      .select("platform")
      .lean<{ platform?: string }>();
    if (!conversation || conversation.platform !== "chatbot") {
      throw HttpError.notFound("Conversation not found");
    }
    const { MessageModel } = await import("../models/messages.model.js");
    const latest = await MessageModel.find({ conversationId })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    return { docs: latest.reverse() as unknown as TMessage[] };
  }
  public async saveMessage(payload: any) {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const searchText = buildMessageSearchText(payload);
      const messagePayload = {
        ...payload,
        searchText,
      };

      const message = await this.messageRepository.createMessage(
        messagePayload,
        session,
      );

      const conversation = await this.conversationRepository.updateConversation(
        messagePayload.conversationId,
        messagePayload,
        {
          session,
        },
      );

      emitToAccount(payload.accountId, "NEW_MESSAGE", {
        message,
        conversation,
      });

      if (payload.direction === "inbound") {
        const accountId = String(payload.accountId || "");
        const account = await this.accountRepository.findOne(accountId);
        const convo = conversation as any;
        const preview =
          payload?.text?.body ||
          payload?.searchText ||
          convo?.lastMessage?.text ||
          "";
        // Blocked in the inbox: keep the message, but don't alert anyone.
        if (account?.organizationId && !convo?.isBlocked) {
          const assigneeId =
            convo?.metadata?.liveChat?.assigneeId ||
            convo?.assigneeId ||
            null;
          await notificationService.notifyConversation({
            organizationId: String(account.organizationId),
            accountId,
            conversationId: String(payload.conversationId || convo?.id || ""),
            platform: String(payload.platform || convo?.platform || "whatsapp"),
            isNew: false,
            phone: convo?.contact?.phoneNumber,
            contactName: convo?.contact?.name,
            preview: String(preview).slice(0, 140),
            assigneeId: assigneeId ? String(assigneeId) : null,
            // Same number as the inbox badge (unread messages in this chat)
            unreadCount: Number(convo?.unreadCount) || undefined,
          });
        }
      } else if (payload.direction === "outbound") {
        // Allow a future unanswered-SLA alert after the next customer message.
        const { ConversationModel } = await import(
          "../models/conversations.model.js"
        );
        await ConversationModel.updateOne(
          { _id: payload.conversationId },
          { $unset: { "metadata.notificationSlaNotifiedAt": 1 } },
        ).session(session);
      }

      await session.commitTransaction();
      return message;
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      await session.endSession();
    }
  }

  public async updateMessage(messageId: string, payload: any) {
    const message = await this.messageRepository.updateMessage(
      { messageId: messageId },
      payload,
    );

    if (!message) throw HttpError.notFound("Message not found");

    const conversation = await this.conversationRepository.updateConversation(
      String(message.conversationId),
      {
        messageId: String(message.messageId),
        type: message.type,
        body: message.body,
        status: message.status,
        from: message.from,
      },
    );

    emitToAccount(String(message?.accountId), "UPDATE_MESSAGE", {
      message: message.toJSON(),
      conversation,
    });

    return message;
  }

  public async deleteMessage(messageId: string) {
    const message =
      await this.messageRepository.deleteMessageByMessageId(messageId);
    return message;
  }
}
