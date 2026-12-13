import { Types } from "mongoose";

import { buildLeadListQuery, csvCell, FOLLOW_UP_FILTERS, followUpWindows, type TLeadBulkUpdate } from "../dtos/lead-list.dto.js";
import { AccountModel } from "../models/accounts.model.js";
import { LeadModel } from "../models/lead.model.js";
import { OrganizationMember } from "../models/organizationMember.model.js";
import { Task } from "../models/tasks.model.js";
import { UserProfileModel } from "../models/userProfile.model.js";
import { HttpError } from "../utils/http.error.js";
import { LeadService } from "./lead.service.js";

// Lead list, status counts, CSV export and bulk changes for the Leads Centre table.

// What a list row needs. Notes, emails and attachments stay out of the list payload.
const LIST_FIELDS = "name email phone company message status stage source.name source.formId assignedTo score scoreLevel tags createdAt updatedAt";

export const EXPORT_LIMIT = 10_000;

type TOwner = { id: string; name: string; avatar?: string };
type TNextFollowUp = { id: string; title: string; dueAt: Date; fromChat: boolean; open: number };

const OPEN_TASK = ["pending", "in_progress"];
const MAX_FOLLOW_UP_LEADS = 20_000;
// A follow-up belongs to a lead directly, or through the lead's chat (metadata.leadId).
const LEAD_OF_TASK = { $cond: [{ $eq: ["$entityType", "lead"] }, "$entityId", "$metadata.leadId"] };

const ownerName = (profile: { firstName?: string; lastName?: string } | undefined) =>
  [profile?.firstName, profile?.lastName].filter(Boolean).join(" ").trim();

export class LeadListService {
  private leadService = new LeadService();

  /** Names and photos of the owners on this page, in one query. */
  private async owners(ids: unknown[]): Promise<Map<string, TOwner>> {
    const unique = [...new Set(ids.filter(Boolean).map(String))].filter((id) => Types.ObjectId.isValid(id));
    if (!unique.length) return new Map();
    const profiles = await UserProfileModel.find({ userId: { $in: unique.map((id) => new Types.ObjectId(id)) } })
      .select("userId firstName lastName profilePicture")
      .lean<{ userId: unknown; firstName?: string; lastName?: string; profilePicture?: string }[]>();
    return new Map(
      profiles.map((profile) => [
        String(profile.userId),
        { id: String(profile.userId), name: ownerName(profile) || "Team member", avatar: profile.profilePicture || undefined },
      ]),
    );
  }

  /** Ids of leads with an open follow-up due in `range` (on the lead or on its chat). */
  private async leadsWithFollowUp(accountId: string, range: Record<string, Date>) {
    const rows = await Task.aggregate<{ _id: Types.ObjectId }>([
      { $match: { accountId: new Types.ObjectId(accountId), "metadata.kind": "follow_up", status: { $in: OPEN_TASK }, dueDate: range } },
      { $group: { _id: LEAD_OF_TASK } },
      { $match: { _id: { $ne: null } } },
      { $limit: MAX_FOLLOW_UP_LEADS },
    ]);
    return rows.map((row) => row._id);
  }

  private onlyIds(criteria: Record<string, unknown>, ids: Types.ObjectId[]): Record<string, unknown> {
    const and = Array.isArray(criteria.$and) ? criteria.$and : [];
    return { ...criteria, $and: [...and, { _id: { $in: ids } }] };
  }

  /** The list query with the follow-up filter resolved to lead ids. */
  private async resolve(accountId: string, body: unknown, now = new Date()) {
    const query = buildLeadListQuery(accountId, body);
    const windows = followUpWindows(now, query.tzOffset);
    const base = query.criteria;
    const criteria: Record<string, unknown> = query.followUp ? this.onlyIds(base, await this.leadsWithFollowUp(accountId, windows[query.followUp])) : base;
    return { ...query, criteria, base, windows };
  }

