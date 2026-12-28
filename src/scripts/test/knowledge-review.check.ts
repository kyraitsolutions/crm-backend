import assert from "node:assert/strict";
import { Types } from "mongoose";

import { RetrieveAiKnowledgeDto, SetAiKnowledgeDocumentDto } from "../../modules/ai-agent/dtos/ai-knowledge.dto.js";
import { aiKnowledgeRepository } from "../../modules/ai-agent/repositories/ai-knowledge.repository.js";
import { aiKnowledgeService } from "../../modules/ai-agent/services/ai-knowledge.service.js";
import { aiKnowledgeVectorService } from "../../modules/ai-agent/services/ai-knowledge-vector.service.js";
import { documentPageKey, knowledgePageKey } from "../../modules/ai-agent/utils/knowledge-page.util.js";

// AI agent › Knowledge › review: page keys, the include toggle, DTO limits.
// Run: npm run test:knowledge-review (no database or Pinecone needed: both are stubbed).

// Page keys: websites by URL, PDF pages / text by content hash
assert.equal(knowledgePageKey({ sourceUrl: "https://a.com/pricing", contentHash: "x" }), "https://a.com/pricing");
assert.equal(knowledgePageKey({ sourceUrl: "/tmp/source.pdf", contentHash: "abc" }), "hash:abc");
assert.equal(knowledgePageKey({}), "");
assert.equal(documentPageKey({ pageKey: "k1", sourceUrl: "https://a.com" }), "k1", "stored key wins");
assert.equal(documentPageKey({ sourceUrl: "https://a.com/x" }), "https://a.com/x", "older rows fall back");

// DTOs
assert.equal(new SetAiKnowledgeDocumentDto({ included: false }).included, false);
assert.throws(() => new SetAiKnowledgeDocumentDto({ included: "false" }), /true or false/);
assert.equal(new RetrieveAiKnowledgeDto({ query: "hi", topK: 500 }).topK, 10, "topK capped");
assert.equal(new RetrieveAiKnowledgeDto({ query: "hi", topK: 0 }).topK, 1);
assert.equal(new RetrieveAiKnowledgeDto({ query: "hi", topK: "x" }).topK, undefined);

// Toggle: off removes the page's vectors and remembers the key; on re-indexes from saved sections.
const org = new Types.ObjectId().toString();
const acc = new Types.ObjectId().toString();
const src = new Types.ObjectId().toString();
const docId = new Types.ObjectId().toString();
const source: any = {
  _id: src,
  organizationId: org,
  accountId: acc,
  agentId: new Types.ObjectId().toString(),
  type: "url",
  status: "ready",
  excludedPageKeys: [],
  chunkCount: 5,
  toJSON() {
    return { ...this, id: src };
  },
};
const document: any = {
  _id: docId,
  sourceUrl: "https://a.com/careers",
  contentHash: "h",
  pageKey: "",
  included: true,
  chunkCount: 2,
};
const chunks = [
  { chunkIndex: 0, content: "Jobs one", vectorId: `${docId}-0`, metadata: { sourceId: src } },
  { chunkIndex: 1, content: "Jobs two", vectorId: `${docId}-1`, metadata: { sourceId: src } },
];
const calls: string[] = [];
let includedTotal = 3;
const repo = aiKnowledgeRepository as any;
repo.findSourceById = async () => source;
repo.findDocument = async () => document;
repo.listDocumentChunks = async () => chunks;
repo.saveDocument = async () => calls.push("saveDocument");
repo.saveSource = async () => calls.push("saveSource");
repo.countIncludedChunks = async () => includedTotal;
const vectors = aiKnowledgeVectorService as any;
vectors.deleteIds = async (_ns: string, ids: string[]) => calls.push(`delete:${ids.join(",")}`);
vectors.upsert = async (_ns: string, docs: any[], ids: string[]) =>
  calls.push(`upsert:${ids.join(",")}:${docs.map((d) => d.pageContent).join("|")}`);

let result = await aiKnowledgeService.setDocumentIncluded(org, acc, src, docId, false);
assert.equal(result.document.included, false);
assert.ok(calls.includes(`delete:${docId}-0,${docId}-1`), "vectors of the page removed");
assert.deepEqual(source.excludedPageKeys, ["https://a.com/careers"], "key remembered for Refresh");
assert.equal(document.pageKey, "https://a.com/careers", "older row gets its key");
assert.equal(source.chunkCount, 3, "count shows only sections in use");

calls.length = 0;
await aiKnowledgeService.setDocumentIncluded(org, acc, src, docId, false);
assert.equal(calls.length, 0, "same state: nothing touched");

includedTotal = 5;
result = await aiKnowledgeService.setDocumentIncluded(org, acc, src, docId, true);
assert.equal(result.document.included, true);
assert.ok(calls.includes(`upsert:${docId}-0,${docId}-1:Jobs one|Jobs two`), "re-indexed from saved sections");
assert.deepEqual(source.excludedPageKeys, []);
assert.equal(source.chunkCount, 5);

source.status = "processing";
await assert.rejects(aiKnowledgeService.setDocumentIncluded(org, acc, src, docId, false), /still being read/);
source.status = "ready";
source.type = "legacy_whatsapp";
await assert.rejects(aiKnowledgeService.setDocumentIncluded(org, acc, src, docId, false), /WhatsApp/);

console.log("knowledge review check passed");
process.exit(0);
