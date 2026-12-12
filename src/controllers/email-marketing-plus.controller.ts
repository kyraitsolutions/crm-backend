import { NextFunction, Request, Response } from "express";
import multer from "multer";

import { ENV } from "../constants/env.constants.js";
import { sesClient } from "../config/email.js";
import { emailAutomationService } from "../services/email-automation.service.js";
import { emailGroupsService, type ExportKind } from "../services/email-groups.service.js";
import { EmailInsightsService, OVERVIEW_RANGES, type OverviewRange } from "../services/email-insights.service.js";
import { emailSignatureService } from "../services/email-signature.service.js";
import { EMAIL_GROUP_SOURCE } from "../models/email-group.model.js";
import { handleRouteError } from "../utils/asyncHandler.js";
import { HttpError } from "../utils/http.error.js";
import httpResponse from "../utils/http.response.js";
import { asEntityId } from "../utils/request-context.utils.js";
import { routeParam } from "../utils/route-param.js";
import { SHEET_MAX_BYTES, fileToTable, googleSheetToTable, guessMapping, type SheetMapping } from "../utils/sheet-rows.js";
import { rowsFromText } from "../services/email-groups.service.js";

/** One file at a time, in memory (10 MB cap); the parser streams it. */
export const groupUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: SHEET_MAX_BYTES, files: 1 } }).single("file");

const insights = new EmailInsightsService(sesClient);

const ctxOf = (req: Request) => {
  const organizationId = asEntityId(req.user?.organizationId);
  const accountId = String(routeParam(req.params.accountId) || "");
  if (!organizationId || !accountId) throw HttpError.forbidden("Organization and account are required");
  return { organizationId, accountId, userId: String((req.user as { id?: string })?.id ?? "") };
};

const senderOf = (req: Request) => {
  const user = req.user as { name?: string; email?: string; firstName?: string; lastName?: string };
  const name = user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(" ") || "Kyra";
  return { fromName: name, fromEmail: ENV.SMTP.FROM_EMAIL, replyTo: user?.email };
};

/** Mapping sent as JSON text with a multipart upload, or as an object in JSON bodies. */
const mappingOf = (value: unknown): SheetMapping | undefined => {
  if (value == null || value === "") return undefined;
  let raw: Record<string, unknown>;
  try {
    raw = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown>;
  } catch {
    throw HttpError.badRequest("Pick the email column again.", undefined, "GROUP_IMPORT_INVALID");
  }
  if (!raw || typeof raw !== "object") return undefined;
  const n = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  return { email: Number(raw.email), name: n(raw.name), firstName: n(raw.firstName), lastName: n(raw.lastName) };
};

