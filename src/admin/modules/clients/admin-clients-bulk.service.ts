import { Types } from "mongoose";
import type { z } from "zod";

import { SUBSCRIPTION_STATUS } from "../../../constants/subscription.constant.js";
import { OrganizationSubscription, type OrganizationSubscriptionDocument } from "../../../models/organization-subscription.model.js";
import { Organization } from "../../../models/organization.model.js";
import { SubscriptionEvent } from "../../../models/subscription-event.model.js";
import { UserModel } from "../../../models/user.model.js";
import { UserProfileModel } from "../../../models/userProfile.model.js";
import { billingConfig } from "../../../shared/billing/billing.config.js";
import { emailButton, emailFrame, esc, sendBrandedEmail } from "../../../shared/email/branded-email.js";
import { HttpError } from "../../../utils/http.error.js";
import logger from "../../../utils/logger.js";
import { audit } from "../../core/admin-audit.js";
import type { AdminActor } from "../../core/admin-http.js";
import { roleCan } from "../../core/admin-permissions.js";
import { purgeOrganization } from "./admin-clients-purge.service.js";
import { BULK_MAX, type announceSchema, type bulkActionSchema, type bulkTargetSchema } from "./admin-clients.dto.js";
import { clientFilter } from "./admin-clients.service.js";

// Bulk actions on clients picked in the list (or every client matching its filters):
//   pause    subscription on hold: the client can't use the CRM until resumed (dates keep running)
//   resume   back to the status it had before the pause
//   end      cancel now, or at the end of the current period
//   delete   hide the client and put its subscription on hold. Nothing is erased: restore undoes it
//   restore  undo a delete
//   purge    erase a deleted client for good (see admin-clients-purge.service.ts); invoices are kept
// and an email to the clients (feature news, notices). Each client is handled on its own: one
// that can't take the action is skipped with a reason and the rest still go through.

const HOLD_EVENT = { PAUSED: "ADMIN_PAUSED", RESUMED: "ADMIN_RESUMED", ENDED: "ADMIN_ENDED", DELETED: "ADMIN_CLIENT_DELETED", RESTORED: "ADMIN_CLIENT_RESTORED" } as const;
const LIVE = new Set<string>([SUBSCRIPTION_STATUS.TRIALING, SUBSCRIPTION_STATUS.ACTIVE, SUBSCRIPTION_STATUS.PAST_DUE]);
const ENDED = new Set<string>([SUBSCRIPTION_STATUS.CANCELED, SUBSCRIPTION_STATUS.EXPIRED]);

type Target = z.output<typeof bulkTargetSchema>;
type Org = { _id: Types.ObjectId; name: string; email?: string; billingEmail?: string; createdBy?: Types.ObjectId; deletedAt?: Date | null };
export type BulkResult = { action: string; total: number; done: number; skipped: { id: string; name: string; reason: string }[]; failed: { id: string; name: string; error: string }[] };

const PERMISSION = { pause: "subscriptions.edit", resume: "subscriptions.edit", end: "subscriptions.edit", delete: "clients.delete", restore: "clients.delete", purge: "clients.delete" } as const;
const VERB = { pause: "Paused", resume: "Resumed", end: "Ended the subscription of", delete: "Deleted", restore: "Restored", purge: "Erased" } as const;

/** The clients a target names, at most BULK_MAX. */
async function resolveTarget(target: Target, includeDeleted: boolean): Promise<Org[]> {
  if ("ids" in target) {
    const unique = [...new Set(target.ids.map((id) => id.toLowerCase()))];
    return Organization.find({ _id: { $in: unique.map((id) => new Types.ObjectId(id)) } }).select("name email billingEmail createdBy deletedAt").lean<Org[]>();
  }
  const filter = await clientFilter(target.filter || {});
  // "Every matching client" in the Deleted view is the deleted ones; elsewhere deleted are hidden.
  if (includeDeleted && target.filter?.status === "deleted") filter.deletedAt = { $ne: null };
  const orgs = await Organization.find(filter).select("name email billingEmail createdBy deletedAt").limit(BULK_MAX + 1).lean<Org[]>();
  if (orgs.length > BULK_MAX) {
    throw HttpError.badRequest(`That's more than ${BULK_MAX} clients. Narrow the filters, or work in smaller groups.`, undefined, "BULK_TOO_MANY");
  }
  return orgs;
}