  /** Earliest open follow-up of each lead on the page, and how many are open. */
  private async nextFollowUps(accountId: string, leadIds: unknown[]): Promise<Map<string, TNextFollowUp>> {
    if (!leadIds.length) return new Map();
    const rows = await Task.aggregate<{ _id: unknown; first: { id: unknown; title: string; dueAt: Date; entityType: string }; open: number }>([
      {
        $match: {
          accountId: new Types.ObjectId(accountId),
          "metadata.kind": "follow_up",
          status: { $in: OPEN_TASK },
          $or: [{ entityType: "lead", entityId: { $in: leadIds } }, { "metadata.leadId": { $in: leadIds } }],
        },
      },
      { $sort: { dueDate: 1, _id: 1 } },
      { $group: { _id: LEAD_OF_TASK, first: { $first: { id: "$_id", title: "$title", dueAt: "$dueDate", entityType: "$entityType" } }, open: { $sum: 1 } } },
    ]);
    return new Map(
      rows.map((row) => [
        String(row._id),
        { id: String(row.first.id), title: row.first.title, dueAt: row.first.dueAt, fromChat: row.first.entityType === "conversation", open: row.open },
      ]),
    );
  }

  /** How many leads (with every other filter) have a follow-up overdue / today / this week. */
  private async followUpCounts(accountId: string, base: Record<string, unknown>, windows: ReturnType<typeof followUpWindows>) {
    const counts = await Promise.all(
      FOLLOW_UP_FILTERS.map(async (key) => LeadModel.countDocuments(this.onlyIds(base, await this.leadsWithFollowUp(accountId, windows[key])))),
    );
    return Object.fromEntries(FOLLOW_UP_FILTERS.map((key, i) => [key, counts[i]])) as Record<(typeof FOLLOW_UP_FILTERS)[number], number>;
  }

  async list(accountId: string, body: unknown) {
    const query = await this.resolve(accountId, body);
    const wantsCounts = !!(body as { withCounts?: unknown } | null)?.withCounts;

    const [rows, totalDocs, statusCounts, summary, followUpCounts] = await Promise.all([
      LeadModel.find(query.criteria).select(LIST_FIELDS).sort(query.sort).skip(query.skip).limit(query.limit).lean(),
      LeadModel.countDocuments(query.criteria),
      wantsCounts ? this.statusCounts(query.criteria) : Promise.resolve(undefined),
      wantsCounts ? this.summary(query.criteria) : Promise.resolve(undefined),
      wantsCounts ? this.followUpCounts(accountId, query.base, query.windows) : Promise.resolve(undefined),
    ]);

    const [owners, followUps] = await Promise.all([this.owners(rows.map((row) => row.assignedTo)), this.nextFollowUps(accountId, rows.map((row) => row._id))]);
    const docs = rows.map(({ _id, ...row }) => {
      const ownerId = row.assignedTo ? String(row.assignedTo) : "";
      return {
        ...row,
        id: String(_id),
        assignedTo: ownerId || null,
        owner: ownerId ? (owners.get(ownerId) ?? { id: ownerId, name: "Former member" }) : null,
        nextFollowUp: followUps.get(String(_id)) ?? null,
      };
    });

    return { query, docs, totalDocs, statusCounts, summary, followUpCounts };
  }

  /**
   * Summary cards: totals by status and by stage with every filter applied except status and
   * stage themselves, so a card shows its number whichever card is selected. One query.
   */
  async summary(criteria: Record<string, unknown>) {
    const { status: _status, stage: _stage, ...rest } = criteria;
    const [result] = await LeadModel.aggregate<{
      total: { n: number }[];
      byStatus: { _id: string; n: number }[];
      byStage: { _id: string; n: number }[];
    }>([
      { $match: rest },
      {
        $facet: {
          total: [{ $count: "n" }],
          byStatus: [{ $group: { _id: "$status", n: { $sum: 1 } } }],
          byStage: [{ $group: { _id: "$stage", n: { $sum: 1 } } }],
        },
      },
    ]);
    return {
      total: result?.total?.[0]?.n ?? 0,
      byStatus: Object.fromEntries((result?.byStatus ?? []).map((row) => [row._id || "active", row.n])),
      byStage: Object.fromEntries((result?.byStage ?? []).map((row) => [row._id || "new", row.n])),
    };
  }

