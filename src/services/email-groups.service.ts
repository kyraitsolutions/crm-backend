import { Types } from "mongoose";

import { ContactModel } from "../models/contact.model.js";
import { EmailSuppressionModel } from "../models/email-suppression.model.js";
import {
  EMAIL_GROUP_SOURCE,
  EmailGroupMemberModel,
  EmailGroupModel,
  EmailHealthModel,
  type EmailGroupSource,
} from "../models/email-group.model.js";
import { csvLine, sanitizeFormulaCell } from "../modules/contacts/import/parser/csv-format.js";
import { SOFT_BOUNCE_LIMIT } from "../utils/email-bounce.js";
import {
  VERIFY_REASON,
  VERIFY_REASON_LABEL,
  displayAddress,
  VERIFY_STATUS,
  estimateValidationCost,
  normalizeAddress,
  offlineCheck,
  verifyAddresses,
  type DomainLookup,
  type VerifyReason,
  type VerifyResult,
} from "../utils/email-verify.js";
import { HttpError } from "../utils/http.error.js";
import { escapeRegex } from "../dtos/lead-list.dto.js";
import { guessMapping, type SheetMapping, type SheetTable } from "../utils/sheet-rows.js";

export const GROUP_COLORS = ["rose", "violet", "sky", "emerald", "amber", "slate"] as const;
const ERR = "GROUP_INVALID";
const BATCH = 1000;

type Ctx = { organizationId: string; accountId: string; userId?: string };
export type GroupRow = { email: string; originalEmail?: string; name?: string; fields?: Record<string, string> };
export type ExportKind = "all" | "working" | "invalid";

export function cleanGroupInput(body: Record<string, unknown>, partial = false) {
  const out: { name?: string; description?: string; color?: string } = {};
  if (!partial || body.name !== undefined) {
    const name = String(body.name ?? "").replace(/\s+/g, " ").trim();
    if (name.length < 2 || name.length > 80) throw HttpError.badRequest("Group name must be 2–80 characters.", undefined, ERR);
    out.name = name;
  }
  if (body.description !== undefined) out.description = String(body.description ?? "").trim().slice(0, 300);
  if (body.color !== undefined) {
    const color = String(body.color);
    if (!GROUP_COLORS.includes(color as (typeof GROUP_COLORS)[number])) throw HttpError.badRequest("Unknown colour.", undefined, ERR);
    out.color = color;
  }
  return out;
}

/** Table + chosen columns → member rows. Rows without anything in the email column are dropped. */
export function rowsFromTable(table: SheetTable, mapping: SheetMapping): { rows: GroupRow[]; skipped: number } {
  if (mapping.email < 0 || mapping.email >= table.columns.length) {
    throw HttpError.badRequest("Pick the column that has the email addresses.", undefined, "GROUP_EMAIL_COLUMN");
  }
  const rows: GroupRow[] = [];
  let skipped = 0;
  for (const r of table.rows) {
    const email = String(r[mapping.email] ?? "").trim();
    if (!email) {
      skipped++;
      continue;
    }
    const name =
      mapping.name != null
        ? r[mapping.name]
        : [mapping.firstName != null ? r[mapping.firstName] : "", mapping.lastName != null ? r[mapping.lastName] : ""].join(" ");
    const fields: Record<string, string> = {};
    table.columns.forEach((col, i) => {
      if (i !== mapping.email && r[i]) fields[col.slice(0, 60)] = String(r[i]).slice(0, 500);
    });
    rows.push({ email, name: String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 120), fields });
  }
  return { rows, skipped };
}

/** Pasted text ("a@b.com, Name <c@d.com>" or one per line) → rows. */
export function rowsFromText(text: string): GroupRow[] {
  return String(text ?? "")
    .split(/[\n,;]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const named = /^"?([^"<]*?)"?\s*<([^>]+)>$/.exec(part);
      return named ? { email: named[2].trim(), name: named[1].trim() } : { email: part.replace(/^mailto:/i, "") };
    });
}

