import { Types } from "mongoose";

import { emitToAccount } from "../config/wsServer/wsEmitter.js";
import {
  minutesLeftLabel,
  phoneTailRegex,
  sortFollowUps,
  type FollowUpCreate,
  type FollowUpEntity,
  type FollowUpUpdate,
} from "../dtos/follow-up.dto.js";
import { displayName, WINDOW_PLATFORMS } from "../dtos/inbox.dto.js";
import { ConversationNoteModel } from "../models/conversation-note.model.js";
import { ConversationModel } from "../models/conversations.model.js";
import { LeadModel } from "../models/lead.model.js";
import { OrganizationMember } from "../models/organizationMember.model.js";
import { Task } from "../models/tasks.model.js";
import { UserModel } from "../models/user.model.js";
import { UserProfileModel } from "../models/userProfile.model.js";
import { AccountModel } from "../models/accounts.model.js";
import { notificationDispatchService } from "../modules/notifications/services/notification-dispatch.service.js";
import { HttpError } from "../utils/http.error.js";
import logger from "../utils/logger.js";
import { dashboardService } from "./dashboard.service.js";

/**
 * Follow-ups (Tasks on a lead or a chat) and the link between a lead and its chats.
 * A lead and a chat belong together when the phone (last 10 digits) or email matches, so
 * a follow-up set in the inbox shows on the lead and the other way round. A sweep sends
 * "Follow-up due" when the time comes, and "reply window closing" an hour before a
 * waiting WhatsApp/Instagram chat can no longer be answered freely.
 */

type Actor = { id?: string | null; organizationId?: unknown };
type Lean = Record<string, any>;

const OPEN = ["pending", "in_progress"];
const notFound = () => HttpError.notFound("Not found", undefined, "FOLLOW_UP_NOT_FOUND");
const oid = (id: string) => new Types.ObjectId(id);
const appPath = (accountId: string) => `/dashboard/account/${accountId}`;

const LEAD_LINK_FIELDS = "name email phone mobile stage source assignedTo score scoreLevel convertedAt conversionSource createdAt";

export class FollowUpService {
  // ── Lead ↔ chat ────────────────────────────────────────────────────────────

  async leadForConversation(accountId: string, convo: Lean): Promise<Lean | null> {
    const phone = phoneTailRegex(convo?.contact?.phoneNumber);
    const email = String(convo?.contact?.email || "").trim().toLowerCase();
    const or: Record<string, unknown>[] = [];
    if (phone) or.push({ phone }, { mobile: phone });
    if (email.includes("@")) or.push({ email });
    if (!or.length) return null;
    return LeadModel.findOne({ accountId: oid(accountId), isDeleted: { $ne: true }, $or: or }).select(LEAD_LINK_FIELDS).sort({ updatedAt: -1 }).lean<Lean>();
  }

  async conversationsForLead(accountId: string, lead: Lean): Promise<Lean[]> {
    const or: Record<string, unknown>[] = [];
    for (const value of [lead?.phone, lead?.mobile]) {
      const phone = phoneTailRegex(value);
      if (phone) or.push({ "contact.phoneNumber": phone });
    }
    const email = String(lead?.email || "").trim().toLowerCase();
    if (email.includes("@")) or.push({ "contact.email": email });
    if (!or.length) return [];
    return ConversationModel.find({ accountId: oid(accountId), isDeleted: false, $or: or })
      .select("platform status contact lastMessage unreadCount customerWindowExpiresAt metadata.liveChat updatedAt createdAt")
      .sort({ updatedAt: -1 })
      .limit(10)
      .lean<Lean[]>();
  }

