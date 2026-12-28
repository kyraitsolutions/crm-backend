import { Types } from "mongoose";
import { AiKnowledgeChunkModel } from "../models/ai-knowledge-chunk.model.js";
import {
  AiKnowledgeDocumentModel,
  type AiKnowledgeDocument,
} from "../models/ai-knowledge-document.model.js";
import {
  AiKnowledgeSourceModel,
  type AiKnowledgeSource,
} from "../models/ai-knowledge-source.model.js";
import { AI_KNOWLEDGE_SOURCE_TYPE } from "../constants/knowledge.constant.js";

const asObjectId = (value: string | Types.ObjectId) =>
  value instanceof Types.ObjectId ? value : new Types.ObjectId(value);

const scope = (accountId: string, organizationId?: string) => {
  const filter: Record<string, unknown> = {
    accountId: asObjectId(accountId),
  };
  if (organizationId) filter.organizationId = asObjectId(organizationId);
  return filter;
};

export class AiKnowledgeRepository {
  attachAgent(accountId: string, organizationId: string, agentId: string) {
    return AiKnowledgeSourceModel.updateMany(
      {
        ...scope(accountId, organizationId),
        $or: [{ agentId: { $exists: false } }, { agentId: null }],
      },
      { $set: { agentId: asObjectId(agentId) } },
    );
  }

  listSources(accountId: string, organizationId?: string) {
    return AiKnowledgeSourceModel.find({
      ...scope(accountId, organizationId),
      status: { $ne: "archived" },
    }).sort({ updatedAt: -1 });
  }

  findSourceById(accountId: string, sourceId: string, organizationId?: string) {
    return AiKnowledgeSourceModel.findOne({
      ...scope(accountId, organizationId),
      _id: asObjectId(sourceId),
    });
  }

  findUrlSource(accountId: string, uri: string, organizationId?: string) {
    return AiKnowledgeSourceModel.findOne({
      ...scope(accountId, organizationId),
      type: AI_KNOWLEDGE_SOURCE_TYPE.URL,
      uri,
    });
  }

  findSourceByLegacyArticleId(accountId: string, articleId: string) {
    return AiKnowledgeSourceModel.findOne({
      accountId: asObjectId(accountId),
      legacyArticleId: asObjectId(articleId),
    });
  }

  createSource(payload: Partial<AiKnowledgeSource>) {
    return AiKnowledgeSourceModel.create(payload);
  }

  saveSource(source: AiKnowledgeSource) {
    return source.save();
  }

  async deleteSource(accountId: string, sourceId: string, organizationId?: string) {
    const deleted = await AiKnowledgeSourceModel.findOneAndDelete({
      ...scope(accountId, organizationId),
      _id: asObjectId(sourceId),
    });
    if (deleted) {
      await this.deleteChunksBySource(sourceId, accountId, organizationId);
    }
    return deleted;
  }

  deleteChunksBySource(sourceId: string, accountId?: string, organizationId?: string) {
    const filter: Record<string, unknown> = { sourceId: asObjectId(sourceId) };
    if (accountId) Object.assign(filter, scope(accountId, organizationId));
    return AiKnowledgeChunkModel.deleteMany(filter);
  }

  listDocuments(sourceId: string) {
    return AiKnowledgeDocumentModel.find({ sourceId: asObjectId(sourceId) });
  }

  /** The pages of one source for review: no page text, only its size. */
  listDocumentSummaries(accountId: string, sourceId: string) {
    return AiKnowledgeDocumentModel.aggregate<{
      _id: Types.ObjectId;
      title: string;
      sourceUrl: string;
      status: string;
      chunkCount: number;
      included?: boolean;
      pageKey?: string;
      contentHash?: string;
      metadata?: Record<string, unknown>;
      characters: number;
      processedAt: Date | null;
      createdAt: Date;
    }>([
      {
        $match: {
          accountId: asObjectId(accountId),
          sourceId: asObjectId(sourceId),
        },
      },
      { $sort: { createdAt: 1, _id: 1 } },
      {
        $project: {
          title: 1,
          sourceUrl: 1,
          status: 1,
          chunkCount: 1,
          included: 1,
          pageKey: 1,
          contentHash: 1,
          metadata: 1,
          processedAt: 1,
          createdAt: 1,
          characters: { $strLenCP: { $ifNull: ["$content", ""] } },
        },
      },
    ]);
  }

  findDocument(accountId: string, sourceId: string, documentId: string) {
    return AiKnowledgeDocumentModel.findOne({
      _id: asObjectId(documentId),
      accountId: asObjectId(accountId),
      sourceId: asObjectId(sourceId),
    });
  }

  listDocumentChunks(accountId: string, documentId: string) {
    return AiKnowledgeChunkModel.find(
      { accountId: asObjectId(accountId), documentId: asObjectId(documentId) },
      { content: 1, chunkIndex: 1, vectorId: 1, metadata: 1 },
    )
      .sort({ chunkIndex: 1 })
      .lean();
  }

  /** Sections the agent can search: chunks of included pages only. */
  async countIncludedChunks(accountId: string, sourceId: string) {
    const [row] = await AiKnowledgeDocumentModel.aggregate<{ total: number }>([
      {
        $match: {
          accountId: asObjectId(accountId),
          sourceId: asObjectId(sourceId),
          included: { $ne: false },
        },
      },
      { $group: { _id: null, total: { $sum: "$chunkCount" } } },
    ]);
    return row?.total || 0;
  }

  createDocument(payload: Partial<AiKnowledgeDocument>) {
    return AiKnowledgeDocumentModel.create(payload);
  }

  saveDocument(document: AiKnowledgeDocument) {
    return document.save();
  }

  deleteDocumentsBySource(sourceId: string, accountId?: string) {
    const filter: Record<string, unknown> = { sourceId: asObjectId(sourceId) };
    if (accountId) filter.accountId = asObjectId(accountId);
    return AiKnowledgeDocumentModel.deleteMany(filter);
  }

  async replaceSourceChunks(
    chunks: Array<{
      organizationId: string;
      accountId: string;
      agentId: string;
      sourceId: string;
      documentId: string;
      content: string;
      chunkIndex: number;
      vectorId: string;
      metadata: Record<string, unknown>;
    }>,
  ) {
    if (!chunks.length) return [];
    return AiKnowledgeChunkModel.insertMany(chunks);
  }
}

export const aiKnowledgeRepository = new AiKnowledgeRepository();
