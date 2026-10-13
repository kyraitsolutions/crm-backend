import { Types } from "mongoose";
import { WebhookTokenModel } from "../models/webhookToken.model.js";

export class WebhookRepository {
  async create(payload: {
    accountId: string;
    organizationId: string;
    name: string;
    description?: string;
    tokenHash: string;
    tokenPrefix: string;
    createdBy: string;
  }) {
    const doc = await WebhookTokenModel.create(payload);
    return doc.toJSON();
  }

  async deleteById({
    tokenId,
    accountId,
    organizationId,
  }: {
    tokenId: string;
    accountId: string;
    organizationId: string;
  }) {
    if (!Types.ObjectId.isValid(tokenId)) return null;
    return WebhookTokenModel.findOneAndDelete({
      _id: new Types.ObjectId(tokenId),
      accountId: new Types.ObjectId(accountId),
      organizationId: new Types.ObjectId(organizationId),
    });
  }

  async list({
    accountId,
    organizationId,
    page,
    limit,
  }: {
    accountId: string;
    organizationId: string;
    page: number;
    limit: number;
  }) {
    const filter = {
      accountId: new Types.ObjectId(accountId),
      organizationId: new Types.ObjectId(organizationId),
    };
    const skip = (page - 1) * limit;

    const [docs, totalDocs] = await Promise.all([
      WebhookTokenModel.find(filter)
        .select("-tokenHash")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      WebhookTokenModel.countDocuments(filter),
    ]);

    return {
      docs: docs.map((doc) => {
        const row = { ...(doc as object) } as { _id?: unknown; id?: string };
        row.id = String(row._id);
        delete row._id;
        return row;
      }),
      totalDocs,
    };
  }
}