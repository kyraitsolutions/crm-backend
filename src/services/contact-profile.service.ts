import { Types } from "mongoose";

import { ActivityLog } from "../models/activityLog.model.js";
import { ContactModel } from "../models/contact.model.js";
import { EmailActivity } from "../models/emailActivity.model.js";
import { EmailCampaignRecipientModel } from "../models/email-campaign-recipient.model.js";
import { EmailCampaignModel } from "../models/email-campaign.model.js";
import { EmailGroupMemberModel, EmailGroupModel, EmailHealthModel } from "../models/email-group.model.js";
import { EmailSuppressionModel } from "../models/email-suppression.model.js";
import { HttpError } from "../utils/http.error.js";
import { VERIFY_REASON_LABEL, type VerifyReason } from "../utils/email-verify.js";

/**
 * Everything the contact details page shows about one person: the contact, the emails they got
 * (written in Kyra and from campaigns), the email groups they're in, whether their address works,
 * and what changed on the record.
 */
export class ContactProfileService {
  async profile(ctx: { organizationId: string; accountId: string }, contactId: string) {
    if (!Types.ObjectId.isValid(contactId)) throw HttpError.notFound("Contact not found");
    const contact = await ContactModel.findOne({ _id: contactId, accountId: ctx.accountId }).lean();
    if (!contact) throw HttpError.notFound("Contact not found");
    const email = String(contact.email ?? "").toLowerCase();
    const byPerson = email ? [{ contactId: contact._id }, { email }] : [{ contactId: contact._id }];

    const [composed, received, memberships, health, suppression, activity] = await Promise.all([
      EmailActivity.find({ accountId: ctx.accountId, $or: email ? [{ contactId: contact._id }, { to: email }] : [{ contactId: contact._id }] })
        .sort({ createdAt: -1 })
        .limit(30)
        .select("subject status type sentAt openedAt createdAt scheduledAt to")
        .lean(),
      EmailCampaignRecipientModel.find({ organizationId: ctx.organizationId, accountId: ctx.accountId, $or: byPerson })
        .sort({ createdAt: -1 })
        .limit(30)
        .select("campaignId status sentAt deliveredAt openedAt clickedAt bouncedAt bounceKind bounceLabel unsubscribedAt createdAt")
        .lean(),
      email ? EmailGroupMemberModel.find({ accountId: ctx.accountId, email }).select("groupId verification createdAt").lean() : [],
      email ? EmailHealthModel.findOne({ organizationId: ctx.organizationId, email }).lean() : null,
      email ? EmailSuppressionModel.findOne({ organizationId: ctx.organizationId, email }).select("reason source createdAt").lean() : null,
      ActivityLog.find({ entityType: "contact", entityId: contact._id }).sort({ createdAt: -1 }).limit(30).select("action actor createdAt metadata").lean(),
    ]);

    const [campaigns, groups] = await Promise.all([
      EmailCampaignModel.find({ _id: { $in: received.map((r) => r.campaignId) } }).select("name subject automationId").lean(),
      EmailGroupModel.find({ _id: { $in: memberships.map((m) => m.groupId) }, accountId: ctx.accountId }).select("name color").lean(),
    ]);
    const campaignOf = new Map(campaigns.map((c) => [String(c._id), c]));
    const groupOf = new Map(groups.map((g) => [String(g._id), g]));

    const emails = [
      ...composed.map((e) => ({
        id: String(e._id),
        kind: "direct" as const,
        subject: e.subject,
        status: String(e.status),
        at: e.sentAt ?? e.scheduledAt ?? (e as { createdAt?: Date }).createdAt,
        openedAt: e.openedAt ?? null,
        clickedAt: null,
        bounce: null as string | null,
      })),
      ...received.map((r) => {
        const c = campaignOf.get(String(r.campaignId));
        return {
          id: String(r._id),
          kind: c?.automationId ? ("automation" as const) : ("campaign" as const),
          campaignId: String(r.campaignId),
          name: c?.name,
          subject: c?.subject ?? "",
          status: String(r.status),
          at: r.sentAt ?? r.createdAt,
          openedAt: r.openedAt ?? null,
          clickedAt: r.clickedAt ?? null,
          bounce: r.bouncedAt ? (r.bounceLabel ?? (r.bounceKind === "soft" ? "Soft bounce" : "Bounced")) : null,
        };
      }),
    ].sort((a, b) => +new Date(b.at ?? 0) - +new Date(a.at ?? 0));

    const opened = emails.filter((e) => e.openedAt).length;
    return {
      contact: { ...contact, id: String(contact._id), _id: undefined },
      emails,
      stats: { emails: emails.length, opened, clicked: emails.filter((e) => e.clickedAt).length, lastEmailAt: emails[0]?.at ?? null },
      groups: memberships
        .filter((m) => groupOf.has(String(m.groupId)))
        .map((m) => {
          const g = groupOf.get(String(m.groupId))!;
          return {
            id: String(g._id),
            name: g.name,
            color: g.color,
            status: m.verification?.status ?? "unchecked",
            reason: m.verification?.reason ? VERIFY_REASON_LABEL[m.verification.reason as VerifyReason] : undefined,
            since: m.createdAt,
          };
        }),
      health: {
        suppressed: suppression ? { reason: suppression.reason, source: suppression.source, at: suppression.createdAt } : null,
        hardBounce: !!health?.hardBounce,
        softBounces: health?.softBounces ?? 0,
        lastBounce: health?.lastBounceAt ? { at: health.lastBounceAt, label: health.lastBounceLabel, smtp: health.lastBounceSmtp } : null,
        lastDeliveredAt: health?.lastDeliveredAt ?? null,
      },
      activity: activity.map((a) => ({ id: String(a._id), action: a.action, at: a.createdAt, actor: (a.actor as { name?: string; type?: string } | undefined)?.name || (a.actor as { type?: string } | undefined)?.type || "system" })),
    };
  }
}

export const contactProfileService = new ContactProfileService();
