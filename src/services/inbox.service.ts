import { Types } from "mongoose";

import { emitToAccount } from "../config/wsServer/wsEmitter.js";
import {
  buildInboxFilter,
  displayName,
  INBOX_PLATFORMS,
  replyWindow,
  searchRegex,
  snippet,
  windowFilter,
  type InboxListQuery,
  type InboxMessagesQuery,
  type InboxUpdate,
} from "../dtos/inbox.dto.js";
import { ConversationNoteModel } from "../models/conversation-note.model.js";
import { ConversationModel } from "../models/conversations.model.js";
import { MessageModel } from "../models/messages.model.js";
import { OrganizationMember } from "../models/organizationMember.model.js";
import { UserModel } from "../models/user.model.js";
import { UserProfileModel } from "../models/userProfile.model.js";
import { HttpError } from "../utils/http.error.js";
import { conversationService } from "./conversations.service.js";
import { dashboardService } from "./dashboard.service.js";

/**
 * Inbox API (Figma "N6 Inbox"). Every call checks the workspace belongs to the caller's
 * organisation (routes check the permission). Lists return only the fields the list
 * shows; messages come in pages, newest first.
 */

type Actor = { id?: string | null; name?: string | null; email?: string | null; organizationId?: unknown };

// What a list row needs; the full conversation (follow-ups, metadata…) loads with the chat.
const LIST_FIELDS = {
  accountId: 1,
  visitorId: 1,
  platform: 1,
  status: 1,
  lastMessage: 1,
  contact: 1,
  unreadCount: 1,
  customerWindowExpiresAt: 1,
  tags: 1,
  isBlocked: 1,
  identifiers: 1,
  "metadata.liveChat": 1,
  createdAt: 1,
  updatedAt: 1,
} as const;

const withId = <T extends { _id?: unknown }>(doc: T) => {
  const { _id, ...rest } = doc;
  return { ...rest, id: String(_id) };
};

export class InboxService {
  private async conversationOr404(accountId: string, conversationId: string) {
    if (!Types.ObjectId.isValid(conversationId)) throw HttpError.notFound("Conversation not found", undefined, "CONVERSATION_NOT_FOUND");
    const conversation = await ConversationModel.findOne({ _id: conversationId, accountId, isDeleted: false }).lean();
    if (!conversation) throw HttpError.notFound("Conversation not found", undefined, "CONVERSATION_NOT_FOUND");
    return conversation as Record<string, any>;
  }

