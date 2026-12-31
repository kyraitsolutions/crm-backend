import type { IncomingHttpHeaders } from "http";
import { Types } from "mongoose";

import { parseLeadFormCreate, parseLeadFormUpdate, parseSubmission, publicFields, type TLeadFormInput } from "../dtos/lead-form.dto.js";
import { FormModel } from "../models/form.model.js";
import { LeadModel } from "../models/lead.model.js";
import { OrganizationMember } from "../models/organizationMember.model.js";
import { HttpError } from "../utils/http.error.js";
import { requestFacts, trackingMeta } from "../utils/request-meta.utils.js";
import { ActivityLogService } from "./activityLog.service.js";
import { dashboardService } from "./dashboard.service.js";
import { LeadService } from "./lead.service.js";

// Lead forms: the builder's CRUD (signed-in team), and the public form a website shows
// (read + submit, no sign-in). A submission becomes a lead with source "webform" and the
// form's id, assigned to the form's owner, through the same path as other outside leads
// (plan limits, contact sync, activity log, automations, "New lead" notification).

type Actor = { id?: string | null; organizationId?: unknown };
type Lean = Record<string, any>;

const notFound = () => HttpError.notFound("Lead form not found", undefined, "LEAD_FORM_NOT_FOUND");
const oid = (id: string) => new Types.ObjectId(id);

const view = (form: Lean, stats?: { submissions: number; lastSubmissionAt: Date | null }) => {
  const { _id, __v, ...rest } = form;
  return {
    ...rest,
    id: String(_id),
    ownerId: form.ownerId ? String(form.ownerId) : null,
    buttonText: form.buttonText || "Submit",
    fields: publicFields(form),
    ...(stats ? stats : {}),
  };
};

export class FormService {
  private activityLogService = new ActivityLogService();
  private leadService = new LeadService();

  private async account(accountId: string, actor: Actor) {
    if (!Types.ObjectId.isValid(accountId)) throw HttpError.notFound("Account not found");
    return dashboardService.assertAccount(accountId, actor.organizationId);
  }

  private async find(accountId: string, formId: string) {
    if (!Types.ObjectId.isValid(formId)) throw notFound();
    const form = await FormModel.findOne({ _id: formId, accountId: oid(accountId) }).lean<Lean>();
    if (!form) throw notFound();
    return form;
  }

  private async assertOwner(ownerId: string | null | undefined, organizationId: unknown) {
    if (!ownerId) return;
    const member = await OrganizationMember.findOne({ userId: ownerId, organizationId }).select("_id").lean();
    if (!member) throw HttpError.badRequest("That person isn't in your team.", { field: "ownerId" }, "INVALID_LEAD_FORM");
  }

