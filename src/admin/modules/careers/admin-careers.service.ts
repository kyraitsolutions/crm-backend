import { Types } from "mongoose";
import { z } from "zod";

import { AccountModel } from "../../../models/accounts.model.js";
import { Organization } from "../../../models/organization.model.js";
import { CareersSettingsModel } from "../../../modules/careers/models/careers-settings.model.js";
import { JobApplicationModel } from "../../../modules/careers/models/job-application.model.js";
import { JobOpeningModel } from "../../../modules/careers/models/job-opening.model.js";
import { linkedinConfig } from "../../../modules/careers/linkedin/linkedin.client.js";
import { HttpError } from "../../../utils/http.error.js";
import { audit } from "../../core/admin-audit.js";
import { escapeRegex, pagination, type AdminActor } from "../../core/admin-http.js";

// Careers & hiring access per client workspace: Kyra switches Careers (jobs, applications, the
// website API) and LinkedIn posting on or off. The workspace then runs it from the CRM, and can
// take its careers page off its website itself (websiteEnabled), which Kyra sees here.

export const careersAccessSchema = z
  .object({ enabled: z.boolean().optional(), linkedinAllowed: z.boolean().optional() })
  .refine((v) => v.enabled !== undefined || v.linkedinAllowed !== undefined, "Send enabled or linkedinAllowed.");

export const careersListSchema = z.object({
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(1000).catch(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).catch(25).default(25),
});

type TSettings = { accountId: Types.ObjectId; enabled?: boolean; enabledAt?: Date | null; enabledBy?: string; websiteEnabled?: boolean; linkedinAllowed?: boolean; careersPageUrl?: string; linkedin?: { memberName?: string; accessToken?: string } | null };

async function countsFor(accountIds: Types.ObjectId[]) {
  const now = new Date();
  const [jobs, open, apps, fresh] = await Promise.all([
    JobOpeningModel.aggregate([{ $match: { accountId: { $in: accountIds } } }, { $group: { _id: "$accountId", n: { $sum: 1 } } }]),
    JobOpeningModel.aggregate([
      { $match: { accountId: { $in: accountIds }, status: "open", $or: [{ closesAt: null }, { closesAt: { $gt: now } }] } },
      { $group: { _id: "$accountId", n: { $sum: 1 } } },
    ]),
    JobApplicationModel.aggregate([{ $match: { accountId: { $in: accountIds } } }, { $group: { _id: "$accountId", n: { $sum: 1 } } }]),
    JobApplicationModel.aggregate([{ $match: { accountId: { $in: accountIds }, stage: "new" } }, { $group: { _id: "$accountId", n: { $sum: 1 } } }]),
  ]);
  const map = (rows: { _id: unknown; n: number }[]) => new Map(rows.map((r) => [String(r._id), r.n]));
  return { jobs: map(jobs), open: map(open), apps: map(apps), fresh: map(fresh) };
}

function row(account: { _id: unknown; accountName?: string; email?: string; status?: string }, s: TSettings | undefined, c: Awaited<ReturnType<typeof countsFor>>) {
  const id = String(account._id);
  const enabled = Boolean(s?.enabled);
  return {
    accountId: id,
    name: account.accountName || "Workspace",
    email: account.email || "",
    status: account.status || "",
    enabled,
    enabledAt: s?.enabledAt ?? null,
    enabledBy: s?.enabledBy || "",
    websiteEnabled: enabled && s?.websiteEnabled !== false,
    linkedinAllowed: s?.linkedinAllowed !== false,
    linkedinConnected: Boolean(s?.linkedin?.accessToken),
    linkedinMember: s?.linkedin?.accessToken ? s.linkedin.memberName || "" : "",
    careersPageUrl: s?.careersPageUrl || "",
    jobs: c.jobs.get(id) ?? 0,
    openJobs: c.open.get(id) ?? 0,
    applications: c.apps.get(id) ?? 0,
    newApplications: c.fresh.get(id) ?? 0,
  };
}