/** What we know from sending (bounces, complaints, unsubscribes) beats a DNS check. */
function historyVerdict(
  email: string,
  health: Map<string, { softBounces: number; hardBounce: boolean }>,
  suppressed: Map<string, string>,
): VerifyResult | null {
  const reason = suppressed.get(email);
  if (reason === "HARD_BOUNCE" || health.get(email)?.hardBounce) return { status: VERIFY_STATUS.INVALID, reason: VERIFY_REASON.HARD_BOUNCE };
  if (reason === "SPAM_COMPLAINT") return { status: VERIFY_STATUS.INVALID, reason: VERIFY_REASON.COMPLAINT };
  if (reason === "UNSUBSCRIBED") return { status: VERIFY_STATUS.INVALID, reason: VERIFY_REASON.UNSUBSCRIBED };
  if (reason === "SOFT_BOUNCES" || (health.get(email)?.softBounces ?? 0) >= SOFT_BOUNCE_LIMIT) {
    return { status: VERIFY_STATUS.INVALID, reason: VERIFY_REASON.SOFT_BOUNCES };
  }
  if ((health.get(email)?.softBounces ?? 0) > 0) return { status: VERIFY_STATUS.RISKY, reason: VERIFY_REASON.SOFT_BOUNCES };
  return null;
}

export class EmailGroupsService {
  constructor(private lookup?: DomainLookup) {}

  private oid = (id: string) => new Types.ObjectId(id);

  async list(ctx: Ctx, query: { search?: string } = {}) {
    const filter: Record<string, unknown> = { accountId: ctx.accountId, organizationId: ctx.organizationId };
    if (query.search?.trim()) filter.name = { $regex: escapeRegex(query.search.trim()), $options: "i" };
    const docs = await EmailGroupModel.find(filter).sort({ updatedAt: -1 }).limit(500);
    return docs.map((d) => d.toJSON());
  }

  async get(ctx: Ctx, id: string) {
    if (!Types.ObjectId.isValid(id)) throw HttpError.notFound("Group not found", undefined, "GROUP_NOT_FOUND");
    const group = await EmailGroupModel.findOne({ _id: id, accountId: ctx.accountId, organizationId: ctx.organizationId });
    if (!group) throw HttpError.notFound("Group not found", undefined, "GROUP_NOT_FOUND");
    return group;
  }

  async create(ctx: Ctx, body: Record<string, unknown>) {
    const input = cleanGroupInput(body);
    try {
      const doc = await EmailGroupModel.create({
        ...input,
        organizationId: ctx.organizationId,
        accountId: ctx.accountId,
        createdBy: ctx.userId && Types.ObjectId.isValid(ctx.userId) ? ctx.userId : undefined,
      });
      return doc.toJSON();
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw HttpError.conflict("You already have a group with that name.", undefined, "GROUP_NAME_TAKEN");
      throw error;
    }
  }

  async update(ctx: Ctx, id: string, body: Record<string, unknown>) {
    const group = await this.get(ctx, id);
    Object.assign(group, cleanGroupInput(body, true));
    try {
      await group.save();
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw HttpError.conflict("You already have a group with that name.", undefined, "GROUP_NAME_TAKEN");
      throw error;
    }
    return group.toJSON();
  }

  async remove(ctx: Ctx, id: string) {
    const group = await this.get(ctx, id);
    await EmailGroupMemberModel.deleteMany({ groupId: group._id });
    await group.deleteOne();
    return { id };
  }

