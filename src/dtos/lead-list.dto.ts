import { Types } from "mongoose";
import { z } from "zod";

import { HttpError } from "../utils/http.error.js";

// POST /account/:accountId/leads (list) and /leads/export.
// Accepts the payload the current app sends ({ filters: { stage: "new" }, sort: { field } })
// and the new list screen's multi-select version ({ filters: { status: ["active", "pending"] } }).
// Every value must be plain text, so an object such as { $ne: null } can never reach the query.

export const LEAD_PAGE_SIZES = [10, 25, 50, 100] as const;
export const MAX_LEAD_PAGE_SIZE = 100;
export const UNASSIGNED = "unassigned";
export const FOLLOW_UP_FILTERS = ["overdue", "today", "week"] as const;
export type TFollowUpFilter = (typeof FOLLOW_UP_FILTERS)[number];

const DAY_MS = 86_400_000;

/**
 * Due-date windows in the viewer's time zone. `tzOffset` is the browser's
 * Date#getTimezoneOffset() (minutes; India is -330). "This week" runs from now to the end of
 * Sunday (weeks start on Monday), so it includes today but never what is already overdue.
 */
export const followUpWindows = (now: Date, tzOffset = 0) => {
  const local = new Date(now.getTime() - tzOffset * 60_000); // wall-clock time, read with UTC getters
  const dayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + tzOffset * 60_000;
  const daysToSunday = (7 - local.getUTCDay()) % 7;
  return {
    overdue: { $lt: now },
    today: { $gte: new Date(dayStart), $lt: new Date(dayStart + DAY_MS) },
    week: { $gte: new Date(dayStart), $lt: new Date(dayStart + (daysToSunday + 1) * DAY_MS) },
  } satisfies Record<TFollowUpFilter, Record<string, Date>>;
};

// Sortable columns. Anything else (an old client, a typo) falls back to newest first.
const SORT_FIELDS = new Set(["createdAt", "updatedAt", "name", "email", "phone", "score", "stage", "status", "source.name"]);

const token = z.string().trim().min(1).max(80);
const oneOrMany = z
  .union([token, z.array(token).max(50)])
  .optional()
  .nullable()
  .transform((value) => (value == null ? [] : Array.isArray(value) ? [...new Set(value)] : [value]));
// "" from the old form means "no filter".
const blankable = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((value) => (value === "" ? undefined : value), schema);

const dateText = z
  .string()
  .trim()
  .max(40)
  .optional()
  .nullable()
  .transform((value, ctx) => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      ctx.addIssue({ code: "custom", message: "Use a valid date." });
      return z.NEVER;
    }
    return date;
  });

const listSchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).catch(1),
  limit: z.coerce.number().int().min(1).max(MAX_LEAD_PAGE_SIZE).catch(10),
  search: z
    .string()
    .trim()
    .max(100, "Keep the search under 100 characters.")
    .optional()
    .nullable(),
  filters: z
    .object({
      stage: blankable(oneOrMany),
      status: blankable(oneOrMany),
      source: blankable(oneOrMany),
      tags: blankable(oneOrMany),
    })
    .partial()
    .optional()
    .nullable(),
  assignedTo: blankable(oneOrMany),
  form: blankable(token.optional().nullable()),
  dateRange: z
    .object({ startDate: dateText, endDate: dateText })
    .optional()
    .nullable(),
  sort: z
    .object({
      field: z.string().trim().max(40).optional().nullable(),
      order: z.enum(["asc", "desc"]).optional().nullable(),
    })
    .optional()
    .nullable(),
  // Selected rows (export / bulk actions).
  ids: z.array(token).max(1000).optional(),
  followUp: blankable(z.enum(FOLLOW_UP_FILTERS).optional().nullable()),
  tzOffset: z.coerce.number().int().min(-840).max(840).catch(0).optional(),
});

export type TLeadListQuery = {
  page: number;
  limit: number;
  skip: number;
  criteria: Record<string, unknown>;
  sort: Record<string, 1 | -1>;
  /** Leads with an open follow-up due in this window (resolved by the service). */
  followUp: TFollowUpFilter | null;
  tzOffset: number;
};

export const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const objectIds = (values: string[], field: string) =>
  values.map((value) => {
    if (!Types.ObjectId.isValid(value)) {
      throw HttpError.badRequest("That filter value is not valid.", { field, value }, "INVALID_LEAD_QUERY");
    }
    return new Types.ObjectId(value);
  });

const inList = (values: string[]) => (values.length === 1 ? values[0] : { $in: values });

