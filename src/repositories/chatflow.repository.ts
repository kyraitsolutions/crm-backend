import mongoose from "mongoose";
import { ChatFlow } from "../models/chatflow.model.js";
import { ChatbotModel } from "../models/chatbot.model.js";
import { WhatsAppLiveChatSettingsModel } from "../modules/whatsapp/live-chat/models/whatsapp-live-chat-settings.model.js";
import type { TChatflowStatus, TChatflowUpdate } from "../dtos/chatflow.schema.js";
import { TChatFlow } from "../types/chatflow.type.js";

const oid = (id: string) => new mongoose.Types.ObjectId(id);
const live = { isDeleted: { $ne: true } };

export type TChatflowUsage = { chatbots: { id: string; name: string }[]; whatsapp: boolean };

/** Every query is scoped to a workspace: an id alone never finds, changes or deletes a flow. */
export class ChatFlowRepository {
  async countDocument(accountId: string): Promise<number> {
    return await ChatFlow.countDocuments({ accountId: oid(accountId), ...live });
  }

  async createChatFlow(data: Partial<TChatFlow> | Record<string, unknown>): Promise<TChatFlow | null> {
    const chatflow = await ChatFlow.create([data]);
    return chatflow[0].toJSON() as unknown as TChatFlow;
  }

  /** One page, newest edit first, plus a count per status for the same search. */
  async findPage(
    accountId: string,
    options: { page: number; limit: number; search?: string; status?: TChatflowStatus; summary?: boolean },
  ) {
    const base: Record<string, unknown> = { accountId: oid(accountId), ...live };
    if (options.search) base.$or = [{ name: { $regex: options.search, $options: "i" } }, { description: { $regex: options.search, $options: "i" } }];
    const filter = options.status ? { ...base, status: options.status } : base;

    const query = ChatFlow.find(filter)
      .sort({ updatedAt: -1, _id: -1 })
      .skip((options.page - 1) * options.limit)
      .limit(options.limit);
    if (options.summary) query.select("-edges -nodes");

    const [docs, total, byStatus] = await Promise.all([
      query,
      ChatFlow.countDocuments(filter),
      ChatFlow.aggregate<{ _id: string; n: number }>([{ $match: base }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    ]);

    // Step counts without sending every node back.
    let steps = new Map<string, number>();
    if (options.summary && docs.length) {
      const rows = await ChatFlow.aggregate<{ _id: mongoose.Types.ObjectId; steps: number }>([
        { $match: { _id: { $in: docs.map((d) => d._id) } } },
        { $project: { steps: { $size: { $ifNull: ["$nodes", []] } } } },
      ]);
      steps = new Map(rows.map((r) => [String(r._id), r.steps]));
    }

    const counts = { all: 0, draft: 0, published: 0, archived: 0 } as Record<string, number>;
    for (const row of byStatus) {
      counts[row._id] = row.n;
      counts.all += row.n;
    }
    return {
      docs: docs.map((d) => {
        const json = d.toJSON() as Record<string, unknown>;
        if (options.summary) {
          delete json.nodes;
          json.steps = steps.get(String(d._id)) ?? 0;
        }
        return json;
      }),
      total,
      counts,
    };
  }

  async findChatFlowById(accountId: string, chatflowId: string): Promise<TChatFlow | null> {
    return await ChatFlow.findOne({ accountId: oid(accountId), _id: oid(chatflowId), ...live });
  }

  /** The workspace a flow belongs to (for the old routes that only carry the flow id). */
  async findAccountIdOf(chatflowId: string): Promise<string | null> {
    const row = await ChatFlow.findOne({ _id: oid(chatflowId), ...live }).select("accountId").lean<{ accountId?: unknown }>();
    return row?.accountId ? String(row.accountId) : null;
  }

  async updateChatFlow(accountId: string, chatflowId: string, data: TChatflowUpdate, userId?: string): Promise<TChatFlow | null> {
    const $set: Record<string, unknown> = { ...data };
    if (userId && mongoose.isValidObjectId(userId)) $set.lastEditedBy = oid(userId);
    if (data.status) {
      $set.isPublished = data.status === "published";
      if (data.status === "published") $set.publishedAt = new Date();
    }
    return await ChatFlow.findOneAndUpdate(
      { accountId: oid(accountId), _id: oid(chatflowId), ...live },
      { $set, $inc: { version: 1 } },
      { new: true, runValidators: true },
    );
  }

  async deleteChatFlow(accountId: string, chatflowId: string): Promise<TChatFlow | null> {
    return await ChatFlow.findOneAndDelete({ accountId: oid(accountId), _id: oid(chatflowId) });
  }

  /** Who uses each flow: website chatbots and WhatsApp auto-reply. */
  async usage(accountId: string, chatflowIds: string[]): Promise<Map<string, TChatflowUsage>> {
    const ids = chatflowIds.filter((id) => mongoose.isValidObjectId(id)).map(oid);
    const out = new Map<string, TChatflowUsage>(chatflowIds.map((id) => [id, { chatbots: [], whatsapp: false }]));
    if (!ids.length) return out;
    const [bots, wa] = await Promise.all([
      ChatbotModel.find({ accountId: oid(accountId), flowId: { $in: ids } }).select("name flowId").lean<{ _id: unknown; name?: string; flowId?: unknown }[]>(),
      WhatsAppLiveChatSettingsModel.find({ accountId: oid(accountId), "autoResolve.chatFlowId": { $in: ids } })
        .select("autoResolve.chatFlowId")
        .lean<{ autoResolve?: { chatFlowId?: unknown } }[]>(),
    ]);
    for (const bot of bots) out.get(String(bot.flowId))?.chatbots.push({ id: String(bot._id), name: bot.name || "Chatbot" });
    for (const row of wa) {
      const entry = out.get(String(row.autoResolve?.chatFlowId));
      if (entry) entry.whatsapp = true;
    }
    return out;
  }

  /** After a delete: chatbots drop the flow, WhatsApp auto-reply by this flow switches off. */
  async detach(accountId: string, chatflowId: string) {
    const id = oid(chatflowId);
    await Promise.all([
      ChatbotModel.updateMany({ accountId: oid(accountId), flowId: id }, { $unset: { flowId: 1 } }),
      WhatsAppLiveChatSettingsModel.updateMany(
        { accountId: oid(accountId), "autoResolve.chatFlowId": id },
        { $set: { "autoResolve.chatFlowId": null, "autoResolve.enabled": false } },
      ),
    ]);
  }
}
