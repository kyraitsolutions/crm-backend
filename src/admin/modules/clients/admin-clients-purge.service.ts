import { DeleteObjectsCommand } from "@aws-sdk/client-s3";
import mongoose, { Types } from "mongoose";

import { config } from "../../../config/index.js";
import { s3Client } from "../../../config/s3.client.js";
import { AccountModel } from "../../../models/accounts.model.js";
import { EmailCampaignModel } from "../../../models/email-campaign.model.js";
import { EmailTrackingLinkModel } from "../../../models/email-tracking-link.model.js";
import { EmailActivity } from "../../../models/emailActivity.model.js";
import { IntegrationCredentialModel } from "../../../models/integration-credential.model.js";
import { IntegrationModel } from "../../../models/integration.model.js";
import { MediaFileModel } from "../../../models/media-file.model.js";
import { Organization } from "../../../models/organization.model.js";
import { OrganizationMember } from "../../../models/organizationMember.model.js";
import { RolePermissionModel } from "../../../models/role-permissions.js";
import { RoleModel } from "../../../models/role.model.js";
import { UserModel } from "../../../models/user.model.js";
import { HttpError } from "../../../utils/http.error.js";
import logger from "../../../utils/logger.js";
import { adminConfig } from "../../core/admin.config.js";
import { audit } from "../../core/admin-audit.js";
import type { AdminActor } from "../../core/admin-http.js";

// Erasing a client for good. Only a client that was deleted first (organizations.deletedAt) can be
// erased: by a super admin ("Delete permanently"), or by the worker once ADMIN_CLIENT_RETENTION_DAYS
// have passed since the delete. Until then a delete can be undone.
//
// Removed: the company, its workspaces, and every document in any collection that points at them
// (organizationId / accountId: leads, contacts, chats, campaigns, chatbots, AI agent, notifications,
// roles, …), the few records that hang off those (campaign tracking links, integration secrets,
// role permissions), the files they uploaded to S3, and the people's logins when they belong to no
// other company.
// Kept: invoices and payment records (tax law: GST invoices are kept for years), the admin audit
// log, and catalog data (plans, add-ons, offers, permissions). They keep the company id, which no
// longer points anywhere.

/** Collections the sweep never touches. */
const KEEP = new Set([
  "invoices",
  "invoicecounters",
  "subscriptionpayments",
  "billingproviderevents",
  "billingaddons",
  "billingcoupons",
  "planfeatures",
  "plans",
  "permissions",
  "adminauditlogs",
  "adminusers",
  "notificationeventtypes",
  "organizations",
  "users",
]);

export type PurgeResult = { id: string; name: string; removed: Record<string, number>; filesRemoved: number; usersRemoved: number; kept: { invoices: number; payments: number } };

/** Both ways an id may be stored (ObjectId or its string). */
const both = (ids: Types.ObjectId[]) => ids.flatMap((id) => [id, String(id)]);

async function removeFiles(keys: string[]) {
  const bucket = config.aws.bucket;
  if (!bucket || !keys.length) return 0;
  let removed = 0;
  for (let i = 0; i < keys.length; i += 1000) {
    const batch = keys.slice(i, i + 1000);
    try {
      const res = await s3Client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true } }));
      removed += batch.length - (res.Errors?.length || 0);
    } catch (error) {
      // Files are best effort: the database records go regardless, and S3 can be cleaned later.
      logger.warn("Client erase: S3 files not removed", { count: batch.length, error: (error as Error).message });
    }
  }
  return removed;
}

