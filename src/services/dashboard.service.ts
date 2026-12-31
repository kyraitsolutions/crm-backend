import { Types, type PipelineStage } from "mongoose";

import redisClient from "../config/redis.js";
import { getDashboardCacheVersion } from "./dashboard-cache.js";
import { DEFAULT_CONFIGS } from "../constants/defaultConfigs.constant.js";
import {
  buildFunnel,
  buildHeatmap,
  buildLeadOrigins,
  fillDays,
  getDashboardWindow,
  isLostStage,
  isWonStage,
  percentChange,
  pointChange,
  rate,
  sourceLabel,
  type DashboardQuery,
  type DashboardWindow,
  type StageConfig,
} from "../dtos/dashboard.dto.js";
import { AccountModel } from "../models/accounts.model.js";
import ConfigDefinition from "../models/configDefinition.model.js";
import { ConversationModel } from "../models/conversations.model.js";
import { EmailCampaignRecipientModel } from "../models/email-campaign-recipient.model.js";
import { LeadModel } from "../models/lead.model.js";
import { MessageModel } from "../models/messages.model.js";
import { Task } from "../models/tasks.model.js";
import { UserProfileModel } from "../models/userProfile.model.js";
import { HttpError } from "../utils/http.error.js";
import logger from "../utils/logger.js";

// Short cache: the dashboard is opened often and every card is an aggregate, but a
// minute-old number is fine. Keyed by account, range and time zone.
const CACHE_TTL_SECONDS = 60;
const WAITING_MS = 60 * 60 * 1000; // a chat counts as "waiting" after 1 hour
const MAX_RESPONSE_MS = 7 * 86400000; // ignore replies to chats reopened after a week

type Count = { n: number }[];
const first = (rows?: Count) => rows?.[0]?.n ?? 0;

/** A failing card shouldn't take down the whole dashboard. */
async function soft<T>(label: string, run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    logger.warn(`Dashboard: ${label} failed`, { error: (error as Error)?.message });
    return fallback;
  }
}

export class DashboardService {
  /** The account must belong to the caller's organisation (owners skip the per-account check). */
  async assertAccount(accountId: string, organizationId?: unknown) {
    if (!Types.ObjectId.isValid(accountId)) {
      throw HttpError.badRequest("That workspace link isn't valid.", undefined, "DASHBOARD_INVALID");
    }
    const account = await AccountModel.findById(accountId).select("organizationId").lean<{ organizationId?: unknown }>();
    if (!account || !organizationId || String(account.organizationId) !== String(organizationId)) {
      throw HttpError.notFound("Workspace not found", undefined, "ACCOUNT_NOT_FOUND");
    }
    return account;
  }

  async getHome(accountId: string, organizationId: unknown, query: DashboardQuery) {
    await this.assertAccount(accountId, organizationId);

    // The workspace's version bumps on every lead write (see dashboard-cache.ts), so new
    // leads show at once instead of after the 60 s TTL.
    const version = await getDashboardCacheVersion(accountId);
    const cacheKey = `dashboard:v3:${accountId}:${version}:${query.range}:${query.tz}:${query.from ?? ""}:${query.to ?? ""}`;
    const cached = await soft("cache read", () => redisClient.get(cacheKey), null);
    if (cached) return cached;

    const result = await this.build(accountId, organizationId, query);
    await soft("cache write", () => redisClient.set(cacheKey, result as never, CACHE_TTL_SECONDS), undefined);
    return result;
  }