  /** A free name in this workspace: "request-a-demo", then "-2", "-3"… */
  private async freeName(accountId: string, base: string, exceptId?: string) {
    const taken = new Set(
      (
        await FormModel.find({ accountId: oid(accountId), formName: { $regex: `^${base.replace(/[-]/g, "\\-")}(-\\d+)?$` }, ...(exceptId ? { _id: { $ne: oid(exceptId) } } : {}) })
          .select("formName")
          .lean<{ formName: string }[]>()
      ).map((f) => f.formName),
    );
    if (!taken.has(base)) return base;
    for (let n = 2; n < 500; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
    return `${base}-${Date.now()}`;
  }

  /** Submissions per form (leads with source.formId), newest first. */
  private async stats(accountId: string, formIds: string[]) {
    if (!formIds.length) return new Map<string, { submissions: number; lastSubmissionAt: Date | null }>();
    const rows = await LeadModel.aggregate<{ _id: string; n: number; last: Date }>([
      { $match: { accountId: oid(accountId), "source.formId": { $in: formIds }, isDeleted: { $ne: true } } },
      { $group: { _id: "$source.formId", n: { $sum: 1 }, last: { $max: "$createdAt" } } },
    ]);
    return new Map(rows.map((row) => [String(row._id), { submissions: row.n, lastSubmissionAt: row.last ?? null }]));
  }

  async list(accountId: string, actor: Actor) {
    await this.account(accountId, actor);
    const forms = await FormModel.find({ accountId: oid(accountId) }).sort({ updatedAt: -1 }).limit(500).lean<Lean[]>();
    const stats = await this.stats(accountId, forms.map((f) => String(f._id)));
    return forms.map((form) => view(form, stats.get(String(form._id)) ?? { submissions: 0, lastSubmissionAt: null }));
  }

  async get(accountId: string, actor: Actor, formId: string) {
    await this.account(accountId, actor);
    const form = await this.find(accountId, formId);
    const stats = await this.stats(accountId, [formId]);
    return view(form, stats.get(formId) ?? { submissions: 0, lastSubmissionAt: null });
  }

  async create(accountId: string, actor: Actor, raw: unknown) {
    const account = await this.account(accountId, actor);
    const input = parseLeadFormCreate(raw);
    await this.assertOwner(input.ownerId, account.organizationId);
    const explicit = typeof (raw as Lean)?.formName === "string" && (raw as Lean).formName.trim();
    const formName = explicit ? input.formName : await this.freeName(accountId, input.formName);
    if (explicit && (await FormModel.exists({ accountId: oid(accountId), formName }))) {
      throw HttpError.conflict("Another form already uses this name.", { field: "formName" }, "LEAD_FORM_NAME_TAKEN");
    }
    const created = await FormModel.create({
      ...input,
      formName,
      status: input.status ?? true,
      userId: actor.id,
      accountId: oid(accountId),
      ownerId: input.ownerId ? oid(input.ownerId) : null,
    });
    await this.activityLogService.logCreate({
      accountId,
      organizationId: String(account.organizationId || ""),
      entityType: "form",
      entityId: String(created._id),
      actor: this.activityLogService.userActor({ id: actor.id ?? undefined }),
      metadata: { name: input.formTitle },
    });
    return view(created.toObject() as Lean, { submissions: 0, lastSubmissionAt: null });
  }

  async update(accountId: string, actor: Actor, formId: string, raw: unknown) {
    const account = await this.account(accountId, actor);
    const existing = await this.find(accountId, formId);
    const patch: Partial<TLeadFormInput> & Lean = parseLeadFormUpdate(raw);
    if ("ownerId" in patch) {
      await this.assertOwner(patch.ownerId, account.organizationId);
      patch.ownerId = patch.ownerId ? (oid(patch.ownerId) as never) : null;
    }
    if (patch.formName && patch.formName !== existing.formName && (await FormModel.exists({ accountId: oid(accountId), formName: patch.formName, _id: { $ne: oid(formId) } }))) {
      throw HttpError.conflict("Another form already uses this name.", { field: "formName" }, "LEAD_FORM_NAME_TAKEN");
    }
    const updated = await FormModel.findOneAndUpdate({ _id: oid(formId), accountId: oid(accountId) }, { $set: patch }, { new: true }).lean<Lean>();
    if (!updated) throw notFound();
    await this.activityLogService.logUpdate({
      oldDoc: existing,
      newDoc: updated,
      accountId,
      organizationId: String(account.organizationId || ""),
      entityType: "form",
      entityId: formId,
      actor: this.activityLogService.userActor({ id: actor.id ?? undefined }),
      metadata: { name: updated.formTitle },
    });
    const stats = await this.stats(accountId, [formId]);
    return view(updated, stats.get(formId) ?? { submissions: 0, lastSubmissionAt: null });
  }

  async remove(accountId: string, actor: Actor, formId: string) {
    const account = await this.account(accountId, actor);
    const form = await this.find(accountId, formId);
    await FormModel.deleteOne({ _id: form._id });
    await this.activityLogService.logDelete({
      accountId,
      organizationId: String(account.organizationId || ""),
      entityType: "form",
      entityId: formId,
      actor: this.activityLogService.userActor({ id: actor.id ?? undefined }),
      metadata: { name: form.formTitle || form.formName },
      deletedData: form,
    });
    return { id: formId };
  }

  // ── Public (no sign-in) ─────────────────────────────────────────────────────

  private async live(formId: string) {
    if (!Types.ObjectId.isValid(formId)) throw notFound();
    const form = await FormModel.findById(formId).lean<Lean>();
    if (!form) throw notFound();
    if (form.status === false) throw HttpError.notFound("This form isn't taking responses right now.", undefined, "LEAD_FORM_CLOSED");
    return form;
  }

  /** What a website shows: no ids of people, no account details. */
  async publicForm(formId: string) {
    const form = await this.live(formId);
    return {
      id: String(form._id),
      formTitle: form.formTitle,
      formDescription: form.formDescription || "",
      headerImage: form.headerImage || "",
      buttonText: form.buttonText || "Submit",
      fields: publicFields(form),
    };
  }

  /**
   * A website visitor sent the form. `request` is what the request itself says (IP, browser);
   * the body's `tracking` is what the page said (the website page around the form, campaign,
   * landing page), passed in by the embed script. See utils/lead-tracking.util.ts.
   */
  async submit(formId: string, body: unknown, request: { ip?: string; userAgent?: string; headers?: IncomingHttpHeaders } = {}) {
    const form = await this.live(formId);
    const input = (body ?? {}) as Lean;
    const answers = parseSubmission(publicFields(form), input.values);
    const headers = request.headers ?? {};
    const facts = { ...requestFacts(headers, request.ip), ...(request.userAgent ? { userAgent: request.userAgent } : {}) };
    // The form page itself is ours (/f/:id); the page that matters is the website around it.
    const meta = await trackingMeta({ ...facts, referer: "", origin: "" }, headers, { tracking: input.tracking });
    await this.leadService.createLeadWs(
      {
        accountId: form.accountId,
        name: answers.name,
        email: answers.email,
        phone: answers.phone,
        company: answers.company,
        message: answers.message,
        customFields: answers.customFields,
        source: { name: "webform", formId: String(form._id), url: meta.page.url || "" },
        ...(form.ownerId ? { assignedTo: form.ownerId } : {}),
        meta,
      } as never,
      "web form",
    );
    return {
      successMessage: form.successMessage || "Thanks! We'll be in touch soon.",
      successCTA: form.successCTA || null,
      successCTADestination: form.successCTADestination || "",
      redirectUrl: form.redirectUrl || "",
    };
  }
}

export const formService = new FormService();