  /** Adds rows (new addresses only; an address already in the group is kept as it is). */
  async addRows(
    ctx: Ctx,
    id: string,
    rows: GroupRow[],
    source: { type: EmailGroupSource; label: string; url?: string; columns?: string[] },
    extra?: (row: GroupRow) => Record<string, unknown>,
  ) {
    const group = await this.get(ctx, id);
    const seen = new Set<string>();
    const unique: GroupRow[] = [];
    let duplicates = 0;
    for (const row of rows) {
      const email = normalizeAddress(row.email);
      if (!email) continue;
      if (seen.has(email)) {
        duplicates++;
        continue;
      }
      seen.add(email);
      const typed = String(row.email ?? "").trim();
      unique.push({ ...row, email, ...(typed.toLowerCase() !== email ? { originalEmail: typed.slice(0, 320) } : {}) });
    }

    let added = 0;
    const addedEmails: { email: string; name?: string }[] = [];
    for (let i = 0; i < unique.length; i += BATCH) {
      const chunk = unique.slice(i, i + BATCH);
      const result = await EmailGroupMemberModel.bulkWrite(
        chunk.map((row) => {
          // Syntax / throwaway / typo problems are marked at once; the domain check runs on Verify.
          const offline = offlineCheck(row.email);
          return {
            updateOne: {
              filter: { groupId: group._id, email: row.email },
              update: {
                $setOnInsert: {
                  organizationId: this.oid(ctx.organizationId),
                  accountId: this.oid(ctx.accountId),
                  groupId: group._id,
                  email: row.email,
                  ...(row.originalEmail ? { originalEmail: row.originalEmail } : {}),
                  name: row.name ?? "",
                  fields: row.fields ?? {},
                  source: source.type,
                  verification: offline ? { ...offline, checkedAt: new Date() } : { status: "unchecked" },
                  ...(extra?.(row) ?? {}),
                },
              },
              upsert: true,
            },
          };
        }),
        { ordered: false },
      );
      added += result.upsertedCount;
      const upserted = new Set(Object.values(result.upsertedIds ?? {}).map(String));
      if (upserted.size) {
        const docs = await EmailGroupMemberModel.find({ _id: { $in: [...upserted] } }).select("email name").lean();
        addedEmails.push(...docs.map((d) => ({ email: d.email, name: d.name })));
      }
    }
    duplicates += unique.length - added;

    if (source.columns?.length) group.columns = [...new Set([...group.columns, ...source.columns])].slice(0, 64);
    group.sources.push({ type: source.type, label: source.label.slice(0, 120), added, at: new Date(), url: source.url });
    if (group.sources.length > 50) group.sources = group.sources.slice(-50);
    await group.save();
    await this.recount(String(group._id));
    return { added, duplicates, total: rows.length, addedEmails };
  }

  async addFromTable(ctx: Ctx, id: string, table: SheetTable, mapping: SheetMapping | undefined, source: { type: EmailGroupSource; label: string; url?: string }) {
    const map = mapping ?? guessMapping(table);
    const { rows, skipped } = rowsFromTable(table, map);
    const columns = table.columns.filter((_, i) => i !== map.email);
    const result = await this.addRows(ctx, id, rows, { ...source, columns });
    return { ...result, skipped };
  }

  /** Copies contacts into the group: chosen ids, or everyone matching the contact filters. */
  async addFromContacts(ctx: Ctx, id: string, body: { contactIds?: string[]; filters?: Record<string, unknown> }) {
    const filter: Record<string, unknown> = { accountId: ctx.accountId, email: { $exists: true, $nin: [null, ""] } };
    const ids = (body.contactIds ?? []).filter((x) => Types.ObjectId.isValid(String(x)));
    if (ids.length) filter._id = { $in: ids };
    else {
      const f = body.filters ?? {};
      if (f.source) filter.source = String(f.source);
      if (f.status) filter.status = String(f.status);
      if (Array.isArray(f.tags) && f.tags.length) filter.tags = { $in: f.tags.map(String) };
      if (typeof f.search === "string" && f.search.trim()) {
        const rx = { $regex: escapeRegex(f.search.trim()), $options: "i" };
        filter.$or = [{ name: rx }, { email: rx }, { phone: rx }];
      }
    }
    const contacts = await ContactModel.find(filter).select("name email phone source").limit(100_000).lean();
    const byEmail = new Map(contacts.map((c) => [normalizeAddress(c.email), c]));
    const rows: GroupRow[] = contacts.map((c) => ({
      email: c.email,
      name: c.name ?? "",
      fields: { ...(c.phone ? { Phone: c.phone } : {}), ...(c.source ? { Source: String(c.source) } : {}) },
    }));
    return this.addRows(
      ctx,
      id,
      rows,
      { type: EMAIL_GROUP_SOURCE.CONTACTS, label: ids.length ? `${ids.length} selected contacts` : "Contacts matching filters", columns: ["Phone", "Source"] },
      (row) => ({ contactId: byEmail.get(row.email)?._id }),
    );
  }