  async list(accountId: string, actor: Actor, q: InboxListQuery) {
    await dashboardService.assertAccount(accountId, actor.organizationId);

    const and: Record<string, unknown>[] = [];
    const matches = new Map<string, { text: string; messageId: string }>();
    if (q.search) {
      const regex = searchRegex(q.search);
      // Message text: this workspace only, newest first, bounded.
      const hits = await MessageModel.find({ accountId: new Types.ObjectId(accountId), searchText: regex })
        .select("conversationId messageId searchText")
        .sort({ createdAt: -1 })
        .limit(200)
        .lean<{ conversationId: unknown; messageId?: string; searchText?: string }[]>();
      for (const hit of hits) {
        const key = String(hit.conversationId);
        if (!matches.has(key)) matches.set(key, { text: String(hit.searchText || ""), messageId: String(hit.messageId || "") });
      }
      and.push({
        $or: [
          { "contact.name": regex },
          { "contact.phoneNumber": regex },
          { "contact.email": regex },
          { "lastMessage.text": regex },
          { _id: { $in: [...matches.keys()].map((id) => new Types.ObjectId(id)) } },
        ],
      });
    }

    const now = new Date();
    const scoped = (filter: Record<string, unknown>, extra: (Record<string, unknown> | null)[] = []) => {
      const parts = [...and, ...extra.filter((x): x is Record<string, unknown> => !!x)];
      return parts.length ? { $and: [filter, ...parts] } : filter;
    };
    const win = (window: InboxListQuery["window"]) => windowFilter({ window, within: q.within, waiting: q.waiting, now });
    const own = win(q.window);
    const filter = scoped(buildInboxFilter({ accountId, userId: actor.id, view: q.view, platform: q.platform }), [own]);
    const allChannels = scoped(buildInboxFilter({ accountId, userId: actor.id, view: q.view }), [own]);
    // Window tab counts follow the channel, view and search (not the window tab itself).
    const forWindow = (window: InboxListQuery["window"]) =>
      ConversationModel.countDocuments(scoped(buildInboxFilter({ accountId, userId: actor.id, view: q.view, platform: q.platform }), [win(window)]));
    const skip = (q.page - 1) * q.limit;
    // Expiring soon: least time left first.
    const sort: Record<string, 1 | -1> = q.window === "expiring" ? { customerWindowExpiresAt: 1, _id: 1 } : { updatedAt: -1 };

    const [rows, total, perChannel, unread, unassigned, mine, active, expiring, expired] = await Promise.all([
      ConversationModel.find(filter).select(LIST_FIELDS).sort(sort).skip(skip).limit(q.limit).lean(),
      ConversationModel.countDocuments(filter),
      ConversationModel.aggregate<{ _id: string; n: number }>([{ $match: allChannels }, { $group: { _id: "$platform", n: { $sum: 1 } } }]),
      ConversationModel.countDocuments(scoped(buildInboxFilter({ accountId, userId: actor.id, view: "unread", platform: q.platform }), [own])),
      ConversationModel.countDocuments(scoped(buildInboxFilter({ accountId, userId: actor.id, view: "unassigned", platform: q.platform }), [own])),
      ConversationModel.countDocuments(scoped(buildInboxFilter({ accountId, userId: actor.id, view: "mine", platform: q.platform }), [own])),
      forWindow("active"),
      forWindow("expiring"),
      forWindow("expired"),
    ]);

    const docs = rows.map((row: Record<string, any>) => {
      const match = matches.get(String(row._id));
      return {
        ...withId(row),
        window: replyWindow(row.platform, row.customerWindowExpiresAt, now),
        searchPreview: match?.text ? snippet(match.text, q.search) : null,
        matchedMessageId: match?.messageId || null,
      };
    });

    const channels: Record<string, number> = {};
    let all = 0;
    for (const { _id, n } of perChannel) {
      if (!INBOX_PLATFORMS.includes(_id as never)) continue;
      channels[_id] = n;
      all += n;
    }

    return {
      docs,
      counts: { all, channels, unread, unassigned, mine, window: { active, expiring, expired, within: q.within } },
      meta: { page: q.page, limit: q.limit, totalDocs: total, hasNextPage: skip + docs.length < total },
    };
  }

