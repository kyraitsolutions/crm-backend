import { escapeRegex } from "../dtos/lead-list.dto.js";
import { ClientSession, FilterQuery, UpdateQuery } from "mongoose";
import { MessageModel } from "../models/messages.model.js";
import { TMessage } from "../types/message.type.js";

export class MessageRepository {
  public async getMessagesByConversationId(
    conversationId: string,
  ): Promise<TMessage[]> {
    return MessageModel.find({ conversationId });
  }
  public async createMessage(
    payload: Partial<TMessage>,
    session?: ClientSession,
  ) {
    const message = await MessageModel.create([payload], { session });
    return message[0].toJSON();
  }
  public async createMany(payload: any[]) {
    if (!payload?.length) {
      return [];
    }
    return MessageModel.insertMany(payload);
  }
  /** Messages in one workspace whose text contains `search` (escaped), newest first, at most 200. */
  public async searchConversationIdsByMessageText(search: string, accountId: string) {
    const messages = await MessageModel.find({
      accountId,
      searchText: {
        $regex: escapeRegex(String(search).slice(0, 100)),
        $options: "i",
      },
    })
      .select("_id conversationId searchText messageId")
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    return messages;
  }

  public async updateMessage(
    filter: FilterQuery<any>,
    update: UpdateQuery<any>,
  ) {
    return MessageModel.findOneAndUpdate(
      filter,
      { $set: update },
      {
        new: true,
      },
    );
  }

  public async deleteMessagesByConversationId(conversationId: string) {
    return MessageModel.deleteMany({ conversationId });
  }

  public async deleteMessageByMessageId(messageId: string) {
    return MessageModel.deleteOne({ messageId });
  }
}