/** Puts a live subscription on hold; returns false when there is nothing to pause. */
function hold(sub: OrganizationSubscriptionDocument, reason: "paused" | "deleted") {
  if (!LIVE.has(sub.status)) return false;
  sub.statusBeforePause = sub.status;
  sub.status = SUBSCRIPTION_STATUS.PAUSED;
  sub.pausedAt = new Date();
  sub.holdReason = reason;
  return true;
}

function release(sub: OrganizationSubscriptionDocument) {
  const before = sub.statusBeforePause;
  const trialLeft = sub.trialEndAt && sub.trialEndAt.getTime() > Date.now();
  // The CRM re-checks dates on every request, so a period that ended meanwhile shows as expired / due.
  sub.status = before && before !== SUBSCRIPTION_STATUS.PAUSED ? before : trialLeft ? SUBSCRIPTION_STATUS.TRIALING : SUBSCRIPTION_STATUS.ACTIVE;
  sub.pausedAt = undefined;
  sub.holdReason = undefined;
  sub.statusBeforePause = undefined;
}

async function applyOne(actor: AdminActor, org: Org, input: z.output<typeof bulkActionSchema>): Promise<string | null> {
  const organizationId = String(org._id);
  if (input.action === "purge") {
    if (!org.deletedAt) return "Isn't deleted. Delete it first.";
    await purgeOrganization(organizationId, actor, input.reason ? `by ${actor.email}: ${input.reason}` : `by ${actor.email}`);
    return null; // purgeOrganization writes its own audit entry
  }
  const sub = await OrganizationSubscription.findOne({ organizationId: org._id });
  const event = (eventType: string, metadata: Record<string, unknown> = {}) =>
    sub ? SubscriptionEvent.create({ subscriptionId: sub._id, organizationId, eventType, metadata: { ...metadata, adminId: actor.id, reason: input.reason } }) : null;
  const before = sub?.status || "none";

  switch (input.action) {
    case "pause":
      if (org.deletedAt) return "Deleted. Restore it first.";
      if (!sub) return "Has no plan to pause.";
      if (sub.status === SUBSCRIPTION_STATUS.PAUSED) return "Already paused.";
      if (!hold(sub, "paused")) return "Subscription has already ended.";
      await sub.save();
      await event(HOLD_EVENT.PAUSED, { from: before });
      break;
    case "resume":
      if (org.deletedAt) return "Deleted. Restore it first.";
      if (!sub || sub.status !== SUBSCRIPTION_STATUS.PAUSED) return "Isn't paused.";
      release(sub);
      await sub.save();
      await event(HOLD_EVENT.RESUMED, { to: sub.status });
      break;
    case "end":
      if (!sub) return "Has no plan to end.";
      if (ENDED.has(sub.status)) return "Subscription has already ended.";
      if (input.endMode === "period_end" && sub.status !== SUBSCRIPTION_STATUS.PAUSED) {
        if (sub.cancelAtPeriodEnd) return "Already set to end at period end.";
        sub.cancelAtPeriodEnd = true;
        sub.canceledAt = new Date();
      } else {
        sub.status = SUBSCRIPTION_STATUS.CANCELED;
        sub.canceledAt = new Date();
        sub.cancelAtPeriodEnd = false;
        sub.pausedAt = undefined;
        sub.holdReason = undefined;
        sub.statusBeforePause = undefined;
      }
      await sub.save();
      await event(HOLD_EVENT.ENDED, { from: before, mode: input.endMode });
      break;
    case "delete":
      if (org.deletedAt) return "Already deleted.";
      await Organization.updateOne({ _id: org._id }, { $set: { deletedAt: new Date(), deletedBy: actor.id, ...(input.reason ? { deleteReason: input.reason } : {}) } });
      if (sub && hold(sub, "deleted")) await sub.save();
      await event(HOLD_EVENT.DELETED, { from: before });
      break;
    case "restore":
      if (!org.deletedAt) return "Isn't deleted.";
      await Organization.updateOne({ _id: org._id }, { $unset: { deletedAt: 1, deletedBy: 1, deleteReason: 1 } });
      // Only undo the hold the delete made; a pause from before the delete stays.
      if (sub && sub.status === SUBSCRIPTION_STATUS.PAUSED && sub.holdReason === "deleted") {
        release(sub);
        await sub.save();
      }
      await event(HOLD_EVENT.RESTORED, { to: sub?.status || "none" });
      break;
  }

  const after = input.action === "delete" || input.action === "restore" ? undefined : (await OrganizationSubscription.findOne({ organizationId: org._id }).select("status cancelAtPeriodEnd").lean())?.status;
  await audit(actor, {
    action: `client.${input.action}`,
    targetType: "client",
    targetId: organizationId,
    targetLabel: org.name,
    organizationId,
    summary: `${VERB[input.action]} ${org.name}${input.action === "end" ? (input.endMode === "period_end" ? " (at period end)" : " (now)") : ""}${input.reason ? ` (${input.reason})` : ""}`,
    ...(after ? { before: { status: before }, after: { status: after } } : {}),
  });
  return null;
}