  async members(ctx: Ctx, id: string, query: { page?: number; limit?: number; search?: string; status?: string }) {
    const group = await this.get(ctx, id);
    const page = Math.max(Number(query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(query.limit) || 25, 1), 100);
    const filter: Record<string, unknown> = { groupId: group._id };
    if (query.status && query.status !== "all") filter["verification.status"] = query.status;
    if (query.search?.trim()) {
      const rx = { $regex: escapeRegex(query.search.trim()), $options: "i" };
      filter.$or = [{ email: rx }, { name: rx }];
    }
    const [docs, total] = await Promise.all([
      EmailGroupMemberModel.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
      EmailGroupMemberModel.countDocuments(filter),
    ]);
    return {
      docs: docs.map((d) => {
        const json = d.toJSON() as Record<string, unknown> & { verification?: { reason?: VerifyReason } };
        return {
          ...json,
          displayEmail: displayAddress(String(json.email ?? "")),
          reasonLabel: json.verification?.reason ? VERIFY_REASON_LABEL[json.verification.reason] : undefined,
        };
      }),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  /** Remove chosen members, or every member with a status (e.g. "invalid"). */
  async removeMembers(ctx: Ctx, id: string, body: { ids?: string[]; status?: string }) {
    const group = await this.get(ctx, id);
    const filter: Record<string, unknown> = { groupId: group._id };
    if (body.ids?.length) filter._id = { $in: body.ids.filter((x) => Types.ObjectId.isValid(String(x))) };
    else if (body.status) filter["verification.status"] = body.status;
    else throw HttpError.badRequest("Choose who to remove.", undefined, ERR);
    const { deletedCount } = await EmailGroupMemberModel.deleteMany(filter);
    await this.recount(String(group._id));
    return { removed: deletedCount };
  }

  /** Free checks for every member (history → syntax → throwaway → typo → domain → role). */
  async verify(ctx: Ctx, id: string) {
    const group = await this.get(ctx, id);
    const members = await EmailGroupMemberModel.find({ groupId: group._id }).select("email").lean();
    const emails = members.map((m) => m.email);
    const [health, suppression] = await Promise.all([
      EmailHealthModel.find({ organizationId: ctx.organizationId, email: { $in: emails } }).select("email softBounces hardBounce").lean(),
      EmailSuppressionModel.find({ organizationId: ctx.organizationId, email: { $in: emails } }).select("email reason").lean(),
    ]);
    const healthMap = new Map(health.map((h) => [h.email, h]));
    const suppressed = new Map(suppression.map((s) => [s.email, s.reason]));
    const dns = await verifyAddresses(
      emails.filter((e) => !historyVerdict(e, healthMap, suppressed)),
      { lookup: this.lookup },
    );
    const now = new Date();
    for (let i = 0; i < members.length; i += BATCH) {
      await EmailGroupMemberModel.bulkWrite(
        members.slice(i, i + BATCH).map((m) => {
          const verdict = historyVerdict(m.email, healthMap, suppressed) ?? dns.get(m.email) ?? { status: VERIFY_STATUS.UNKNOWN, reason: VERIFY_REASON.DNS_ERROR };
          return {
            updateOne: {
              filter: { _id: m._id },
              update: { $set: { verification: { status: verdict.status, reason: verdict.reason, suggestion: verdict.suggestion, checkedAt: now } } },
            },
          };
        }),
        { ordered: false },
      );
    }
    group.lastVerifiedAt = now;
    await group.save();
    const counts = await this.recount(String(group._id));
    return { checked: members.length, counts, deepCheck: this.deepCheckQuote(counts) };
  }

  /** Paid mailbox check is only worth it for addresses that passed the free checks. */
  deepCheckQuote(counts: { valid: number; risky: number; unknown: number }) {
    const addresses = counts.valid + counts.risky + counts.unknown;
    return { addresses, usd: estimateValidationCost(addresses), perAddressUsd: 0.01, available: false };
  }

  async recount(groupId: string) {
    const rows = await EmailGroupMemberModel.aggregate<{ _id: string; n: number }>([
      { $match: { groupId: this.oid(groupId) } },
      { $group: { _id: "$verification.status", n: { $sum: 1 } } },
    ]);
    const counts = { valid: 0, risky: 0, invalid: 0, unknown: 0, unchecked: 0 };
    for (const r of rows) if (r._id in counts) counts[r._id as keyof typeof counts] = r.n;
    const memberCount = Object.values(counts).reduce((a, b) => a + b, 0);
    await EmailGroupModel.updateOne({ _id: groupId }, { $set: { counts, memberCount } });
    return counts;
  }

  /** CSV with the same columns that were imported, plus status and reason. */
  async exportCsv(ctx: Ctx, id: string, kind: ExportKind) {
    const group = await this.get(ctx, id);
    const filter: Record<string, unknown> = { groupId: group._id };
    if (kind === "working") filter["verification.status"] = { $in: [VERIFY_STATUS.VALID, VERIFY_STATUS.RISKY, VERIFY_STATUS.UNKNOWN, "unchecked"] };
    if (kind === "invalid") filter["verification.status"] = VERIFY_STATUS.INVALID;
    const columns = group.columns;
    // "Email" is the address as imported; "Sending address" is what mail servers get (Punycode domain).
    const header = ["Email", "Name", ...columns.filter((c) => !/^name$/i.test(c)), "Status", "Reason", "Did you mean", "Checked at", "Sending address"];
    const lines: string[] = [csvLine(header)];
    const cursor = EmailGroupMemberModel.find(filter).sort({ createdAt: 1 }).lean().cursor();
    for await (const m of cursor) {
      const fields = (m.fields ?? {}) as Record<string, string>;
      const reason = m.verification?.reason as VerifyReason | undefined;
      lines.push(
        csvLine(
          [
            m.originalEmail || displayAddress(m.email),
            m.name ?? "",
            ...columns.filter((c) => !/^name$/i.test(c)).map((c) => fields[c] ?? ""),
            m.verification?.status ?? "unchecked",
            reason ? VERIFY_REASON_LABEL[reason] : "",
            m.verification?.suggestion ?? "",
            m.verification?.checkedAt ? new Date(m.verification.checkedAt).toISOString() : "",
            m.email,
          ].map((v) => sanitizeFormulaCell(String(v))),
        ),
      );
    }
    const safe = group.name.replace(/[^\w -]+/g, "").trim().replace(/\s+/g, "-") || "group";
    return { fileName: `${safe}-${kind}.csv`, csv: `﻿${lines.join("")}` };
  }

  /** Group members for a campaign (skips addresses already known to be dead). */
  async audienceRows(ctx: Pick<Ctx, "accountId">, groupIds: string[]) {
    const ids = groupIds.filter((x) => Types.ObjectId.isValid(String(x))).map((x) => this.oid(String(x)));
    if (!ids.length) return [];
    const docs = await EmailGroupMemberModel.find({ accountId: ctx.accountId, groupId: { $in: ids } })
      .select("email name contactId verification.status")
      .limit(200_000)
      .lean();
    return docs.map((d) => ({ email: d.email, name: d.name, contactId: d.contactId, verification: d.verification?.status }));
  }
}

export const emailGroupsService = new EmailGroupsService();