  private async build(accountId: string, organizationId: unknown, query: DashboardQuery) {
    const account = new Types.ObjectId(accountId);
    const w = getDashboardWindow(query.range, query.tz, new Date(), query);
    const stages = await soft("stages", () => this.stages(organizationId), this.defaultStages());
    const wonKeys = stages.filter(isWonStage).map((s) => s.key);
    const closedKeys = stages.filter((s) => isWonStage(s) || isLostStage(s)).map((s) => s.key);

    const [leads, openPipeline, chats, messages, responseTimes, email, tasks, recentLeads] = await Promise.all([
      soft("leads", () => this.leadFacts(account, w, query.tz, wonKeys), null),
      soft("pipeline", () => LeadModel.countDocuments({ accountId: account, isDeleted: { $ne: true }, stage: { $nin: closedKeys } }), 0),
      soft("chats", () => this.chatFacts(account, w), null),
      soft("messages", () => this.messageFacts(account, w, query.tz), null),
      soft("response time", () => this.responseTimes(account, w), null),
      soft("email", () => this.emailFacts(account, w), null),
      soft("tasks", () => this.taskFacts(account), null),
      soft("recent leads", () => this.recentLeads(account), []),
    ]);

    const agents = await soft("agents", () => this.agentRows(leads?.byAssignee ?? []), []);

    const leadsNow = first(leads?.current);
    const leadsBefore = first(leads?.previous);
    const conversion = rate(first(leads?.wonCurrent), leadsNow);
    const conversionBefore = rate(first(leads?.wonPrevious), leadsBefore);
    const emailRate = rate(first(email?.openedCurrent), first(email?.sentCurrent));
    const emailRateBefore = rate(first(email?.openedPrevious), first(email?.sentPrevious));
    const sentNow = first(messages?.waCurrent);

    return {
      range: query.range,
      from: query.from ?? null,
      to: query.to ?? null,
      tz: query.tz,
      period: { start: w.start, end: w.end, previousStart: w.previousStart },
      kpis: {
        totalLeads: { value: leadsNow, change: percentChange(leadsNow, leadsBefore) },
        newToday: { value: first(leads?.today), change: percentChange(first(leads?.today), first(leads?.yesterday)) },
        openChats: { value: chats ? chats.open : null, change: null },
        avgResponseMs: {
          value: responseTimes?.current ?? null,
          // Faster is better: the client shows a drop in green.
          change: responseTimes?.current != null && responseTimes?.previous != null
            ? percentChange(responseTimes.current, responseTimes.previous)
            : null,
        },
        whatsappSent: { value: messages ? sentNow : null, change: messages ? percentChange(sentNow, first(messages.waPrevious)) : null },
        emailOpenRate: { value: emailRate, change: pointChange(emailRate, emailRateBefore) },
        conversionRate: { value: conversion, change: pointChange(conversion, conversionBefore) },
        openPipeline: { value: openPipeline, change: null },
      },
      leadsOverTime: {
        current: fillDays(w.start, w.days, query.tz, leads?.perDay ?? []),
        previous: fillDays(w.previousStart, w.days, query.tz, leads?.perDayPrevious ?? []),
      },
      leadsBySource: (leads?.bySource ?? []).map((row: { _id?: string; count: number; won?: number }) => ({
        key: row._id || "manual",
        label: sourceLabel(row._id),
        count: row.count,
        won: row.won ?? 0,
      })),
      leadOrigins: buildLeadOrigins(leads, leadsNow),
      funnel: buildFunnel(
        stages,
        Object.fromEntries((leads?.byStage ?? []).map((row: { _id?: string; count: number }) => [String(row._id || "new").toLowerCase(), row.count])),
      ),
      busiestHours: {
        grid: buildHeatmap(messages?.heatmap ?? []),
        total: (messages?.heatmap ?? []).reduce((sum: number, row: { count: number }) => sum + row.count, 0),
      },
      recentLeads,
      recentConversations: chats?.recent ?? [],
      channels: chats?.byChannel ?? [],
      alerts: {
        waitingChats: chats?.waiting ?? 0,
        expiringWindows: chats?.expiring ?? 0,
        failedMessages: messages ? first(messages.failed) : 0,
        overdueTasks: tasks?.overdue ?? 0,
        dueTodayTasks: tasks?.dueToday ?? 0,
      },
      agents,
      generatedAt: new Date(),
    };
  }

  private defaultStages(): StageConfig[] {
    const config = DEFAULT_CONFIGS.find((c) => c.module === "lead" && c.configType === "status");
    return (config?.values ?? []).map(({ key, label, color, order }) => ({ key, label, color, order }));
  }

  private async stages(organizationId: unknown): Promise<StageConfig[]> {
    if (!organizationId) return this.defaultStages();
    const config = await ConfigDefinition.findOne({ organizationId, module: "lead", configType: "status" })
      .select("values.key values.label values.color values.order")
      .lean<{ values?: StageConfig[] }>();
    return config?.values?.length ? config.values : this.defaultStages();
  }

  /** Every lead number in one pass over the account's leads since the comparison period began. */
  private async leadFacts(account: Types.ObjectId, w: DashboardWindow, tz: string, wonKeys: string[]) {
    const won = { $or: [{ stage: { $in: wonKeys } }, { convertedAt: { $ne: null } }] };
    const inPeriod = { createdAt: { $gte: w.start, $lte: w.end } };
    const inPrevious = { createdAt: { $gte: w.previousStart, $lt: w.previousEnd } };
    const sinceToday = w.end.getTime() - w.todayStart.getTime();
    const day = { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: tz } };