/** A first name for "Hi …", from the owner's profile. */
const firstName = (profile?: { firstName?: string } | null) => String(profile?.firstName || "").trim().split(/\s+/)[0] || "";

/** {{name}} and {{company}} in the subject and message. */
const fill = (text: string, vars: { name: string; company: string }) =>
  text.replace(/\{\{\s*name\s*\}\}/gi, vars.name || "there").replace(/\{\{\s*company\s*\}\}/gi, vars.company || "your team");

function announcementHtml(input: z.output<typeof announceSchema>, vars: { name: string; company: string }) {
  const paragraphs = fill(input.message, vars)
    .split(/\n{2,}/)
    .map((block) => `<p style="margin:0 0 12px;font-size:14px;line-height:1.6">${esc(block).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
  const button = input.buttonLabel && input.buttonUrl ? emailButton(input.buttonUrl, input.buttonLabel) : "";
  return emailFrame({ title: fill(input.subject, vars), bodyHtml: paragraphs + button });
}

/** Runs `work` over `items`, a few at a time (SES allows ~14 emails a second). */
async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) await work(items[next++]);
    }),
  );
}

export const adminClientsBulkService = {
  async apply(actor: AdminActor, input: z.output<typeof bulkActionSchema>): Promise<BulkResult> {
    if (!roleCan(actor.role, PERMISSION[input.action])) {
      throw HttpError.forbidden(PERMISSION[input.action] === "clients.delete" ? "Only a super admin can delete, restore or erase clients." : "You can't change subscriptions.", undefined, "ADMIN_FORBIDDEN");
    }
    const orgs = await resolveTarget(input.target, input.action === "restore" || input.action === "purge");
    if (!orgs.length) throw HttpError.badRequest("None of those clients were found.", undefined, "BULK_EMPTY");

    const result: BulkResult = { action: input.action, total: orgs.length, done: 0, skipped: [], failed: [] };
    for (const org of orgs) {
      try {
        const skip = await applyOne(actor, org, input);
        if (skip) result.skipped.push({ id: String(org._id), name: org.name, reason: skip });
        else result.done += 1;
      } catch (error) {
        logger.error("Admin bulk action failed for a client", { action: input.action, organizationId: String(org._id), error: (error as Error).message });
        result.failed.push({ id: String(org._id), name: org.name, error: "Something went wrong. Try this one again." });
      }
    }
    return result;
  },

  /** Emails the picked clients (or just the admin, for a test). */
  async announce(actor: AdminActor, input: z.output<typeof announceSchema>) {
    if (input.test) {
      const html = announcementHtml(input, { name: actor.name.split(/\s+/)[0] || "", company: "Your company" });
      const mail = await sendBrandedEmail({ to: actor.email, subject: `[Test] ${fill(input.subject, { name: actor.name, company: "Your company" })}`, html, replyTo: billingConfig.seller.email });
      if (!mail.status) {
        logger.warn("Admin test announcement not sent", { error: mail.error });
        throw HttpError.internal("The test email couldn't be sent. Check the server's email (SES) settings.", undefined, "ANNOUNCE_SEND_FAILED");
      }
      return { test: true, to: actor.email, sent: 1, failed: [] as { email: string; error: string }[], clients: 0, skipped: [] as { id: string; name: string; reason: string }[] };
    }

    const orgs = (await resolveTarget(input.target!, false)).filter((org) => !org.deletedAt);
    const ownerIds = orgs.map((org) => org.createdBy).filter(Boolean);
    const [owners, profiles] = await Promise.all([
      UserModel.find({ _id: { $in: ownerIds } }).select("email").lean(),
      UserProfileModel.find({ userId: { $in: ownerIds } }).select("userId firstName").lean(),
    ]);

    // One email per address, even when it belongs to several clients.
    const seen = new Set<string>();
    const messages: { email: string; vars: { name: string; company: string }; orgId: string }[] = [];
    const skipped: { id: string; name: string; reason: string }[] = [];
    for (const org of orgs) {
      const owner = owners.find((u) => String(u._id) === String(org.createdBy));
      const profile = profiles.find((p: any) => String(p.userId) === String(org.createdBy)) as { firstName?: string } | undefined;
      const addresses = [owner?.email, ...(input.audience === "owners_and_company" ? [org.billingEmail, org.email] : [])]
        .map((email) => String(email || "").trim().toLowerCase())
        .filter((email) => /^\S+@\S+\.\S+$/.test(email));
      const fresh = addresses.filter((email) => !seen.has(email));
      if (!addresses.length) skipped.push({ id: String(org._id), name: org.name, reason: "Has no email address." });
      for (const email of fresh) {
        seen.add(email);
        messages.push({ email, vars: { name: email === String(owner?.email || "").toLowerCase() ? firstName(profile) : "", company: org.name }, orgId: String(org._id) });
      }
    }
    if (!messages.length) throw HttpError.badRequest("None of those clients has an email address.", undefined, "ANNOUNCE_NO_RECIPIENTS");

    const failed: { email: string; error: string }[] = [];
    let sent = 0;
    await pool(messages, 5, async (message) => {
      const mail = await sendBrandedEmail({ to: message.email, subject: fill(input.subject, message.vars), html: announcementHtml(input, message.vars), replyTo: billingConfig.seller.email });
      if (mail.status) sent += 1;
      else failed.push({ email: message.email, error: String(mail.error || "Not sent").slice(0, 200) });
    });

    await audit(actor, {
      action: "clients.announce",
      targetType: "client",
      targetId: orgs.length === 1 ? String(orgs[0]._id) : "bulk",
      targetLabel: orgs.length === 1 ? orgs[0].name : `${orgs.length} clients`,
      summary: `Emailed "${input.subject}" to ${orgs.length} client${orgs.length === 1 ? "" : "s"} (${sent} sent${failed.length ? `, ${failed.length} failed` : ""})`,
      after: { subject: input.subject, audience: input.audience, sent, failed: failed.length, recipients: messages.length },
    });
    return { test: false, clients: orgs.length, sent, failed, skipped };
  },
};