export const adminCareersService = {
  /** One client's workspaces with their Careers switches and activity. */
  async forClient(organizationId: string) {
    const org = await Organization.exists({ _id: organizationId });
    if (!org) throw HttpError.notFound("Client not found.", undefined, "CLIENT_NOT_FOUND");
    const accounts = await AccountModel.find({ organizationId }).select("accountName email status").sort({ createdAt: 1 }).lean();
    const ids = accounts.map((a) => a._id as Types.ObjectId);
    const [settings, counts] = await Promise.all([CareersSettingsModel.find({ accountId: { $in: ids } }).lean<TSettings[]>(), countsFor(ids)]);
    return {
      linkedinConfigured: linkedinConfig.configured,
      linkedinOrgPosting: linkedinConfig.orgPosting,
      workspaces: accounts.map((a) => row(a as never, settings.find((s) => String(s.accountId) === String(a._id)), counts)),
    };
  },

  async setAccess(actor: AdminActor, organizationId: string, accountId: string, input: z.output<typeof careersAccessSchema>) {
    const account = await AccountModel.findOne({ _id: accountId, organizationId }).select("accountName email status").lean();
    if (!account) throw HttpError.notFound("This workspace doesn't belong to the client.", undefined, "WORKSPACE_NOT_FOUND");
    const before = await CareersSettingsModel.findOne({ accountId }).lean<TSettings>();
    const set: Record<string, unknown> = {};
    if (input.enabled !== undefined) {
      set.enabled = input.enabled;
      if (input.enabled && !before?.enabled) Object.assign(set, { enabledAt: new Date(), enabledBy: actor.email });
    }
    if (input.linkedinAllowed !== undefined) set.linkedinAllowed = input.linkedinAllowed;
    await CareersSettingsModel.updateOne({ accountId }, { $set: set, $setOnInsert: { accountId } }, { upsert: true });

    const name = (account as { accountName?: string }).accountName || "workspace";
    const parts = [
      input.enabled !== undefined && Boolean(before?.enabled) !== input.enabled ? `${input.enabled ? "Switched on" : "Switched off"} Careers` : "",
      input.linkedinAllowed !== undefined && (before?.linkedinAllowed !== false) !== input.linkedinAllowed ? `${input.linkedinAllowed ? "allowed" : "turned off"} LinkedIn posting` : "",
    ].filter(Boolean);
    if (parts.length) {
      await audit(actor, {
        action: "careers.access",
        targetType: "workspace",
        targetId: accountId,
        targetLabel: name,
        organizationId,
        summary: `${parts.join(", ")} for ${name}`,
        before: { enabled: Boolean(before?.enabled), linkedinAllowed: before?.linkedinAllowed !== false },
        after: { enabled: input.enabled ?? Boolean(before?.enabled), linkedinAllowed: input.linkedinAllowed ?? before?.linkedinAllowed !== false },
      });
    }
    const fresh = await CareersSettingsModel.findOne({ accountId }).lean<TSettings>();
    return row(account as never, fresh ?? undefined, await countsFor([new Types.ObjectId(accountId)]));
  },

  /** Every workspace with Careers on, newest first, for the Hiring overview. */
  async list(query: z.output<typeof careersListSchema>) {
    const filter: Record<string, unknown> = { enabled: true };
    if (query.search) {
      const rx = new RegExp(escapeRegex(query.search), "i");
      const [orgs, accs] = await Promise.all([Organization.find({ name: rx }).select("_id").lean(), AccountModel.find({ accountName: rx }).select("_id").lean()]);
      const fromOrgs = orgs.length ? await AccountModel.find({ organizationId: { $in: orgs.map((o) => o._id) } }).select("_id").lean() : [];
      filter.accountId = { $in: [...accs, ...fromOrgs].map((a) => a._id) };
    }
    const total = await CareersSettingsModel.countDocuments(filter);
    const settings = await CareersSettingsModel.find(filter)
      .sort({ enabledAt: -1, updatedAt: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean<TSettings[]>();
    const ids = settings.map((s) => s.accountId);
    const accounts = await AccountModel.find({ _id: { $in: ids } }).select("accountName email status organizationId").lean();
    const orgs = await Organization.find({ _id: { $in: accounts.map((a) => (a as { organizationId?: unknown }).organizationId).filter(Boolean) } }).select("name").lean();
    const counts = await countsFor(ids);
    const docs = settings
      .map((s) => {
        const account = accounts.find((a) => String(a._id) === String(s.accountId));
        if (!account) return null;
        const org = orgs.find((o) => String(o._id) === String((account as { organizationId?: unknown }).organizationId));
        return { ...row(account as never, s, counts), clientId: org ? String(org._id) : null, clientName: (org as { name?: string } | undefined)?.name || "" };
      })
      .filter(Boolean);
    return { docs, pagination: pagination(query.page, query.limit, total, docs.length), linkedinConfigured: linkedinConfig.configured };
  },
};
