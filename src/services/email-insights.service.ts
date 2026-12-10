import { promises as dns } from "dns";
import { Types } from "mongoose";
import { GetIdentityDkimAttributesCommand, GetIdentityVerificationAttributesCommand, VerifyDomainDkimCommand, VerifyDomainIdentityCommand, type SESClient } from "@aws-sdk/client-ses";

import { EMAIL_EVENT_TYPE } from "../constants/email-marketing.constant.js";
import { EmailCampaignModel } from "../models/email-campaign.model.js";
import { EmailCampaignRecipientModel } from "../models/email-campaign-recipient.model.js";
import { EmailEventModel } from "../models/email-event.model.js";
import { csvLine, sanitizeFormulaCell } from "../modules/contacts/import/parser/csv-format.js";
import logger from "../utils/logger.js";
import { HttpError } from "../utils/http.error.js";

/**
 * Numbers for the N8 email screens: overview with "vs previous period", the campaign report
 * (opens & clicks over time, links, devices, inbox apps, bounce analysis), a recipient's timeline,
 * recipient export, and the deliverability (SPF / DKIM / DMARC) check.
 */

export const OVERVIEW_RANGES = { "7d": 7, "30d": 30, "90d": 90 } as const;
export type OverviewRange = keyof typeof OVERVIEW_RANGES;

type Totals = { sent: number; delivered: number; opened: number; clicked: number; bounced: number; unsubscribed: number; complained: number };

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
/** Change in percentage points between two rates, or % change for counts. */
const diff = (now: number | null, before: number | null, points: boolean) => {
  if (now == null || before == null) return null;
  if (points) return Math.round((now - before) * 10) / 10;
  if (before === 0) return now === 0 ? 0 : null;
  return Math.round(((now - before) / before) * 1000) / 10;
};

export function ratesOf(t: Totals) {
  return {
    deliveredRate: pct(t.delivered, t.sent),
    openRate: pct(t.opened, t.delivered || t.sent),
    clickRate: pct(t.clicked, t.delivered || t.sent),
    bounceRate: pct(t.bounced, t.sent),
    unsubscribeRate: pct(t.unsubscribed, t.delivered || t.sent),
    complaintRate: pct(t.complained, t.delivered || t.sent),
  };
}

/** Each KPI with its value and its change against the period before. */
export function kpisOf(now: Totals, before: Totals) {
  const a = ratesOf(now);
  const b = ratesOf(before);
  return {
    sent: { value: now.sent, change: diff(now.sent, before.sent, false) },
    deliveredRate: { value: a.deliveredRate, change: diff(a.deliveredRate, b.deliveredRate, true) },
    openRate: { value: a.openRate, change: diff(a.openRate, b.openRate, true) },
    clickRate: { value: a.clickRate, change: diff(a.clickRate, b.clickRate, true) },
    bounceRate: { value: a.bounceRate, change: diff(a.bounceRate, b.bounceRate, true) },
    unsubscribeRate: { value: a.unsubscribeRate, change: diff(a.unsubscribeRate, b.unsubscribeRate, true) },
    complaintRate: { value: a.complaintRate, change: diff(a.complaintRate, b.complaintRate, true) },
  };
}

/**
 * Deliverability score 0–100: delivered rate, minus heavy penalties for bounces and complaints
 * (Amazon reviews accounts above 5% bounces or 0.1% complaints).
 */
export function deliverabilityScore(t: Totals) {
  if (!t.sent) return null;
  const r = ratesOf(t);
  const score = (r.deliveredRate ?? 100) - Math.max(0, (r.bounceRate ?? 0) - 2) * 4 - (r.complaintRate ?? 0) * 100;
  return Math.max(0, Math.min(100, Math.round(score)));
}

const EMPTY: Totals = { sent: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, unsubscribed: 0, complained: 0 };

export class EmailInsightsService {
  constructor(private ses?: SESClient) {}

  private oid = (id: string) => new Types.ObjectId(id);