export async function purgeOrganization(organizationId: string, actor: AdminActor | null, why: string): Promise<PurgeResult> {
  const db = mongoose.connection.db;
  if (!db) throw HttpError.internal("The database isn't connected.");
  const org = await Organization.findById(organizationId).lean<{ _id: Types.ObjectId; name: string; createdBy?: Types.ObjectId; deletedAt?: Date | null }>();
  if (!org) throw HttpError.notFound("Client not found.", undefined, "CLIENT_NOT_FOUND");
  if (!org.deletedAt) throw HttpError.conflict("Delete the client first. Only deleted clients can be erased.", undefined, "CLIENT_NOT_DELETED");

  const orgId = org._id;
  const accountIds = (await AccountModel.find({ organizationId: orgId }).select("_id").lean()).map((a) => a._id as Types.ObjectId);
  const memberUserIds = (await OrganizationMember.find({ organizationId: orgId }).select("userId").lean()).map((m: any) => m.userId).filter(Boolean);
  const userIds = [...new Map([...memberUserIds, org.createdBy].filter(Boolean).map((id) => [String(id), new Types.ObjectId(String(id))])).values()];
  const scope = { $or: [{ organizationId: { $in: both([orgId]) } }, ...(accountIds.length ? [{ accountId: { $in: both(accountIds) } }] : [])] };

  // Files first, while the records that name them still exist.
  const mediaKeys = (await MediaFileModel.find({ accountId: { $in: both(accountIds) } }).select("key").lean()).map((f) => f.key).filter(Boolean);
  const attachmentKeys = (await EmailActivity.find({ accountId: { $in: both(accountIds) }, "attachments.0": { $exists: true } }).select("attachments.key").lean<{ attachments?: { key?: string }[] }[]>())
    .flatMap((a) => (a.attachments || []).map((x) => x.key || ""))
    .filter(Boolean);
  const filesRemoved = await removeFiles([...new Set([...mediaKeys, ...attachmentKeys])]);

  const removed: Record<string, number> = {};
  const note = (name: string, count: number) => {
    if (count) removed[name] = (removed[name] || 0) + count;
  };

  // Records that point at the client's records instead of at the client.
  const roleIds = (await RoleModel.find({ organizationId: orgId }).select("_id").lean()).map((r) => r._id);
  if (roleIds.length) note(RolePermissionModel.collection.name, (await RolePermissionModel.deleteMany({ roleId: { $in: roleIds } })).deletedCount);
  const campaignIds = (await EmailCampaignModel.find(scope).select("_id").lean()).map((c) => c._id);
  if (campaignIds.length) note(EmailTrackingLinkModel.collection.name, (await EmailTrackingLinkModel.deleteMany({ campaignId: { $in: campaignIds } })).deletedCount);
  const integrationIds = (await IntegrationModel.find(scope).select("_id").lean()).map((i) => i._id);
  if (integrationIds.length) note(IntegrationCredentialModel.collection.name, (await IntegrationCredentialModel.deleteMany({ integrationId: { $in: both(integrationIds as Types.ObjectId[]) } })).deletedCount);

  // Every other collection: whatever points at the company or one of its workspaces.
  const collections = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).filter((name) => !name.startsWith("system.") && !KEEP.has(name));
  for (const name of collections) {
    note(name, (await db.collection(name).deleteMany(scope)).deletedCount);
  }

  // People: their login goes only when they're in no other company (members of other companies
  // just lose this one, which the sweep above already did).
  const stillElsewhere = new Set(
    [
      ...(await OrganizationMember.find({ userId: { $in: userIds } }).select("userId").lean()).map((m: any) => String(m.userId)),
      ...(await Organization.find({ _id: { $ne: orgId }, createdBy: { $in: userIds } }).select("createdBy").lean()).map((o: any) => String(o.createdBy)),
    ],
  );
  const orphanIds = userIds.filter((id) => !stillElsewhere.has(String(id)));
  if (orphanIds.length) {
    for (const name of collections) note(name, (await db.collection(name).deleteMany({ userId: { $in: both(orphanIds) } })).deletedCount);
    note("users", (await UserModel.deleteMany({ _id: { $in: orphanIds } })).deletedCount);
  }

  note("organizations", (await Organization.deleteOne({ _id: orgId })).deletedCount);

  const [invoices, payments] = await Promise.all([db.collection("invoices").countDocuments({ organizationId: orgId }), db.collection("subscriptionpayments").countDocuments({ organizationId: orgId })]);
  const total = Object.values(removed).reduce((sum, n) => sum + n, 0);
  await audit(actor, {
    action: "client.purge",
    targetType: "client",
    targetId: String(orgId),
    targetLabel: org.name,
    summary: `Erased ${org.name} for good (${why}): ${total} records, ${filesRemoved} files, ${orphanIds.length} logins. Kept ${invoices} invoices and ${payments} payments.`,
    after: { removed, filesRemoved, usersRemoved: orphanIds.length, kept: { invoices, payments } },
  });
  logger.info("Client erased", { organizationId: String(orgId), why, total, filesRemoved, usersRemoved: orphanIds.length });
  return { id: String(orgId), name: org.name, removed, filesRemoved, usersRemoved: orphanIds.length, kept: { invoices, payments } };
}

/** When a deleted client will be erased (null: never automatically). */
export const purgeDate = (deletedAt?: Date | string | null) => {
  const days = adminConfig.clientRetentionDays;
  if (!deletedAt || !days) return null;
  return new Date(new Date(deletedAt).getTime() + days * 86_400_000);
};

/** Worker: erases clients deleted more than ADMIN_CLIENT_RETENTION_DAYS ago, a few per run. */
export async function purgeExpiredClients(limit = 20) {
  const days = adminConfig.clientRetentionDays;
  if (!days) return { erased: 0 };
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const due = await Organization.find({ deletedAt: { $ne: null, $lte: cutoff } }).select("_id").limit(limit).lean();
  let erased = 0;
  for (const org of due) {
    try {
      await purgeOrganization(String(org._id), null, `${days} days after it was deleted`);
      erased += 1;
    } catch (error) {
      logger.error("Client erase failed", { organizationId: String(org._id), error: (error as Error).message });
    }
  }
  return { erased };
}