  /**
   * Report for the current filters: totals, stage / status / source / owner breakdowns, leads
   * per day and average score. The app turns it into a PDF.
   */
  async report(accountId: string, body: unknown) {
    const query = await this.resolve(accountId, { ...(body as object), page: 1, limit: 1 });
    const DAY_MS = 86_400_000;
    const created = query.criteria.createdAt as { $gte?: Date; $lte?: Date } | undefined;
    const until = created?.$lte ?? new Date();
    // Per-day chart: the chosen range, or the last 30 days; never more than 92 days.
    const since = created?.$gte && until.getTime() - created.$gte.getTime() <= 92 * DAY_MS ? created.$gte : new Date(until.getTime() - 29 * DAY_MS);
    const timeZone = typeof (body as { timeZone?: unknown })?.timeZone === "string" ? String((body as { timeZone: string }).timeZone).slice(0, 60) : "UTC";
    let zone = "UTC";
    try {
      new Intl.DateTimeFormat("en-US", { timeZone });
      zone = timeZone;
    } catch {
      /* keep UTC */
    }

    const [result] = await LeadModel.aggregate<{
      total: { n: number }[];
      byStatus: { _id: string; n: number }[];
      byStage: { _id: string; n: number }[];
      bySource: { _id: string; n: number }[];
      byOwner: { _id: unknown; n: number }[];
      byDay: { _id: string; n: number }[];
      score: { avg: number | null }[];
      converted: { n: number }[];
    }>([
      { $match: query.criteria },
      {
        $facet: {
          total: [{ $count: "n" }],
          byStatus: [{ $group: { _id: "$status", n: { $sum: 1 } } }, { $sort: { n: -1 } }],
          byStage: [{ $group: { _id: "$stage", n: { $sum: 1 } } }, { $sort: { n: -1 } }],
          bySource: [{ $group: { _id: "$source.name", n: { $sum: 1 } } }, { $sort: { n: -1 } }],
          byOwner: [{ $group: { _id: "$assignedTo", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 25 }],
          byDay: [
            { $match: { createdAt: { $gte: since, $lte: until } } },
            { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: zone } }, n: { $sum: 1 } } },
            { $sort: { _id: 1 } },
          ],
          score: [{ $group: { _id: null, avg: { $avg: "$score" } } }],
          converted: [{ $match: { convertedAt: { $ne: null } } }, { $count: "n" }],
        },
      },
    ]);

    const owners = await this.owners((result?.byOwner ?? []).map((row) => row._id));
    return {
      generatedAt: new Date().toISOString(),
      timeZone: zone,
      total: result?.total?.[0]?.n ?? 0,
      averageScore: Math.round(result?.score?.[0]?.avg ?? 0),
      // Leads marked converted (convertedAt set), whatever their stage.
      converted: result?.converted?.[0]?.n ?? 0,
      byStatus: (result?.byStatus ?? []).map((row) => ({ key: row._id || "active", count: row.n })),
      byStage: (result?.byStage ?? []).map((row) => ({ key: row._id || "new", count: row.n })),
      bySource: (result?.bySource ?? []).map((row) => ({ key: row._id || "manual", count: row.n })),
      byOwner: (result?.byOwner ?? []).map((row) => ({
        id: row._id ? String(row._id) : null,
        name: row._id ? (owners.get(String(row._id))?.name ?? "Former member") : "Unassigned",
        count: row.n,
      })),
      byDay: (result?.byDay ?? []).map((row) => ({ day: row._id, count: row.n })),
      range: { from: since.toISOString(), to: until.toISOString() },
    };
  }

  /** How many leads each status has, with every other filter applied (for the filter panel). */
  async statusCounts(criteria: Record<string, unknown>) {
    const { status: _ignored, ...rest } = criteria;
    const rows = await LeadModel.aggregate<{ _id: string; count: number }>([{ $match: rest }, { $group: { _id: "$status", count: { $sum: 1 } } }]);
    return Object.fromEntries(rows.map((row) => [row._id || "active", row.count]));
  }

  /** CSV of the matching leads (or the selected ids), newest first, up to EXPORT_LIMIT rows. */
  async exportCsv(accountId: string, body: unknown) {
    const query = await this.resolve(accountId, { ...(body as object), page: 1, limit: 1 });
    const total = await LeadModel.countDocuments(query.criteria);
    if (total > EXPORT_LIMIT) {
      throw HttpError.badRequest(
        `That is ${total.toLocaleString("en-IN")} leads. Narrow the filters to ${EXPORT_LIMIT.toLocaleString("en-IN")} or fewer and export again.`,
        { total, limit: EXPORT_LIMIT },
        "EXPORT_TOO_LARGE",
      );
    }
    const rows = await LeadModel.find(query.criteria).select(LIST_FIELDS).sort(query.sort).limit(EXPORT_LIMIT).lean();
    const owners = await this.owners(rows.map((row) => row.assignedTo));

    const header = ["Name", "Email", "Phone", "Company", "Source", "Stage", "Status", "Owner", "Score", "Tags", "Created", "Last activity"];
    const lines = rows.map((row) =>
      [
        row.name,
        row.email,
        row.phone,
        row.company,
        (row.source as unknown as { name?: string } | undefined)?.name,
        row.stage,
        row.status,
        row.assignedTo ? owners.get(String(row.assignedTo))?.name : "",
        row.score,
        (row.tags as string[] | undefined)?.join("; "),
        row.createdAt,
        row.updatedAt,
      ]
        .map(csvCell)
        .join(","),
    );
    // BOM so Excel opens names in any language correctly.
    return { csv: `﻿${[header.map(csvCell).join(","), ...lines].join("\r\n")}\r\n`, count: rows.length };
  }

  /** Is this user a member of the workspace's organisation (so leads can be assigned to them)? */
  async isAssignable(accountId: string, userId: string) {
    if (!Types.ObjectId.isValid(userId)) return false;
    const account = await AccountModel.findById(accountId).select("organizationId createdBy").lean<{ organizationId?: unknown; createdBy?: unknown }>();
    if (!account) return false;
    if (account.createdBy && String(account.createdBy) === userId) return true;
    if (!account.organizationId) return false;
    // Any member of the organisation (the team list). `isActive` is not a "still on the
    // team" flag: the owner's own membership has it false.
    return !!(await OrganizationMember.exists({ userId: new Types.ObjectId(userId), organizationId: account.organizationId }));
  }

  /**
   * Change stage / status / owner on the selected leads. Each lead goes through the normal
   * single-lead update, so the activity log, contact sync and automations run as usual.
   */
  async bulkUpdate(accountId: string, input: TLeadBulkUpdate, currentUser: unknown) {
    if (input.set.assignedTo && !(await this.isAssignable(accountId, input.set.assignedTo))) {
      throw HttpError.badRequest("That person is not on this workspace's team.", { field: "set.assignedTo" }, "INVALID_LEAD_BULK");
    }

    const found = await LeadModel.find({
      _id: { $in: input.ids.map((id) => new Types.ObjectId(id)) },
      accountId: new Types.ObjectId(accountId),
      isDeleted: { $ne: true },
    })
      .select("_id")
      .lean();
    const ids = found.map((lead) => String(lead._id));

    const updated: string[] = [];
    const failed: { id: string; message: string }[] = [];
    // A few at a time: automations can send messages, so never all at once.
    const POOL = 5;
    for (let index = 0; index < ids.length; index += POOL) {
      const batch = ids.slice(index, index + POOL);
      const results = await Promise.allSettled(
        batch.map((id) => this.leadService.updateLead(accountId, id, input.set as never, currentUser)),
      );
      results.forEach((result, position) => {
        if (result.status === "fulfilled") updated.push(batch[position]);
        else failed.push({ id: batch[position], message: (result.reason as Error)?.message || "Could not update" });
      });
    }
    const missing = input.ids.filter((id) => !ids.includes(id));
    return { updated, failed, missing };
  }
}