    const [facts] = await LeadModel.aggregate([
      // Also today and yesterday: "New today" is about today even for a past custom range.
      {
        $match: {
          accountId: account,
          isDeleted: { $ne: true },
          createdAt: { $gte: new Date(Math.min(w.previousStart.getTime(), w.yesterdayStart.getTime())), $lte: new Date() },
        },
      },
      {
        $project: {
          createdAt: 1,
          stage: 1,
          convertedAt: 1,
          assignedTo: 1,
          source: "$source.name",
          // Where outside leads came from (utils/lead-tracking.util.ts).
          channel: "$meta.attribution.channel",
          attrSource: "$meta.attribution.source",
          campaign: "$meta.attribution.campaign",
          medium: "$meta.attribution.medium",
          city: "$meta.location.city",
          region: "$meta.location.region",
          country: "$meta.location.country",
          countryCode: "$meta.location.countryCode",
          device: "$meta.device.type",
          pageHost: "$meta.page.host",
          pagePath: "$meta.page.path",
        },
      },
      {
        $facet: {
          current: [{ $match: inPeriod }, { $count: "n" }],
          previous: [{ $match: inPrevious }, { $count: "n" }],
          today: [{ $match: { createdAt: { $gte: w.todayStart } } }, { $count: "n" }],
          // Yesterday up to the same time of day, so a morning isn't compared with a full day.
          yesterday: [
            { $match: { createdAt: { $gte: w.yesterdayStart, $lt: new Date(w.yesterdayStart.getTime() + sinceToday) } } },
            { $count: "n" },
          ],
          wonCurrent: [{ $match: { ...inPeriod, ...won } }, { $count: "n" }],
          wonPrevious: [{ $match: { ...inPrevious, ...won } }, { $count: "n" }],
          perDay: [{ $match: inPeriod }, { $group: { _id: day, count: { $sum: 1 } } }],
          perDayPrevious: [{ $match: inPrevious }, { $group: { _id: day, count: { $sum: 1 } } }],
          bySource: [
            { $match: inPeriod },
            {
              $group: {
                _id: "$source",
                count: { $sum: 1 },
                won: { $sum: { $cond: [{ $or: [{ $in: ["$stage", wonKeys] }, { $gt: ["$convertedAt", null] }] }, 1, 0] } },
              },
            },
            { $sort: { count: -1 } },
            { $limit: 10 },
          ],
          byStage: [{ $match: inPeriod }, { $group: { _id: { $toLower: "$stage" }, count: { $sum: 1 } } }],
          // Lead origins: channel (or the lead's source when it has no tracking), place, device, page, campaign.
          byChannel: [
            { $match: inPeriod },
            {
              $group: {
                _id: { channel: "$channel", source: "$source" },
                count: { $sum: 1 },
                won: { $sum: { $cond: [{ $or: [{ $in: ["$stage", wonKeys] }, { $gt: ["$convertedAt", null] }] }, 1, 0] } },
              },
            },
            { $sort: { count: -1 } },
            { $limit: 50 },
          ],
          byPlace: [
            { $match: { ...inPeriod, country: { $nin: [null, ""] } } },
            { $group: { _id: { city: "$city", region: "$region", country: "$country", countryCode: "$countryCode" }, count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 8 },
          ],
          byRegion: [
            { $match: { ...inPeriod, region: { $nin: [null, ""] } } },
            { $group: { _id: { region: "$region", country: "$country", countryCode: "$countryCode" }, count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 8 },
          ],
          byCountry: [
            { $match: { ...inPeriod, country: { $nin: [null, ""] } } },
            { $group: { _id: { country: "$country", countryCode: "$countryCode" }, count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 8 },
          ],
          byDevice: [
            { $match: { ...inPeriod, device: { $in: ["mobile", "tablet", "desktop"] } } },
            { $group: { _id: "$device", count: { $sum: 1 } } },
            { $sort: { count: -1 } },
          ],
          byPage: [
            { $match: { ...inPeriod, pageHost: { $nin: [null, ""] } } },
            { $group: { _id: { host: "$pageHost", path: "$pagePath" }, count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 6 },
          ],
          byCampaign: [
            { $match: { ...inPeriod, campaign: { $nin: [null, ""] } } },
            { $group: { _id: { campaign: "$campaign", source: "$attrSource", medium: "$medium" }, count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 6 },
          ],
          tracked: [
            { $match: { ...inPeriod, $or: [{ country: { $nin: [null, ""] } }, { channel: { $nin: [null, ""] } }] } },
            { $count: "n" },
          ],
          byAssignee: [
            { $match: { ...inPeriod, assignedTo: { $ne: null } } },
            {
              $group: {
                _id: "$assignedTo",
                leads: { $sum: 1 },
                won: { $sum: { $cond: [{ $or: [{ $in: ["$stage", wonKeys] }, { $gt: ["$convertedAt", null] }] }, 1, 0] } },
              },
            },
            { $sort: { won: -1, leads: -1 } },
            { $limit: 5 },
          ],
        },
      },
    ] as PipelineStage[]);
    return facts;
  }

  /**
   * Chat numbers as separate indexed queries ({accountId, status} / {accountId, updatedAt}),
   * so a workspace with years of closed chats isn't scanned on every dashboard load.
   */
  private async chatFacts(account: Types.ObjectId, w: DashboardWindow) {
    const now = Date.now();
    const live = { accountId: account, isDeleted: { $ne: true } };
    const open = { ...live, status: "open" };
    const [openCount, waiting, expiring, recent, byChannel] = await Promise.all([
      ConversationModel.countDocuments(open),
      ConversationModel.countDocuments({ ...open, "lastMessage.from": "user", customerLastMessageAt: { $lt: new Date(now - WAITING_MS) } }),
      ConversationModel.countDocuments({
        ...open,
        platform: "whatsapp",
        "lastMessage.from": "user",
        customerWindowExpiresAt: { $gt: new Date(now), $lte: new Date(now + 2 * 3600000) },
      }),
      ConversationModel.aggregate([
        { $match: live },
        { $sort: { updatedAt: -1 } },
        { $limit: 5 },
        {
          $project: {
            _id: 0,
            id: { $toString: "$_id" },
            name: { $ifNull: ["$contact.name", "$contact.phoneNumber"] },
            phone: "$contact.phoneNumber",
            platform: 1,
            status: 1,
            unread: "$unreadCount",
            // Plain text only; never HTML.
            lastMessage: { $substrCP: [{ $ifNull: ["$lastMessage.text", ""] }, 0, 120] },
            lastMessageType: "$lastMessage.type",
            lastMessageFrom: "$lastMessage.from",
            at: { $ifNull: ["$lastMessage.createdAt", "$updatedAt"] },
          },
        },
      ] as PipelineStage[]),
      // Per channel: open now, open with unread messages, started in the period.
      ConversationModel.aggregate([
        { $match: { ...live, $or: [{ status: "open" }, { createdAt: { $gte: w.start, $lte: w.end } }] } },
        {
          $group: {
            _id: "$platform",
            open: { $sum: { $cond: [{ $eq: ["$status", "open"] }, 1, 0] } },
            unread: { $sum: { $cond: [{ $and: [{ $eq: ["$status", "open"] }, { $gt: ["$unreadCount", 0] }] }, 1, 0] } },
            started: { $sum: { $cond: [{ $and: [{ $gte: ["$createdAt", w.start] }, { $lte: ["$createdAt", w.end] }] }, 1, 0] } },
          },
        },
        { $sort: { open: -1, started: -1 } },
      ] as PipelineStage[]),
    ]);
    return {
      open: openCount,
      waiting,
      expiring,
      recent,
      byChannel: (byChannel as { _id?: string; open: number; unread: number; started: number }[]).map((row) => ({
        platform: row._id || "chatbot",
        open: row.open,
        unread: row.unread,
        started: row.started,
      })),
    };
  }

  private async messageFacts(account: Types.ObjectId, w: DashboardWindow, tz: string) {
    const inPeriod = { createdAt: { $gte: w.start, $lte: w.end } };
    const wa = { platform: "whatsapp", direction: "outbound" };
    const [facts] = await MessageModel.aggregate([
      { $match: { accountId: account, createdAt: { $gte: w.previousStart, $lte: w.end } } },
      { $project: { createdAt: 1, platform: 1, direction: 1, status: 1 } },
      {
        $facet: {
          waCurrent: [{ $match: { ...wa, ...inPeriod } }, { $count: "n" }],
          waPrevious: [{ $match: { ...wa, createdAt: { $gte: w.previousStart, $lt: w.previousEnd } } }, { $count: "n" }],
          failed: [{ $match: { direction: "outbound", status: "failed", ...inPeriod } }, { $count: "n" }],
          heatmap: [
            { $match: { direction: "inbound", ...inPeriod } },
            {
              $group: {
                _id: { day: { $dayOfWeek: { date: "$createdAt", timezone: tz } }, hour: { $hour: { date: "$createdAt", timezone: tz } } },
                count: { $sum: 1 },
              },
            },
          ],
        },
      },
    ] as PipelineStage[]);
    return facts;
  }

  /**
   * Average time from a customer's message to the first reply by a person (bots don't
   * count). Each run of customer messages is one wait, timed from its first message.
   */
  private async responseTimes(account: Types.ObjectId, w: DashboardWindow) {
    const rows = await MessageModel.aggregate(
      [
        { $match: { accountId: account, createdAt: { $gte: w.previousStart, $lte: w.end } } },
        { $project: { conversationId: 1, createdAt: 1, direction: 1, from: 1 } },
        {
          $setWindowFields: {
            partitionBy: "$conversationId",
            sortBy: { createdAt: 1 },
            output: {
              prevDirection: { $shift: { output: "$direction", by: -1, default: null } },
              nextAgentAt: {
                $min: {
                  $cond: [{ $and: [{ $eq: ["$direction", "outbound"] }, { $eq: ["$from", "agent"] }] }, "$createdAt", null],
                },
                window: { documents: ["current", "unbounded"] },
              },
            },
          },
        },
        { $match: { direction: "inbound", prevDirection: { $ne: "inbound" }, nextAgentAt: { $ne: null } } },
        { $project: { current: { $gte: ["$createdAt", w.start] }, ms: { $subtract: ["$nextAgentAt", "$createdAt"] } } },
        { $match: { ms: { $gte: 0, $lte: MAX_RESPONSE_MS } } },
        { $group: { _id: "$current", avg: { $avg: "$ms" } } },
      ] as PipelineStage[],
      { allowDiskUse: true },
    );
    const pick = (current: boolean) => {
      const row = rows.find((r) => r._id === current);
      return row ? Math.round(row.avg) : null;
    };
    return { current: pick(true), previous: pick(false) };
  }

  private async emailFacts(account: Types.ObjectId, w: DashboardWindow) {
    const inPeriod = { sentAt: { $gte: w.start, $lte: w.end } };
    const inPrevious = { sentAt: { $gte: w.previousStart, $lt: w.previousEnd } };
    const opened = { openedAt: { $ne: null } };
    const [facts] = await EmailCampaignRecipientModel.aggregate([
      { $match: { accountId: account, sentAt: { $gte: w.previousStart, $lte: w.end } } },
      { $project: { sentAt: 1, openedAt: 1 } },
      {
        $facet: {
          sentCurrent: [{ $match: inPeriod }, { $count: "n" }],
          openedCurrent: [{ $match: { ...inPeriod, ...opened } }, { $count: "n" }],
          sentPrevious: [{ $match: inPrevious }, { $count: "n" }],
          openedPrevious: [{ $match: { ...inPrevious, ...opened } }, { $count: "n" }],
        },
      },
    ] as PipelineStage[]);
    return facts;
  }

  private async taskFacts(account: Types.ObjectId) {
    const now = new Date();
    const open = { accountId: account, status: { $in: ["pending", "in_progress"] } };
    const endOfDay = new Date(now.getTime() + 24 * 3600000);
    const [overdue, dueToday] = await Promise.all([
      Task.countDocuments({ ...open, dueDate: { $lt: now } }),
      Task.countDocuments({ ...open, dueDate: { $gte: now, $lt: endOfDay } }),
    ]);
    return { overdue, dueToday };
  }

  private async recentLeads(account: Types.ObjectId) {
    const rows = await LeadModel.find({ accountId: account, isDeleted: { $ne: true } })
      .sort({ createdAt: -1, _id: -1 })
      .limit(5)
      .select("name email phone stage source.name createdAt")
      .lean<{ _id: unknown; name?: string; email?: string; phone?: string; stage?: string; source?: { name?: string }; createdAt: Date }[]>();
    return rows.map((lead) => ({
      id: String(lead._id),
      name: lead.name || lead.email || lead.phone || "Unnamed lead",
      source: sourceLabel(lead.source?.name),
      sourceKey: lead.source?.name || "manual",
      stage: lead.stage || "new",
      createdAt: lead.createdAt,
    }));
  }

  private async agentRows(rows: { _id: unknown; leads: number; won: number }[]) {
    if (!rows.length) return [];
    const profiles = await UserProfileModel.find({ userId: { $in: rows.map((r) => r._id) } })
      .select("userId firstName lastName profilePicture")
      .lean<{ userId: unknown; firstName?: string; lastName?: string; profilePicture?: string }[]>();
    const byUser = new Map(profiles.map((p) => [String(p.userId), p]));
    return rows.map((row) => {
      const profile = byUser.get(String(row._id));
      const name = [profile?.firstName, profile?.lastName].filter(Boolean).join(" ").trim();
      return {
        id: String(row._id),
        name: name || "Teammate",
        avatar: profile?.profilePicture || null,
        leads: row.leads,
        won: row.won,
      };
    });
  }
}

export const dashboardService = new DashboardService();
