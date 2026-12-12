import { FilterQuery, Types } from "mongoose";
import { WhatsappTemplateModel } from "../models/template.model.js";
import { TTemplateQuery } from "../../../../types/api-response.type.js";
import { TTemplate } from "../types/template.types.js";
import { escapeRegex } from "../../../../dtos/lead-list.dto.js";

const STATUSES = ["DRAFT", "PENDING", "APPROVED", "REJECTED", "PAUSED", "DISABLED"] as const;
/** The "Action required" tab: WhatsApp turned these down or stopped them. */
export const ACTION_REQUIRED = ["REJECTED", "PAUSED", "DISABLED"] as const;

export type TTemplateStatusCounts = { all: number; draft: number; pending: number; approved: number; actionRequired: number };

/** "REJECTED,PAUSED" → known statuses only; anything that isn't a plain string is ignored. */
export const parseStatuses = (value: unknown): string[] =>
  typeof value === "string"
    ? value
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter((s): s is (typeof STATUSES)[number] => (STATUSES as readonly string[]).includes(s))
    : [];

export class WhatsappTemplateRepository {
  async create(data: any) {
    return await WhatsappTemplateModel.create(data);
  }

  async findById(id: string) {
    return await WhatsappTemplateModel.findById(id);
  }

  async findByMetaTemplateId(metaTemplateId: string) {
    return await WhatsappTemplateModel.findOne({
      metaTemplateId,
    });
  }

  async findByName(accountId: string, name: string) {
    return await WhatsappTemplateModel.findOne({
      accountId,
      name,
    });
  }

  /**
   * One page of an account's templates plus a count per status tab (for the same search).
   * Search is matched literally (escaped), filters must be plain strings, and the page size is capped.
   */
  async findAll(
    accountId: string,
    query: TTemplateQuery,
  ): Promise<{
    docs: TTemplate[] | [];
    total: number;
    page: number;
    limit: number;
    counts: TTemplateStatusCounts;
  }> {
    const page = Math.max(1, Math.floor(Number(query.page) || 1));
    const limit = Math.min(100, Math.max(1, Math.floor(Number(query.limit) || 10)));
    const skip = (page - 1) * limit;

    const base: FilterQuery<any> = { accountId: new Types.ObjectId(accountId) };
    const search = typeof query?.search === "string" ? query.search.trim().slice(0, 100) : "";
    if (search) base.name = { $regex: escapeRegex(search), $options: "i" };

    const filter: FilterQuery<any> = { ...base };
    const category = typeof query?.filters?.category === "string" ? query.filters.category.toUpperCase() : "";
    if (category) filter.category = category;
    const statuses = parseStatuses(query?.filters?.status);
    if (statuses.length) filter.status = { $in: statuses };

    const [docs, total, grouped] = await Promise.all([
      WhatsappTemplateModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
      WhatsappTemplateModel.countDocuments(filter),
      WhatsappTemplateModel.aggregate<{ _id: string; n: number }>([
        { $match: base },
        { $group: { _id: "$status", n: { $sum: 1 } } },
      ]),
    ]);

    const by = Object.fromEntries(grouped.map((g) => [g._id, g.n])) as Record<string, number>;
    const counts: TTemplateStatusCounts = {
      all: grouped.reduce((sum, g) => sum + g.n, 0),
      draft: by.DRAFT ?? 0,
      pending: by.PENDING ?? 0,
      approved: by.APPROVED ?? 0,
      actionRequired: ACTION_REQUIRED.reduce((sum, s) => sum + (by[s] ?? 0), 0),
    };

    return {
      docs: (docs ?? []).map((doc) => doc.toJSON()) as unknown as TTemplate[],
      total,
      page,
      limit,
      counts,
    };
  }

  async update(id: string, data: any) {
    return await WhatsappTemplateModel.findByIdAndUpdate(id, data, {
      new: true,
    });
  }

  async delete(id: string) {
    return await WhatsappTemplateModel.findByIdAndDelete(id);
  }
}