  async getOne(accountId: string, actor: Actor, conversationId: string) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const conversation = await this.conversationOr404(accountId, conversationId);
    return { ...withId(conversation), window: replyWindow(conversation.platform, conversation.customerWindowExpiresAt) };
  }

  /**
   * One page of the timeline: `limit` messages before `before` (newest page when absent),
   * oldest first, with the notes and events from the same stretch of time. Opening the
   * newest page marks the chat read.
   */
  async messages(accountId: string, actor: Actor, conversationId: string, q: InboxMessagesQuery) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const conversation = await this.conversationOr404(accountId, conversationId);
    const id = new Types.ObjectId(conversationId);

    const rows = await MessageModel.find({ conversationId: id, ...(q.before && { createdAt: { $lt: q.before } }) })
      .sort({ createdAt: -1 })
      .limit(q.limit + 1)
      .lean();
    const hasMore = rows.length > q.limit;
    const page = (hasMore ? rows.slice(0, q.limit) : rows).reverse();
    const oldest = page[0]?.createdAt as Date | undefined;

    const noteRange: Record<string, Date> = {};
    if (hasMore && oldest) noteRange.$gte = oldest;
    if (q.before) noteRange.$lt = q.before;
    const notes = await ConversationNoteModel.find({ conversationId: id, ...(Object.keys(noteRange).length && { createdAt: noteRange }) })
      .sort({ createdAt: 1 })
      .limit(200)
      .lean();

    if (!q.before && Number(conversation.unreadCount) > 0) {
      await ConversationModel.updateOne({ _id: id, accountId }, { $set: { unreadCount: 0 } });
    }

    return {
      docs: page.map((m: Record<string, any>) => ({ ...withId(m), id: String(m._id) })),
      notes: notes.map((n: Record<string, any>) => withId(n)),
      hasMore,
      nextBefore: hasMore && oldest ? new Date(oldest).toISOString() : null,
    };
  }

  async markRead(accountId: string, actor: Actor, conversationId: string) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    await this.conversationOr404(accountId, conversationId);
    await ConversationModel.updateOne({ _id: conversationId, accountId }, { $set: { unreadCount: 0 } });
    return { id: conversationId, unreadCount: 0 };
  }

  async addNote(accountId: string, actor: Actor, conversationId: string, text: string) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    await this.conversationOr404(accountId, conversationId);
    const author = await this.person(actor.id);
    const note = await ConversationNoteModel.create({
      accountId,
      conversationId,
      kind: "note",
      text,
      authorId: actor.id && Types.ObjectId.isValid(actor.id) ? actor.id : null,
      authorName: author?.name || actor.name || "",
    });
    const doc = note.toJSON();
    emitToAccount(accountId, "INBOX_NOTE", { note: doc });
    return doc;
  }

  async update(accountId: string, actor: Actor, conversationId: string, body: InboxUpdate) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const before = await this.conversationOr404(accountId, conversationId);
    const me = await this.person(actor.id);
    const events: string[] = [];

    // Status goes through the existing rules (configured statuses, "closed" automations).
    if (body.status !== undefined) {
      await conversationService.updateConversationProfile(accountId, conversationId, { status: body.status }, actor.organizationId ? String(actor.organizationId) : undefined);
      if (String(before.status || "").toLowerCase() !== body.status.toLowerCase()) events.push(`Status changed to ${body.status}`);
    }

    const $set: Record<string, unknown> = {};
    const $unset: Record<string, 1> = {};

    if (body.assigneeId !== undefined) {
      if (body.assigneeId === null) {
        for (const key of ["assigneeId", "assigneeName", "assigneeEmail", "pendingRequest"]) $unset[`metadata.liveChat.${key}`] = 1;
        events.push("Conversation unassigned");
      } else {
        const member = await OrganizationMember.findOne({ userId: body.assigneeId, organizationId: actor.organizationId }).select("_id").lean();
        if (!member) throw HttpError.badRequest("That person isn't in your team.", undefined, "INBOX_INVALID");
        const person = await this.person(body.assigneeId);
        // Same fields as "take over" in WhatsApp live chat: a person now owns the chat and the bot pauses.
        Object.assign($set, {
          "metadata.liveChat.assigneeId": body.assigneeId,
          "metadata.liveChat.assigneeName": person?.name || "Teammate",
          "metadata.liveChat.assigneeEmail": person?.email || "",
          "metadata.liveChat.humanIntervened": true,
          "metadata.liveChat.autoResolveActive": false,
          "metadata.liveChat.intervenedAt": new Date(),
        });
        $unset["metadata.liveChat.pendingRequest"] = 1;
        $unset["metadata.liveChat.escalationReason"] = 1;
        events.push(`Conversation assigned to ${person?.name || "a teammate"}`);
      }
    }

    if (body.isBlocked !== undefined && Boolean(before.isBlocked) !== body.isBlocked) {
      $set.isBlocked = body.isBlocked;
      events.push(body.isBlocked ? "Contact blocked" : "Contact unblocked");
    }

    if (Object.keys($set).length || Object.keys($unset).length) {
      await ConversationModel.updateOne(
        { _id: conversationId, accountId, isDeleted: false },
        { ...(Object.keys($set).length && { $set }), ...(Object.keys($unset).length && { $unset }) },
      );
    }

    const created = events.length
      ? await ConversationNoteModel.insertMany(
          events.map((text) => ({ accountId, conversationId, kind: "event", text, authorId: actor.id && Types.ObjectId.isValid(actor.id) ? actor.id : null, authorName: me?.name || "" })),
        )
      : [];

    const after = await this.conversationOr404(accountId, conversationId);
    const conversation = { ...withId(after), window: replyWindow(after.platform, after.customerWindowExpiresAt) };
    emitToAccount(accountId, "CONVERSATION_UPDATED", { conversation });
    for (const note of created) emitToAccount(accountId, "INBOX_NOTE", { note: note.toJSON() });
    return conversation;
  }

  private async person(userId?: string | null) {
    if (!userId || !Types.ObjectId.isValid(userId)) return null;
    const [user, profile] = await Promise.all([
      UserModel.findById(userId).select("email").lean<{ email?: string }>(),
      UserProfileModel.findOne({ userId }).select("firstName lastName").lean<{ firstName?: string; lastName?: string }>(),
    ]);
    return { name: displayName(profile?.firstName, profile?.lastName, user?.email), email: user?.email || "" };
  }
}

export const inboxService = new InboxService();