const sendCsv = (res: Response, file: { fileName: string; csv: string }) => {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${file.fileName.replace(/"/g, "")}"`);
  res.status(200).send(file.csv);
};

const handle =
  (name: string, fn: (req: Request, res: Response) => Promise<void>) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (error) {
      handleRouteError(`EmailMarketingPlus.${name}`, error, next, req);
    }
  };

export class EmailMarketingPlusController {
  // ── Overview, report, deliverability ──
  overview = handle("overview", async (req, res) => {
    const { organizationId, accountId } = ctxOf(req);
    const range = String(req.query.range ?? "30d") as OverviewRange;
    const doc = await insights.overview(organizationId, accountId, range in OVERVIEW_RANGES ? range : "30d");
    httpResponse(req, res, 200, "Email overview", { doc });
  });

  report = handle("report", async (req, res) => {
    const { organizationId, accountId } = ctxOf(req);
    httpResponse(req, res, 200, "Campaign report", { doc: await insights.report(organizationId, accountId, routeParam(req.params.id)) });
  });

  recipientTimeline = handle("recipientTimeline", async (req, res) => {
    const { organizationId, accountId } = ctxOf(req);
    const doc = await insights.recipientTimeline(organizationId, accountId, routeParam(req.params.id), routeParam(req.params.recipientId));
    httpResponse(req, res, 200, "Recipient timeline", { doc });
  });

  exportRecipients = handle("exportRecipients", async (req, res) => {
    const { organizationId, accountId } = ctxOf(req);
    sendCsv(res, await insights.exportRecipients(organizationId, accountId, routeParam(req.params.id)));
  });

  deliverability = handle("deliverability", async (req, res) => {
    const domain = String(req.query.domain || ENV.SMTP.FROM_EMAIL || "").split("@").pop() ?? "";
    httpResponse(req, res, 200, "Deliverability", { doc: await insights.deliverability(domain, String(ENV.SMTP.AWS_EMAIL_REGION ?? "")) });
  });

  setUpDomain = handle("setUpDomain", async (req, res) => {
    await insights.setUpDomain(String(req.body?.domain ?? ""));
    httpResponse(req, res, 200, "Domain set up", { doc: await insights.deliverability(String(req.body?.domain ?? ""), String(ENV.SMTP.AWS_EMAIL_REGION ?? "")) });
  });

  // ── Groups ──
  groups = handle("groups", async (req, res) => {
    httpResponse(req, res, 200, "Groups", { docs: await emailGroupsService.list(ctxOf(req), { search: String(req.query.search ?? "") }) });
  });

  group = handle("group", async (req, res) => {
    const group = await emailGroupsService.get(ctxOf(req), routeParam(req.params.groupId));
    httpResponse(req, res, 200, "Group", { doc: group.toJSON() });
  });

  createGroup = handle("createGroup", async (req, res) => {
    httpResponse(req, res, 201, "Group created", { doc: await emailGroupsService.create(ctxOf(req), req.body ?? {}) });
  });

  updateGroup = handle("updateGroup", async (req, res) => {
    httpResponse(req, res, 200, "Group updated", { doc: await emailGroupsService.update(ctxOf(req), routeParam(req.params.groupId), req.body ?? {}) });
  });

  deleteGroup = handle("deleteGroup", async (req, res) => {
    httpResponse(req, res, 200, "Group deleted", { doc: await emailGroupsService.remove(ctxOf(req), routeParam(req.params.groupId)) });
  });

  private async afterAdd(req: Request, groupId: string, addedEmails: { email: string; name?: string }[]) {
    // "Joined a group" automations start for the new members.
    if (addedEmails.length) await emailAutomationService.enroll(ctxOf(req).accountId, { type: "group_joined", groupId }, addedEmails);
  }

  /** Step 1 of an upload / sheet import: columns, a few rows and our guess of the email column. */
  previewImport = handle("previewImport", async (req, res) => {
    ctxOf(req);
    const table = req.file ? await fileToTable(req.file.buffer, req.file.originalname) : await googleSheetToTable(String(req.body?.url ?? ""));
    httpResponse(req, res, 200, "Preview", {
      doc: { columns: table.columns, sample: table.rows.slice(0, 5), totalRows: table.rows.length, mapping: guessMapping(table) },
    });
  });

  importFile = handle("importFile", async (req, res) => {
    if (!req.file) throw HttpError.badRequest("Choose a .csv or .xlsx file.", undefined, "GROUP_IMPORT_INVALID");
    const groupId = routeParam(req.params.groupId);
    const table = await fileToTable(req.file.buffer, req.file.originalname);
    const result = await emailGroupsService.addFromTable(ctxOf(req), groupId, table, mappingOf(req.body?.mapping), {
      type: EMAIL_GROUP_SOURCE.UPLOAD,
      label: req.file.originalname.slice(0, 120),
    });
    await this.afterAdd(req, groupId, result.addedEmails);
    httpResponse(req, res, 200, "Imported", { doc: { added: result.added, duplicates: result.duplicates, skipped: result.skipped, total: result.total } });
  });

  importSheet = handle("importSheet", async (req, res) => {
    const groupId = routeParam(req.params.groupId);
    const url = String(req.body?.url ?? "");
    const table = await googleSheetToTable(url);
    const result = await emailGroupsService.addFromTable(ctxOf(req), groupId, table, mappingOf(req.body?.mapping), {
      type: EMAIL_GROUP_SOURCE.SHEET,
      label: "Google Sheet",
      url,
    });
    await this.afterAdd(req, groupId, result.addedEmails);
    httpResponse(req, res, 200, "Imported", { doc: { added: result.added, duplicates: result.duplicates, skipped: result.skipped, total: result.total } });
  });

  importContacts = handle("importContacts", async (req, res) => {
    const groupId = routeParam(req.params.groupId);
    const result = await emailGroupsService.addFromContacts(ctxOf(req), groupId, req.body ?? {});
    await this.afterAdd(req, groupId, result.addedEmails);
    httpResponse(req, res, 200, "Added", { doc: { added: result.added, duplicates: result.duplicates, total: result.total } });
  });

  importPaste = handle("importPaste", async (req, res) => {
    const groupId = routeParam(req.params.groupId);
    const rows = rowsFromText(String(req.body?.text ?? "")).slice(0, 5000);
    if (!rows.length) throw HttpError.badRequest("Paste at least one email address.", undefined, "GROUP_IMPORT_INVALID");
    const result = await emailGroupsService.addRows(ctxOf(req), groupId, rows, { type: EMAIL_GROUP_SOURCE.PASTE, label: `${rows.length} pasted` });
    await this.afterAdd(req, groupId, result.addedEmails);
    httpResponse(req, res, 200, "Added", { doc: { added: result.added, duplicates: result.duplicates, total: result.total } });
  });

  members = handle("members", async (req, res) => {
    const result = await emailGroupsService.members(ctxOf(req), routeParam(req.params.groupId), req.query as Record<string, string>);
    httpResponse(req, res, 200, "Members", result);
  });

  removeMembers = handle("removeMembers", async (req, res) => {
    httpResponse(req, res, 200, "Removed", { doc: await emailGroupsService.removeMembers(ctxOf(req), routeParam(req.params.groupId), req.body ?? {}) });
  });

  verifyGroup = handle("verifyGroup", async (req, res) => {
    httpResponse(req, res, 200, "Checked", { doc: await emailGroupsService.verify(ctxOf(req), routeParam(req.params.groupId)) });
  });

  exportGroup = handle("exportGroup", async (req, res) => {
    const kind = (["all", "working", "invalid"].includes(String(req.query.kind)) ? String(req.query.kind) : "all") as ExportKind;
    sendCsv(res, await emailGroupsService.exportCsv(ctxOf(req), routeParam(req.params.groupId), kind));
  });

  // ── Automations ──
  automations = handle("automations", async (req, res) => {
    httpResponse(req, res, 200, "Automations", { docs: await emailAutomationService.list(ctxOf(req)) });
  });
  automation = handle("automation", async (req, res) => {
    const doc = await emailAutomationService.get(ctxOf(req), routeParam(req.params.automationId));
    httpResponse(req, res, 200, "Automation", { doc: doc.toJSON() });
  });
  createAutomation = handle("createAutomation", async (req, res) => {
    httpResponse(req, res, 201, "Automation created", { doc: await emailAutomationService.create(ctxOf(req), req.body ?? {}) });
  });
  updateAutomation = handle("updateAutomation", async (req, res) => {
    httpResponse(req, res, 200, "Automation saved", { doc: await emailAutomationService.update(ctxOf(req), routeParam(req.params.automationId), req.body ?? {}) });
  });
  deleteAutomation = handle("deleteAutomation", async (req, res) => {
    httpResponse(req, res, 200, "Automation deleted", { doc: await emailAutomationService.remove(ctxOf(req), routeParam(req.params.automationId)) });
  });
  publishAutomation = handle("publishAutomation", async (req, res) => {
    httpResponse(req, res, 200, "Automation live", { doc: await emailAutomationService.publish(ctxOf(req), routeParam(req.params.automationId), senderOf(req)) });
  });
  pauseAutomation = handle("pauseAutomation", async (req, res) => {
    httpResponse(req, res, 200, "Automation paused", { doc: await emailAutomationService.pause(ctxOf(req), routeParam(req.params.automationId)) });
  });
  automationRuns = handle("automationRuns", async (req, res) => {
    httpResponse(req, res, 200, "Runs", { docs: await emailAutomationService.runs(ctxOf(req), routeParam(req.params.automationId)) });
  });

  // ── Signatures (per user) and pictures in the email body ──
  signatures = handle("signatures", async (req, res) => {
    httpResponse(req, res, 200, "Signatures", { docs: await emailSignatureService.list(ctxOf(req)) });
  });
  createSignature = handle("createSignature", async (req, res) => {
    httpResponse(req, res, 201, "Signature saved", { doc: await emailSignatureService.create(ctxOf(req), req.body ?? {}) });
  });
  updateSignature = handle("updateSignature", async (req, res) => {
    httpResponse(req, res, 200, "Signature saved", { doc: await emailSignatureService.update(ctxOf(req), routeParam(req.params.signatureId), req.body ?? {}) });
  });
  deleteSignature = handle("deleteSignature", async (req, res) => {
    httpResponse(req, res, 200, "Signature deleted", { doc: await emailSignatureService.remove(ctxOf(req), routeParam(req.params.signatureId)) });
  });
  imageUrl = handle("imageUrl", async (req, res) => {
    httpResponse(req, res, 200, "Upload URL created", { doc: await emailSignatureService.imageUploadUrl(ctxOf(req).accountId, req.body ?? {}) });
  });
}
