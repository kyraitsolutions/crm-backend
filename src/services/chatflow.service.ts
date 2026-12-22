import { HttpError } from "../utils/http.error.js";
import { ResponseChatFlowDto } from "../dtos/chatflow.dto.js";
import {
  chatflowPaging,
  chatflowSearch,
  chatflowStatusFilter,
  isObjectId,
  parseChatflowCreate,
  parseChatflowUpdate,
} from "../dtos/chatflow.schema.js";
import { AccountRepository } from "../repositories/account.repository.js";
import { ChatFlowRepository } from "../repositories/chatflow.repository.js";
import { buildPagination } from "../utils/paginationBuilder.js";
import { ActivityLogService } from "./activityLog.service.js";
import { correctEmptyBranches } from "../modules/whatsapp/chatflow/utils/chatflow-generate.util.js";

type TActor = { id?: string; _id?: unknown; name?: string; firstName?: string; lastName?: string; organizationId?: unknown } | undefined;

const notFound = () => HttpError.notFound("Chat flow not found", [], "CHATFLOW_NOT_FOUND");

export class ChatFlowService {
  private activityLogService = new ActivityLogService();

  constructor(
    private chatflowRepo: ChatFlowRepository,
    private accountRepository: AccountRepository,
  ) {}

  private normalizeGraph<T extends { nodes?: unknown; edges?: unknown }>(payload: T): T {
    if (!Array.isArray(payload.nodes) || !Array.isArray(payload.edges)) return payload;
    correctEmptyBranches(payload.nodes as Array<Record<string, any>>, payload.edges as Array<Record<string, any>>);
    return payload;
  }

  private async account(accountId: string) {
    const account = isObjectId(accountId) ? await this.accountRepository.findOne(accountId) : null;
    if (!account) throw HttpError.notFound("Account not found for this account id");
    return account as { organizationId?: unknown };
  }

  /** The workspace of a flow, for the old routes that only carry the flow id. */
  async accountIdOf(chatflowId: string) {
    if (!isObjectId(chatflowId)) throw notFound();
    const accountId = await this.chatflowRepo.findAccountIdOf(chatflowId);
    if (!accountId) throw notFound();
    return accountId;
  }

  async createChatFlow(accountId: string, body: unknown, user: TActor) {
    const account = await this.account(accountId);
    const data = this.normalizeGraph(parseChatflowCreate(body));
    const userId = String(user?.id ?? user?._id ?? "");
    const chatFlow = await this.chatflowRepo.createChatFlow({
      ...data,
      description: data.description ?? "",
      accountId,
      organizationId: String(account.organizationId ?? user?.organizationId ?? ""),
      createdBy: userId,
      lastEditedBy: userId,
      isPublished: data.status === "published",
      publishedAt: data.status === "published" ? new Date() : null,
    });
    if (!chatFlow) throw notFound();

    await this.activityLogService.logCreate({
      accountId,
      organizationId: String(account.organizationId || ""),
      entityType: "chatflow",
      entityId: String((chatFlow as any)?.id || (chatFlow as any)?._id),
      actor: actorOf(this.activityLogService, user),
      metadata: { name: (chatFlow as any)?.name },
    });
    return { ...new ResponseChatFlowDto(chatFlow), status: (chatFlow as any).status, version: (chatFlow as any).version };
  }

  /** `?summary=1` leaves nodes / edges out and adds `steps` and `usage` (who uses the flow). */
  async getAllChatFlowByAccountId(accountId: string, query: Record<string, unknown> = {}) {
    await this.account(accountId);
    const { page, limit } = chatflowPaging(query);
    const summary = query.summary === "1" || query.summary === "true";
    const { docs, total, counts } = await this.chatflowRepo.findPage(accountId, {
      page,
      limit,
      search: chatflowSearch(query.search),
      status: chatflowStatusFilter(query.status),
      summary,
    });
    if (summary) {
      const usage = await this.chatflowRepo.usage(accountId, docs.map((d) => String(d.id)));
      for (const doc of docs) doc.usage = usage.get(String(doc.id)) ?? { chatbots: [], whatsapp: false };
    }
    return { docs, counts, pagination: buildPagination({ page, limit, totalDocs: total, docsCount: docs.length }) };
  }

  async getChatFlowById(accountId: string, chatflowId: string) {
    await this.account(accountId);
    if (!isObjectId(chatflowId)) throw notFound();
    const chatbotFlow = await this.chatflowRepo.findChatFlowById(accountId, chatflowId);
    if (!chatbotFlow) throw notFound();
    return chatbotFlow;
  }

  async updateChatFlow(accountId: string, chatflowId: string, body: unknown, user: TActor) {
    if (!isObjectId(chatflowId)) throw notFound();
    const account = await this.account(accountId);
    const existing = await this.chatflowRepo.findChatFlowById(accountId, chatflowId);
    if (!existing) throw notFound();
    const data = parseChatflowUpdate(body);
    if (data.nodes && !data.edges) data.edges = ((existing as any).edges ?? []) as typeof data.edges;
    const updated = await this.chatflowRepo.updateChatFlow(accountId, chatflowId, this.normalizeGraph(data), String(user?.id ?? user?._id ?? ""));
    if (!updated) throw notFound();

    await this.activityLogService.logUpdate({
      oldDoc: { name: (existing as any).name, status: (existing as any).status },
      newDoc: { name: (updated as any).name, status: (updated as any).status },
      accountId,
      organizationId: String(account.organizationId || ""),
      entityType: "chatflow",
      entityId: chatflowId,
      actor: actorOf(this.activityLogService, user),
      metadata: { name: (updated as any)?.name },
    });
    return updated;
  }

  /** A copy as a draft: "<name> (copy)". */
  async duplicateChatFlow(accountId: string, chatflowId: string, user: TActor) {
    const flow = (await this.getChatFlowById(accountId, chatflowId)) as any;
    const json = typeof flow.toJSON === "function" ? flow.toJSON() : flow;
    return this.createChatFlow(
      accountId,
      { name: `${String(json.name).slice(0, 112)} (copy)`, description: json.description ?? "", status: "draft", nodes: json.nodes, edges: json.edges },
      user,
    );
  }

  /** Deletes the flow; chatbots stop using it and WhatsApp auto-reply by this flow switches off. */
  async deleteChatFlow(accountId: string, chatflowId: string, user: TActor) {
    if (!isObjectId(chatflowId)) throw notFound();
    const account = await this.account(accountId);
    const usage = (await this.chatflowRepo.usage(accountId, [chatflowId])).get(chatflowId);
    const deleted = await this.chatflowRepo.deleteChatFlow(accountId, chatflowId);
    if (!deleted) throw notFound();
    await this.chatflowRepo.detach(accountId, chatflowId);

    await this.activityLogService.logDelete({
      accountId,
      organizationId: String(account.organizationId || ""),
      entityType: "chatflow",
      entityId: chatflowId,
      actor: actorOf(this.activityLogService, user),
      metadata: { name: (deleted as any)?.name },
      deletedData: deleted,
    });
    return { id: chatflowId, name: (deleted as any)?.name, detached: usage ?? { chatbots: [], whatsapp: false } };
  }
}

function actorOf(log: ActivityLogService, user: TActor) {
  const id = String(user?.id ?? user?._id ?? "");
  if (!id) return { type: "user" as const, name: "" };
  return log.userActor({ id, name: user?.name ?? [user?.firstName, user?.lastName].filter(Boolean).join(" ") });
}
