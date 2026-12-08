import { ClientSession, isValidObjectId, type FilterQuery } from "mongoose";
import { Notification } from "../models/notification.model.js";
import { TCreateNotification, TNotification } from "../types/notification.type.js";

export const NOTIFICATION_LIST_MODULES = ["leads", "conversations", "email", "campaigns", "team", "system"] as const;
export type NotificationListModule = (typeof NOTIFICATION_LIST_MODULES)[number];

export type NotificationPageQuery = {
  page: number;
  limit: number;
  module?: NotificationListModule;
  unreadOnly?: boolean;
  search?: string;
};

/**
 * What one user may see: the organization's shared notifications plus the ones meant
 * only for them. A notification with a recipientId (e.g. "Lead assigned to you") is
 * hidden from everyone else. Missing recipientId (older rows) counts as shared.
 */
export function visibleTo(organizationId: string, userId?: string | null): FilterQuery<any> {
  if (!userId || !isValidObjectId(userId)) return { organizationId, recipientId: null };
  return { organizationId, $or: [{ recipientId: null }, { recipientId: userId }] };
}

/** Rows written before `module` existed are matched by event key or legacy type. */
function moduleQuery(module: NotificationListModule): FilterQuery<any> {
  const legacy: Record<NotificationListModule, FilterQuery<any>[]> = {
    leads: [{ eventKey: /^lead\./ }, { type: "new_lead" }],
    conversations: [{ eventKey: /^(conversation|chatbot)\./ }, { type: { $in: ["message", "chatbot", "communication"] } }],
    email: [{ eventKey: /^email\./ }],
    campaigns: [{ eventKey: /^campaign\./ }],
    team: [{ eventKey: /^team\./ }],
    system: [{ eventKey: /^(system|whatsapp)\./ }, { type: "system_alert" }],
  };
  return { $or: [{ module }, { module: null, $or: legacy[module] }] };
}

/** Same rule as moduleQuery, for grouped counts. */
export function moduleOf(row: { module?: string | null; eventKey?: string | null; type?: string | null }): string {
  if (row.module) return row.module;
  const prefix = String(row.eventKey || "").split(".")[0];
  if (prefix === "lead" || row.type === "new_lead") return "leads";
  if (prefix === "conversation" || prefix === "chatbot" || ["message", "chatbot", "communication"].includes(String(row.type))) {
    return "conversations";
  }
  if (prefix === "email") return "email";
  if (prefix === "campaign") return "campaigns";
  if (prefix === "team") return "team";
  if (prefix === "system" || prefix === "whatsapp" || row.type === "system_alert") return "system";
  return "other";
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class NotificationRepository {
  async findAll(organizationId: string, userId?: string | null): Promise<TNotification[]> {
    const docs = await Notification.find(visibleTo(organizationId, userId))
      .sort({ createdAt: -1 })
      .limit(100);
    return docs.map((doc) => doc.toJSON() as unknown as TNotification);
  }

  async countUnread(organizationId: string, userId?: string | null): Promise<number> {
    return Notification.countDocuments({ ...visibleTo(organizationId, userId), isRead: false });
  }

  /** One page for the Notifications page: filters, search, newest first. */
  async findPage(organizationId: string, userId: string | null, query: NotificationPageQuery) {
    const and: FilterQuery<any>[] = [visibleTo(organizationId, userId)];
    if (query.module) and.push(moduleQuery(query.module));
    if (query.unreadOnly) and.push({ isRead: false });
    if (query.search) {
      const pattern = new RegExp(escapeRegex(query.search), "i");
      and.push({ $or: [{ title: pattern }, { description: pattern }] });
    }
    const filter = and.length === 1 ? and[0] : { $and: and };
    const [docs, total] = await Promise.all([
      Notification.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit),
      Notification.countDocuments(filter),
    ]);
    return { docs: docs.map((doc) => doc.toJSON() as unknown as TNotification), total };
  }

  /** Unread count per module (for the category list). */
  async unreadByModule(organizationId: string, userId: string | null): Promise<Record<string, number>> {
    const rows: { _id: { module?: string; eventKey?: string; type?: string }; count: number }[] = await Notification.aggregate([
      { $match: { ...visibleTo(organizationId, userId), isRead: false } },
      { $group: { _id: { module: "$module", eventKey: "$eventKey", type: "$type" }, count: { $sum: 1 } } },
    ]);
    const counts: Record<string, number> = {};
    for (const row of rows) {
      const module = moduleOf(row._id);
      counts[module] = (counts[module] || 0) + row.count;
    }
    return counts;
  }

  async findAccountsByIds(accountIds: string[]): Promise<TNotification[] | null> {
    return await Notification.find({ _id: { $in: accountIds } });
  }
  async findOne(accountId: string): Promise<TNotification | null> {
    return await Notification.findOne({ _id: accountId }).select("-userId");
  }
  async create(
    data: TCreateNotification,
    session?: ClientSession,
  ): Promise<TNotification> {
    return (
      await Notification.create([data], { session })
    )[0].toJSON() as unknown as TNotification;
  }

  async delete(id: string): Promise<boolean | null> {
    return await Notification.findByIdAndDelete(id);
  }

  async findByTypeIdAndUpdate(
    data: TCreateNotification,
    session?: ClientSession,
  ): Promise<TNotification> {
    return (
      await Notification.findOneAndUpdate(
      {
        organizationId: data.organizationId,
        type: data.type,
        typeId: data.typeId,
      },
      {
        $set: {
          title: data.title,
          description: data.description,
          channelType: data.channelType,
          accountId: data.accountId,
          meta: data.meta,
          updatedAt: new Date(),
          isRead: false,
          readAt: null,
        },

        $inc: {
          unreadCount: 1,
        },
      },
      {
        new: true,
        upsert: true,
        session,
        setDefaultsOnInsert: true,
      },
    )
    )?.toJSON() as unknown as TNotification;
  }

  async markAsRead(id: string, organizationId: string, userId?: string | null) {
    if (!isValidObjectId(id)) return null;
    return Notification.findOneAndUpdate(
      { _id: id, ...visibleTo(organizationId, userId) },
      { $set: { isRead: true, readAt: new Date() } },
      { new: true },
    );
  }

  /** Marks read only what this user can see (not other people's personal notifications). */
  async markAllAsRead(organizationId: string, userId?: string | null) {
    await Notification.updateMany(
      { ...visibleTo(organizationId, userId), isRead: false },
      { $set: { isRead: true, readAt: new Date() } },
    );
  }
}