  /** The lead behind a chat (inbox profile). */
  async leadOfConversation(accountId: string, actor: Actor, conversationId: string) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const convo = await this.conversation(accountId, conversationId);
    const lead = await this.leadForConversation(accountId, convo);
    return lead ? { ...lead, id: String(lead._id), _id: undefined } : null;
  }

  /** The chats with a lead (Lead Centre). */
  async conversationsOfLead(accountId: string, actor: Actor, leadId: string) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const lead = await this.lead(accountId, leadId);
    const rows = await this.conversationsForLead(accountId, lead);
    return rows.map(({ _id, ...rest }) => ({ ...rest, id: String(_id) }));
  }

  // ── Follow-ups ─────────────────────────────────────────────────────────────

  async list(accountId: string, actor: Actor, entityType: FollowUpEntity, entityId: string) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const or = await this.linkedEntities(accountId, entityType, entityId);
    const tasks = await Task.find({ accountId: oid(accountId), status: { $in: [...OPEN, "completed"] }, $or: or })
      .sort({ dueDate: 1 })
      .limit(100)
      .lean<Lean[]>();
    const people = await this.people(tasks.map((t) => t.assignedTo));
    return sortFollowUps(tasks.map((t) => this.view(t, people, entityType, entityId)));
  }

  async create(accountId: string, actor: Actor, entityType: FollowUpEntity, entityId: string, body: FollowUpCreate) {
    const account = await dashboardService.assertAccount(accountId, actor.organizationId);
    const entity = entityType === "lead" ? await this.lead(accountId, entityId) : await this.conversation(accountId, entityId);
    const assigneeId = body.assigneeId ?? actor.id ?? null;
    if (assigneeId) await this.assertMember(assigneeId, actor.organizationId);
    const title = body.title || `Follow up with ${this.whoOf(entityType, entity)}`;
    // A chat's follow-up also carries its lead, so the Leads Centre list finds it in one query.
    const linkedLead = entityType === "conversation" ? await this.leadForConversation(accountId, entity) : null;

    const task = await Task.create({
      organizationId: account.organizationId,
      accountId: oid(accountId),
      title,
      status: "pending",
      priority: "medium",
      dueDate: body.dueAt,
      assignedTo: assigneeId ? oid(assigneeId) : undefined,
      assignedBy: actor.id && Types.ObjectId.isValid(actor.id) ? oid(actor.id) : undefined,
      entityType,
      entityId: oid(entityId),
      source: { type: "manual" },
      metadata: { kind: "follow_up", ...(linkedLead ? { leadId: linkedLead._id } : {}) },
    });

    if (entityType === "conversation") await this.timelineEvent(accountId, entityId, actor, `Follow-up added: ${title}`);
    this.changed(accountId, entityType, entityId);
    const people = await this.people([task.assignedTo]);
    return this.view(task.toObject() as Lean, people, entityType, entityId);
  }

  async update(accountId: string, actor: Actor, taskId: string, body: FollowUpUpdate) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const task = await this.task(accountId, taskId);
    const $set: Record<string, unknown> = {};
    const $unset: Record<string, 1> = {};
    if (body.title !== undefined && body.title) $set.title = body.title;
    if (body.dueAt) {
      $set.dueDate = body.dueAt;
      $unset["metadata.dueNotifiedAt"] = 1; // alert again at the new time
    }
    if (body.done !== undefined) {
      $set.status = body.done ? "completed" : "pending";
      if (body.done) $set.completedAt = new Date();
      else $unset.completedAt = 1;
    }
    if (body.assigneeId !== undefined) {
      if (body.assigneeId) {
        await this.assertMember(body.assigneeId, actor.organizationId);
        $set.assignedTo = oid(body.assigneeId);
      } else $unset.assignedTo = 1;
    }
    const updated = await Task.findOneAndUpdate({ _id: task._id }, { ...(Object.keys($set).length && { $set }), ...(Object.keys($unset).length && { $unset }) }, { new: true }).lean<Lean>();
    if (body.done && task.entityType === "conversation") await this.timelineEvent(accountId, String(task.entityId), actor, `Follow-up done: ${task.title}`);
    this.changed(accountId, task.entityType, String(task.entityId));
    const people = await this.people([updated?.assignedTo]);
    return this.view(updated ?? task, people, task.entityType, String(task.entityId));
  }

  async remove(accountId: string, actor: Actor, taskId: string) {
    await dashboardService.assertAccount(accountId, actor.organizationId);
    const task = await this.task(accountId, taskId);
    await Task.updateOne({ _id: task._id }, { $set: { status: "cancelled" } });
    this.changed(accountId, task.entityType, String(task.entityId));
    return { id: taskId };
  }

  // ── Sweeps (worker, every minute) ──────────────────────────────────────────

  /** "Follow-up due" to the assignee when a follow-up's time comes. */
  async sweepDue(now = new Date()) {
    const tasks = await Task.find({
      status: { $in: OPEN },
      entityType: { $in: ["lead", "conversation"] },
      dueDate: { $lte: now },
      "metadata.dueNotifiedAt": { $exists: false },
    })
      .sort({ dueDate: 1 })
      .limit(200)
      .lean<Lean[]>();

    let sent = 0;
    for (const task of tasks) {
      // Claim it first so two workers never alert twice.
      const claimed = await Task.updateOne({ _id: task._id, "metadata.dueNotifiedAt": { $exists: false } }, { $set: { "metadata.dueNotifiedAt": now } });
      if (!claimed.modifiedCount) continue;
      // Far past due (e.g. the first run after release): mark, don't flood the bell.
      if (now.getTime() - new Date(task.dueDate).getTime() > 2 * 86_400_000) continue;
      try {
        const accountId = String(task.accountId);
        const entityId = String(task.entityId);
        const entity = task.entityType === "lead" ? await LeadModel.findById(entityId).select("name phone email").lean<Lean>() : await ConversationModel.findById(entityId).select("contact platform").lean<Lean>();
        if (!entity) continue;
        const who = this.whoOf(task.entityType, entity);
        const deepLink = task.entityType === "lead" ? `${appPath(accountId)}/leads/${entityId}/lead-details` : `${appPath(accountId)}/live-chat?conversation=${entityId}`;
        await notificationDispatchService.dispatch({
          eventKey: "lead.followup_due",
          organizationId: String(task.organizationId),
          accountId,
          source: task.entityType === "conversation" ? String(entity.platform || "whatsapp") : "manual",
          entityType: task.entityType,
          entityId,
          typeId: `followup:${String(task._id)}`,
          assigneeId: task.assignedTo ? String(task.assignedTo) : null,
          title: "Follow-up due",
          body: `${task.title} · ${who}`,
          deepLink,
          groupKey: `lead.followup_due:${String(task._id)}`,
          payload: { taskId: String(task._id), entityType: task.entityType, entityId, ...(task.entityType === "conversation" ? { conversationId: entityId } : { leadId: entityId }), kind: "followup_due", ...this.contactOf(task.entityType, entity) },
          isPriority: true,
        } as never);
        sent += 1;
      } catch (error) {
        logger.warn("Follow-up alert failed", { taskId: String(task._id), error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { scanned: tasks.length, sent };
  }

  /**
   * An hour before the reply window closes on a chat that is waiting on the team, tell the
   * assignee (or the workspace, when nobody is assigned). Once per window.
   */
  async sweepWindowClosing(now = new Date(), aheadMs = 3600_000) {
    const convos = await ConversationModel.find({
      platform: { $in: [...WINDOW_PLATFORMS] },
      isDeleted: false,
      isBlocked: { $ne: true },
      status: { $nin: ["closed", "resolved"] },
      "lastMessage.from": "user",
      customerWindowExpiresAt: { $gt: now, $lte: new Date(now.getTime() + aheadMs) },
    })
      .select("accountId platform contact customerWindowExpiresAt metadata.liveChat metadata.windowAlertFor")
      .limit(300)
      .lean<Lean[]>();

    let sent = 0;
    const orgOf = new Map<string, string>();
    for (const convo of convos) {
      const expiresAt = new Date(convo.customerWindowExpiresAt);
      if (convo.metadata?.windowAlertFor && new Date(convo.metadata.windowAlertFor).getTime() === expiresAt.getTime()) continue;
      const claimed = await ConversationModel.updateOne(
        { _id: convo._id, "metadata.windowAlertFor": { $ne: expiresAt } },
        { $set: { "metadata.windowAlertFor": expiresAt } },
      );
      if (!claimed.modifiedCount) continue;
      try {
        const accountId = String(convo.accountId);
        if (!orgOf.has(accountId)) {
          const account = await AccountModel.findById(accountId).select("organizationId").lean<{ organizationId?: unknown }>();
          orgOf.set(accountId, String(account?.organizationId || ""));
        }
        const organizationId = orgOf.get(accountId);
        if (!organizationId) continue;
        const conversationId = String(convo._id);
        const who = this.whoOf("conversation", convo);
        const channel = convo.platform === "instagram" ? "Instagram" : "WhatsApp";
        await notificationDispatchService.dispatch({
          eventKey: "conversation.window_expiring",
          organizationId,
          accountId,
          source: String(convo.platform),
          entityType: "conversation",
          entityId: conversationId,
          typeId: `window:${conversationId}:${expiresAt.getTime()}`,
          assigneeId: convo.metadata?.liveChat?.assigneeId ? String(convo.metadata.liveChat.assigneeId) : null,
          title: "Reply window closing",
          body: `${who}'s ${channel} chat closes in ${minutesLeftLabel(expiresAt, now)}. Reply before it does.`,
          deepLink: `${appPath(accountId)}/live-chat?conversation=${conversationId}`,
          groupKey: `conversation.window_expiring:${conversationId}`,
          payload: { conversationId, platform: convo.platform, expiresAt: expiresAt.toISOString(), kind: "window_expiring", ...this.contactOf("conversation", convo) },
          isPriority: true,
        } as never);
        sent += 1;
      } catch (error) {
        logger.warn("Window alert failed", { conversationId: String(convo._id), error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { scanned: convos.length, sent };
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private async linkedEntities(accountId: string, entityType: FollowUpEntity, entityId: string) {
    const or: Record<string, unknown>[] = [{ entityType, entityId: oid(entityId) }];
    if (entityType === "conversation") {
      const convo = await this.conversation(accountId, entityId);
      const lead = await this.leadForConversation(accountId, convo);
      if (lead) {
        or.push({ entityType: "lead", entityId: lead._id });
        await this.stampLead(accountId, [convo._id], lead._id);
      }
    } else {
      const lead = await this.lead(accountId, entityId);
      const convos = await this.conversationsForLead(accountId, lead);
      if (convos.length) {
        or.push({ entityType: "conversation", entityId: { $in: convos.map((c) => c._id) } });
        await this.stampLead(accountId, convos.map((c) => c._id), lead._id);
      }
    }
    return or;
  }

  /** Chat follow-ups made before the lead existed (or before this field) learn their lead. */
  private async stampLead(accountId: string, conversationIds: unknown[], leadId: unknown) {
    await Task.updateMany(
      { accountId: oid(accountId), entityType: "conversation", entityId: { $in: conversationIds }, "metadata.kind": "follow_up", "metadata.leadId": { $exists: false } },
      { $set: { "metadata.leadId": leadId } },
    );
  }

  private view(t: Lean, people: Map<string, string>, entityType: FollowUpEntity, entityId: string) {
    const assignee = t.assignedTo ? String(t.assignedTo) : null;
    const fromHere = t.entityType === entityType && String(t.entityId) === entityId;
    return {
      id: String(t._id),
      title: String(t.title || ""),
      dueAt: t.dueDate ?? null,
      done: t.status === "completed",
      completedAt: t.completedAt ?? null,
      assignee: assignee ? { id: assignee, name: people.get(assignee) || "Teammate" } : null,
      entityType: t.entityType as FollowUpEntity,
      entityId: String(t.entityId),
      // Set on the linked lead / chat rather than this record.
      linked: !fromHere,
      createdAt: t.createdAt ?? null,
    };
  }

  private async people(ids: unknown[]) {
    const unique = [...new Set(ids.filter(Boolean).map(String))].filter((id) => Types.ObjectId.isValid(id));
    const map = new Map<string, string>();
    if (!unique.length) return map;
    const [users, profiles] = await Promise.all([
      UserModel.find({ _id: { $in: unique } }).select("email").lean<{ _id: unknown; email?: string }[]>(),
      UserProfileModel.find({ userId: { $in: unique } }).select("userId firstName lastName").lean<{ userId: unknown; firstName?: string; lastName?: string }[]>(),
    ]);
    for (const u of users) {
      const p = profiles.find((x) => String(x.userId) === String(u._id));
      map.set(String(u._id), displayName(p?.firstName, p?.lastName, u.email));
    }
    return map;
  }

  /** Name + phone for the phone push (Call / Reply buttons). */
  private contactOf(entityType: string, entity: Lean) {
    if (entityType === "lead") return { name: entity?.name || "", phone: entity?.phone || "" };
    return { name: entity?.contact?.name || "", phone: entity?.contact?.phoneNumber || "" };
  }

  private whoOf(entityType: string, entity: Lean) {
    if (entityType === "lead") return String(entity?.name || entity?.phone || entity?.email || "a lead").trim();
    return String(entity?.contact?.name || entity?.contact?.phoneNumber || "a customer").trim();
  }

  private async assertMember(userId: string, organizationId: unknown) {
    const member = await OrganizationMember.findOne({ userId, organizationId }).select("_id").lean();
    if (!member) throw HttpError.badRequest("That person isn't in your team.", undefined, "FOLLOW_UP_INVALID");
  }

  private async lead(accountId: string, leadId: string) {
    if (!Types.ObjectId.isValid(leadId)) throw notFound();
    const lead = await LeadModel.findOne({ _id: leadId, accountId: oid(accountId), isDeleted: { $ne: true } }).select(LEAD_LINK_FIELDS).lean<Lean>();
    if (!lead) throw notFound();
    return lead;
  }

  private async conversation(accountId: string, conversationId: string) {
    if (!Types.ObjectId.isValid(conversationId)) throw notFound();
    const convo = await ConversationModel.findOne({ _id: conversationId, accountId: oid(accountId), isDeleted: false }).select("contact platform").lean<Lean>();
    if (!convo) throw notFound();
    return convo;
  }

  private async task(accountId: string, taskId: string) {
    if (!Types.ObjectId.isValid(taskId)) throw notFound();
    const task = await Task.findOne({ _id: taskId, accountId: oid(accountId), entityType: { $in: ["lead", "conversation"] }, status: { $ne: "cancelled" } }).lean<Lean>();
    if (!task) throw notFound();
    return task;
  }

  private async timelineEvent(accountId: string, conversationId: string, actor: Actor, text: string) {
    try {
      const person = (await this.people([actor.id])).get(String(actor.id)) || "Teammate";
      const note = await ConversationNoteModel.create({ accountId: oid(accountId), conversationId: oid(conversationId), kind: "event", text: text.slice(0, 2000), authorId: actor.id || undefined, authorName: person });
      emitToAccount(accountId, "INBOX_NOTE", { note: note.toJSON() });
    } catch (error) {
      logger.warn("Follow-up timeline event failed", { conversationId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private changed(accountId: string, entityType: string, entityId: string) {
    emitToAccount(accountId, "FOLLOW_UP_CHANGED", { entityType, entityId });
  }
}

export const followUpService = new FollowUpService();