  private async totals(match: Record<string, unknown>): Promise<Totals> {
    const [row] = await EmailCampaignRecipientModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          sent: { $sum: { $cond: [{ $gt: ["$sentAt", null] }, 1, 0] } },
          delivered: { $sum: { $cond: [{ $or: [{ $gt: ["$deliveredAt", null] }, { $and: [{ $gt: ["$sentAt", null] }, { $not: [{ $gt: ["$bouncedAt", null] }] }] }] }, 1, 0] } },
          opened: { $sum: { $cond: [{ $gt: ["$openedAt", null] }, 1, 0] } },
          clicked: { $sum: { $cond: [{ $gt: ["$clickedAt", null] }, 1, 0] } },
          bounced: { $sum: { $cond: [{ $gt: ["$bouncedAt", null] }, 1, 0] } },
          unsubscribed: { $sum: { $cond: [{ $gt: ["$unsubscribedAt", null] }, 1, 0] } },
        },
      },
    ]);
    const complained = await EmailEventModel.countDocuments({
      ...("accountId" in match ? { accountId: match.accountId } : {}),
      ...("campaignId" in match ? { campaignId: match.campaignId } : {}),
      eventType: EMAIL_EVENT_TYPE.COMPLAINED,
      ...(match.sentAt ? { occurredAt: match.sentAt } : {}),
    });
    return { ...EMPTY, ...(row ?? {}), complained };
  }

  async overview(organizationId: string, accountId: string, range: OverviewRange = "30d", now = new Date()) {
    const days = OVERVIEW_RANGES[range] ?? 30;
    const end = now;
    const start = new Date(end.getTime() - days * 86_400_000);
    const prevStart = new Date(start.getTime() - days * 86_400_000);
    const account = this.oid(accountId);
    const [current, previous] = await Promise.all([
      this.totals({ accountId: account, sentAt: { $gte: start, $lt: end } }),
      this.totals({ accountId: account, sentAt: { $gte: prevStart, $lt: start } }),
    ]);

    const daily = await EmailCampaignRecipientModel.aggregate<{ _id: string; sent: number; opened: number; clicked: number }>([
      { $match: { accountId: account, sentAt: { $gte: start, $lt: end } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$sentAt" } },
          sent: { $sum: 1 },
          opened: { $sum: { $cond: [{ $gt: ["$openedAt", null] }, 1, 0] } },
          clicked: { $sum: { $cond: [{ $gt: ["$clickedAt", null] }, 1, 0] } },
        },
      },
    ]);
    const byDay = new Map(daily.map((d) => [d._id, d]));
    const series = Array.from({ length: days }, (_, i) => {
      const day = new Date(start.getTime() + (i + 1) * 86_400_000).toISOString().slice(0, 10);
      const row = byDay.get(day);
      return { day, sent: row?.sent ?? 0, opened: row?.opened ?? 0, clicked: row?.clicked ?? 0 };
    });

    const campaigns = await EmailCampaignModel.find({ organizationId, accountId, status: { $ne: "DRAFT" }, automationId: { $exists: false } })
      .sort({ startedAt: -1, createdAt: -1 })
      .limit(50)
      .select("name status sentCount openedCount clickedCount bouncedCount deliveredCount totalRecipients startedAt completedAt scheduledAt createdAt")
      .lean();
    const top = campaigns
      .map((c) => ({
        id: String(c._id),
        name: c.name,
        status: c.status,
        audience: c.totalRecipients ?? 0,
        sent: c.sentCount ?? 0,
        opens: c.openedCount ?? 0,
        clicks: c.clickedCount ?? 0,
        openRate: pct(c.openedCount ?? 0, c.deliveredCount || c.sentCount || 0),
        clickRate: pct(c.clickedCount ?? 0, c.deliveredCount || c.sentCount || 0),
        sentAt: c.startedAt ?? c.scheduledAt ?? c.createdAt,
      }))
      .sort((a, b) => b.opens - a.opens || +new Date(b.sentAt) - +new Date(a.sentAt))
      .slice(0, 5);

    const [campaignCount, draftCount, scheduledCount] = await Promise.all([
      EmailCampaignModel.countDocuments({ organizationId, accountId, automationId: { $exists: false } }),
      EmailCampaignModel.countDocuments({ organizationId, accountId, status: "DRAFT" }),
      EmailCampaignModel.countDocuments({ organizationId, accountId, status: "SCHEDULED" }),
    ]);

    return {
      range,
      from: start,
      to: end,
      totals: current,
      previous,
      kpis: kpisOf(current, previous),
      funnel: [
        { key: "sent", label: "Sent", value: current.sent },
        { key: "delivered", label: "Delivered", value: current.delivered },
        { key: "opened", label: "Opened", value: current.opened },
        { key: "clicked", label: "Clicked", value: current.clicked },
      ],
      deliverability: { score: deliverabilityScore(current), previous: deliverabilityScore(previous), ...ratesOf(current) },
      series,
      top,
      counts: { campaigns: campaignCount, drafts: draftCount, scheduled: scheduledCount },
    };
  }

  private async campaign(organizationId: string, accountId: string, id: string) {
    if (!Types.ObjectId.isValid(id)) throw HttpError.notFound("Campaign not found", undefined, "CAMPAIGN_NOT_FOUND");
    const c = await EmailCampaignModel.findOne({ _id: id, organizationId, accountId });
    if (!c) throw HttpError.notFound("Campaign not found", undefined, "CAMPAIGN_NOT_FOUND");
    return c;
  }

  async report(organizationId: string, accountId: string, id: string) {
    const campaign = await this.campaign(organizationId, accountId, id);
    const cid = campaign._id;
    const totals = await this.totals({ campaignId: cid });

    // Hourly for the first 2 days after sending, then daily.
    const started = campaign.startedAt ?? campaign.createdAt;
    const hourly = Date.now() - +started < 2 * 86_400_000;
    const format = hourly ? "%Y-%m-%dT%H:00" : "%Y-%m-%d";
    const timeline = await EmailEventModel.aggregate<{ _id: { t: string; e: string }; n: number }>([
      { $match: { campaignId: cid, eventType: { $in: [EMAIL_EVENT_TYPE.OPENED, EMAIL_EVENT_TYPE.CLICKED] } } },
      { $group: { _id: { t: { $dateToString: { format, date: "$occurredAt" } }, e: "$eventType" }, n: { $sum: 1 } } },
      { $sort: { "_id.t": 1 } },
    ]);
    const points = new Map<string, { at: string; opens: number; clicks: number }>();
    for (const row of timeline) {
      const p = points.get(row._id.t) ?? { at: row._id.t, opens: 0, clicks: 0 };
      if (row._id.e === EMAIL_EVENT_TYPE.OPENED) p.opens += row.n;
      else p.clicks += row.n;
      points.set(row._id.t, p);
    }

    const [links, devices, clients, bounceKinds, bounceReasons, bounceDomains] = await Promise.all([
      EmailEventModel.aggregate<{ _id: string; clicks: number; people: string[] }>([
        { $match: { campaignId: cid, eventType: EMAIL_EVENT_TYPE.CLICKED, url: { $nin: [null, ""] } } },
        { $group: { _id: "$url", clicks: { $sum: 1 }, people: { $addToSet: "$recipientId" } } },
        { $sort: { clicks: -1 } },
        { $limit: 10 },
      ]),
      EmailCampaignRecipientModel.aggregate<{ _id: string; n: number }>([
        { $match: { campaignId: cid, device: { $nin: [null, ""] } } },
        { $group: { _id: "$device", n: { $sum: 1 } } },
      ]),
      EmailCampaignRecipientModel.aggregate<{ _id: string; n: number }>([
        { $match: { campaignId: cid, client: { $nin: [null, ""] } } },
        { $group: { _id: "$client", n: { $sum: 1 } } },
        { $sort: { n: -1 } },
      ]),
      EmailCampaignRecipientModel.aggregate<{ _id: string; n: number }>([
        { $match: { campaignId: cid, bouncedAt: { $ne: null } } },
        { $group: { _id: { $ifNull: ["$bounceKind", "hard"] }, n: { $sum: 1 } } },
      ]),
      EmailCampaignRecipientModel.aggregate<{ _id: { label: string; smtp: string; kind: string }; n: number }>([
        { $match: { campaignId: cid, bouncedAt: { $ne: null } } },
        { $group: { _id: { label: { $ifNull: ["$bounceLabel", "Bounced"] }, smtp: { $ifNull: ["$bounceSmtp", ""] }, kind: { $ifNull: ["$bounceKind", "hard"] } }, n: { $sum: 1 } } },
        { $sort: { n: -1 } },
        { $limit: 10 },
      ]),
      EmailCampaignRecipientModel.aggregate<{ _id: string; n: number }>([
        { $match: { campaignId: cid, bouncedAt: { $ne: null } } },
        { $group: { _id: { $arrayElemAt: [{ $split: ["$email", "@"] }, 1] }, n: { $sum: 1 } } },
        { $sort: { n: -1 } },
        { $limit: 6 },
      ]),
    ]);

    const share = (rows: { _id: string; n: number }[]) => {
      const total = rows.reduce((s, r) => s + r.n, 0);
      return rows.map((r) => ({ label: r._id, count: r.n, percent: pct(r.n, total) ?? 0 }));
    };

    return {
      campaign: campaign.toJSON(),
      totals,
      rates: ratesOf(totals),
      timeline: { unit: hourly ? "hour" : "day", points: [...points.values()] },
      links: links.map((l) => ({ url: l._id, clicks: l.clicks, people: l.people.length })),
      devices: share(devices.filter((d) => d._id !== "unknown")),
      clients: share(clients),
      bounces: {
        hard: bounceKinds.find((b) => b._id === "hard")?.n ?? 0,
        soft: bounceKinds.find((b) => b._id === "soft")?.n ?? 0,
        reasons: bounceReasons.map((r) => ({ label: r._id.label, smtp: r._id.smtp || null, kind: r._id.kind, count: r.n })),
        domains: bounceDomains.map((d) => ({ domain: d._id, count: d.n })),
      },
    };
  }

  /** Everything that happened to one recipient of a campaign, oldest first. */
  async recipientTimeline(organizationId: string, accountId: string, campaignId: string, recipientId: string) {
    const campaign = await this.campaign(organizationId, accountId, campaignId);
    if (!Types.ObjectId.isValid(recipientId)) throw HttpError.notFound("Recipient not found", undefined, "RECIPIENT_NOT_FOUND");
    const recipient = await EmailCampaignRecipientModel.findOne({ _id: recipientId, campaignId: campaign._id });
    if (!recipient) throw HttpError.notFound("Recipient not found", undefined, "RECIPIENT_NOT_FOUND");
    const events = await EmailEventModel.find({ campaignId: campaign._id, recipientId: recipient._id }).sort({ occurredAt: 1 }).limit(200).lean();

    const items: { type: string; at: Date; detail?: string }[] = [];
    if (recipient.queuedAt) items.push({ type: "QUEUED", at: recipient.queuedAt });
    if (recipient.sentAt) items.push({ type: "SENT", at: recipient.sentAt });
    for (const e of events) {
      if (e.eventType === EMAIL_EVENT_TYPE.SENT) continue;
      const meta = (e.metadata ?? {}) as { label?: string; smtp?: string; client?: string; device?: string };
      const detail =
        e.eventType === EMAIL_EVENT_TYPE.CLICKED
          ? e.url
          : e.eventType === EMAIL_EVENT_TYPE.BOUNCED
            ? [meta.label, meta.smtp].filter(Boolean).join(" · ")
            : e.eventType === EMAIL_EVENT_TYPE.OPENED && meta.client
              ? [meta.client, meta.device !== "unknown" ? meta.device : null].filter(Boolean).join(" · ")
              : undefined;
      items.push({ type: e.eventType, at: e.occurredAt, detail });
    }
    if (recipient.status === "FAILED") items.push({ type: "FAILED", at: recipient.updatedAt, detail: recipient.error });
    items.sort((a, b) => +new Date(a.at) - +new Date(b.at));
    return { recipient: recipient.toJSON(), campaign: { id: String(campaign._id), name: campaign.name }, events: items };
  }

  async exportRecipients(organizationId: string, accountId: string, id: string) {
    const campaign = await this.campaign(organizationId, accountId, id);
    const iso = (d?: Date | null) => (d ? new Date(d).toISOString() : "");
    const lines = [csvLine(["Email", "Name", "Status", "Sent", "Delivered", "Opened", "Clicked", "Clicks", "Bounced", "Bounce type", "Bounce reason", "Unsubscribed", "Inbox app", "Device"])];
    const cursor = EmailCampaignRecipientModel.find({ campaignId: campaign._id }).sort({ createdAt: 1 }).lean().cursor();
    for await (const r of cursor) {
      lines.push(
        csvLine(
          [
            r.email,
            r.name ?? "",
            r.status,
            iso(r.sentAt),
            iso(r.deliveredAt),
            iso(r.openedAt),
            iso(r.clickedAt),
            String(r.clickCount ?? 0),
            iso(r.bouncedAt),
            r.bounceKind ?? "",
            [r.bounceLabel, r.bounceSmtp].filter(Boolean).join(" "),
            iso(r.unsubscribedAt),
            r.client ?? "",
            r.device ?? "",
          ].map((v) => sanitizeFormulaCell(String(v))),
        ),
      );
    }
    const safe = campaign.name.replace(/[^\w -]+/g, "").trim().replace(/\s+/g, "-") || "campaign";
    return { fileName: `${safe}-recipients.csv`, csv: `﻿${lines.join("")}` };
  }

  /**
   * Sending-domain health (Figma N8 "Deliverability"): SES verification + DKIM from Amazon,
   * SPF / DMARC read from public DNS. Returns the exact records to add.
   */
  async deliverability(domain: string, region: string) {
    const clean = String(domain ?? "").trim().toLowerCase().replace(/^.*@/, "");
    if (!/^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(clean)) {
      throw HttpError.badRequest("Enter a domain like yourcompany.com", undefined, "DOMAIN_INVALID");
    }
    const txt = async (name: string) => {
      try {
        return (await dns.resolveTxt(name)).map((parts) => parts.join(""));
      } catch {
        return [] as string[];
      }
    };
    const cname = async (name: string) => {
      try {
        return await dns.resolveCname(name);
      } catch {
        return [] as string[];
      }
    };

    let verification: string = "NotStarted";
    let verificationToken: string | undefined;
    let dkimTokens: string[] = [];
    let dkimStatus: string = "NotStarted";
    let sesError: string | undefined;
    if (this.ses) {
      try {
        const v = await this.ses.send(new GetIdentityVerificationAttributesCommand({ Identities: [clean] }));
        const attrs = v.VerificationAttributes?.[clean];
        verification = attrs?.VerificationStatus ?? "NotStarted";
        verificationToken = attrs?.VerificationToken;
        const d = await this.ses.send(new GetIdentityDkimAttributesCommand({ Identities: [clean] }));
        const dk = d.DkimAttributes?.[clean];
        dkimTokens = dk?.DkimTokens ?? [];
        dkimStatus = dk?.DkimVerificationStatus ?? "NotStarted";
      } catch (error) {
        sesError = sesProblem(error).message;
      }
    } else sesError = "Amazon SES isn't configured on this server.";

    const [rootTxt, dmarcTxt, ...dkimCnames] = await Promise.all([
      txt(clean),
      txt(`_dmarc.${clean}`),
      ...dkimTokens.map((t) => cname(`${t}._domainkey.${clean}`)),
    ]);
    const spf = rootTxt.find((r) => /^v=spf1/i.test(r));
    const dmarc = dmarcTxt.find((r) => /^v=DMARC1/i.test(r));
    const spfOk = !!spf && /include:amazonses\.com/i.test(spf);
    const verifyTxt = verificationToken ? (await txt(`_amazonses.${clean}`)).includes(verificationToken) : false;

    type Rec = { type: "TXT" | "CNAME"; purpose: string; name: string; value: string; status: "verified" | "pending" | "failed" | "missing"; found?: string; help: string };
    const records: Rec[] = [];
    if (verificationToken) {
      records.push({
        type: "TXT",
        purpose: "Ownership",
        name: `_amazonses.${clean}`,
        value: verificationToken,
        status: verification === "Success" ? "verified" : verifyTxt ? "pending" : verification === "Failed" ? "failed" : "missing",
        help: "Proves to Amazon that you own the domain.",
      });
    }
    records.push({
      type: "TXT",
      purpose: "SPF",
      name: clean,
      value: spf && !spfOk ? spf.replace(/\s*(~|-|\?)all\s*$/i, " include:amazonses.com $1all").trim() : "v=spf1 include:amazonses.com ~all",
      status: spfOk ? "verified" : spf ? "failed" : "missing",
      found: spf,
      help: spf && !spfOk ? "You already have an SPF record: add include:amazonses.com to it (don't create a second one)." : "Lets inboxes know Amazon may send for you.",
    });
    dkimTokens.forEach((token, i) => {
      const value = `${token}.dkim.amazonses.com`;
      const found = dkimCnames[i]?.[0];
      records.push({
        type: "CNAME",
        purpose: `DKIM ${i + 1}`,
        name: `${token}._domainkey.${clean}`,
        value,
        status: dkimStatus === "Success" ? "verified" : found === value ? "pending" : dkimStatus === "Failed" ? "failed" : "missing",
        found,
        help: "Signs your emails so they can't be faked.",
      });
    });
    records.push({
      type: "TXT",
      purpose: "DMARC",
      name: `_dmarc.${clean}`,
      value: dmarc ?? `v=DMARC1; p=none; rua=mailto:dmarc@${clean}`,
      status: dmarc ? "verified" : "missing",
      found: dmarc,
      help: dmarc && /p=none/i.test(dmarc) ? "Present. When reports look clean, change p=none to p=quarantine." : "Tells inboxes what to do with emails that fail SPF/DKIM. Gmail and Yahoo require it for bulk senders.",
    });

    return {
      domain: clean,
      region,
      ses: { verification, dkim: dkimStatus, error: sesError, setUp: !!verificationToken || dkimTokens.length > 0 },
      ready: verification === "Success" && dkimStatus === "Success" && !!dmarc,
      records,
    };
  }

  /** Starts SES verification + Easy DKIM for a domain, so its records can be shown. */
  async setUpDomain(domain: string) {
    if (!this.ses) throw HttpError.badRequest("Amazon SES isn't configured on this server.", undefined, "SES_NOT_CONFIGURED");
    const clean = String(domain ?? "").trim().toLowerCase();
    try {
      await this.ses.send(new VerifyDomainIdentityCommand({ Domain: clean }));
      await this.ses.send(new VerifyDomainDkimCommand({ Domain: clean }));
    } catch (error) {
      const problem = sesProblem(error);
      // The full Amazon message (which action is missing) goes to the server log only.
      logger.warn(`SES domain setup failed for ${clean}: ${(error as Error)?.message}`);
      throw problem.permission
        ? new HttpError(503, problem.message, undefined, "SES_PERMISSION")
        : HttpError.badRequest(problem.message, undefined, "SES_ERROR");
    }
    return { domain: clean };
  }
}

/** SES actions the server's AWS user needs for the Deliverability page and own-address sending. */
export const SES_DOMAIN_ACTIONS = [
  "ses:VerifyDomainIdentity",
  "ses:VerifyDomainDkim",
  "ses:GetIdentityVerificationAttributes",
  "ses:GetIdentityDkimAttributes",
];

/**
 * Amazon's error in words a customer can act on. Never passes on Amazon's own text: it holds the
 * AWS account id and user name ("arn:aws:iam::…:user/…").
 */
export function sesProblem(error: unknown): { permission: boolean; message: string } {
  const e = error as { name?: string; Code?: string; message?: string };
  const code = String(e?.name || e?.Code || "");
  if (/AccessDenied|NotAuthorized|UnauthorizedOperation/i.test(code) || /not authorized to perform/i.test(String(e?.message ?? ""))) {
    return {
      permission: true,
      message: "Domain setup isn't switched on for this workspace yet. Our team has been told; please try again later or contact support.",
    };
  }
  if (/Throttl/i.test(code)) return { permission: false, message: "Amazon is busy. Try again in a minute." };
  return { permission: false, message: "Amazon SES couldn't do that right now. Try again in a few minutes." };
}