/** Build the Mongo query for a lead list request. Throws 400 INVALID_LEAD_QUERY. */
export const buildLeadListQuery = (accountId: string, body: unknown): TLeadListQuery => {
  const parsed = listSchema.safeParse(body ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw HttpError.badRequest(issue?.message || "The lead list request is not valid.", { field: issue?.path?.join(".") }, "INVALID_LEAD_QUERY");
  }
  const input = parsed.data;
  if (!Types.ObjectId.isValid(accountId)) {
    throw HttpError.badRequest("Account id is required", undefined, "INVALID_LEAD_QUERY");
  }

  // Leads moved to the recycle bin stay out of every list.
  const criteria: Record<string, unknown> = { accountId: new Types.ObjectId(accountId), isDeleted: { $ne: true } };
  const filters = input.filters ?? {};

  const search = input.search?.trim();
  if (search) {
    const pattern = new RegExp(escapeRegex(search), "i");
    const or: Record<string, unknown>[] = [{ name: pattern }, { email: pattern }, { phone: pattern }, { company: pattern }];
    // "98765 43210" or "+91-98765" finds the stored "+919876543210".
    const digits = search.replace(/\D/g, "");
    if (digits.length >= 3 && /^[\d\s()+-]+$/.test(search) && digits !== search) {
      or.push({ phone: new RegExp(escapeRegex(digits)) });
    }
    criteria.$or = or;
  }

  if (filters.stage?.length) criteria.stage = inList(filters.stage);
  if (filters.status?.length) criteria.status = inList(filters.status.map((value) => value.toLowerCase()));
  if (filters.source?.length) criteria["source.name"] = inList(filters.source.map((value) => value.toLowerCase()));
  if (filters.tags?.length) criteria.tags = { $in: filters.tags };

  if (input.assignedTo.length) {
    const wantsUnassigned = input.assignedTo.includes(UNASSIGNED);
    const people = objectIds(
      input.assignedTo.filter((value) => value !== UNASSIGNED),
      "assignedTo",
    );
    const conditions: Record<string, unknown>[] = [];
    if (people.length) conditions.push({ assignedTo: { $in: people } });
    if (wantsUnassigned) conditions.push({ assignedTo: null });
    if (conditions.length === 1) Object.assign(criteria, conditions[0]);
    else criteria.$and = [{ $or: conditions }];
  }

  if (input.form) criteria["source.formId"] = input.form;

  const start = input.dateRange?.startDate ?? null;
  const end = input.dateRange?.endDate ? new Date(input.dateRange.endDate) : null;
  if (start || end) {
    // A bare date as the end means "to the end of that day".
    if (end && end.getUTCHours() === 0 && end.getUTCMinutes() === 0 && end.getUTCSeconds() === 0 && end.getUTCMilliseconds() === 0) {
      end.setUTCHours(23, 59, 59, 999);
    }
    if (start && end && start > end) {
      throw HttpError.badRequest("The start date is after the end date.", { field: "dateRange" }, "INVALID_LEAD_QUERY");
    }
    criteria.createdAt = { ...(start ? { $gte: start } : {}), ...(end ? { $lte: end } : {}) };
  }

  if (input.ids?.length) criteria._id = { $in: objectIds(input.ids, "ids") };

  const field = input.sort?.field && SORT_FIELDS.has(input.sort.field) ? input.sort.field : "createdAt";
  const order = input.sort?.order === "asc" ? 1 : -1;
  // _id breaks ties, so a page never repeats or skips a lead.
  const sort: Record<string, 1 | -1> = field === "createdAt" ? { createdAt: order, _id: order } : { [field]: order, _id: -1 };

  const limit = input.limit;
  const page = input.page;
  return { page, limit, skip: (page - 1) * limit, criteria, sort, followUp: input.followUp ?? null, tzOffset: input.tzOffset ?? 0 };
};

// ---------- bulk update ----------

const bulkSchema = z.object({
  ids: z.array(token).min(1, "Select at least one lead.").max(MAX_LEAD_PAGE_SIZE, `Select up to ${MAX_LEAD_PAGE_SIZE} leads at a time.`),
  set: z
    .object({
      stage: token.optional(),
      status: z.enum(["active", "inactive", "pending"]).optional(),
      // null unassigns.
      assignedTo: z.union([token, z.null()]).optional(),
    })
    .strict()
    .refine((value) => Object.keys(value).length > 0, "Choose what to change."),
});

export type TLeadBulkUpdate = { ids: string[]; set: { stage?: string; status?: string; assignedTo?: string | null } };

export const buildLeadBulkUpdate = (body: unknown): TLeadBulkUpdate => {
  const parsed = bulkSchema.safeParse(body ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw HttpError.badRequest(issue?.message || "The bulk update is not valid.", { field: issue?.path?.join(".") }, "INVALID_LEAD_BULK");
  }
  const { ids, set } = parsed.data;
  for (const id of ids) {
    if (!Types.ObjectId.isValid(id)) throw HttpError.badRequest("A selected lead id is not valid.", { field: "ids" }, "INVALID_LEAD_BULK");
  }
  if (set.assignedTo && !Types.ObjectId.isValid(set.assignedTo)) {
    throw HttpError.badRequest("Choose a team member.", { field: "set.assignedTo" }, "INVALID_LEAD_BULK");
  }
  return { ids: [...new Set(ids)], set };
};

// ---------- CSV ----------

/** One CSV cell: quoted, and formulas neutralised so Excel never runs them. */
export const csvCell = (value: unknown): string => {
  let text = value == null ? "" : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};
