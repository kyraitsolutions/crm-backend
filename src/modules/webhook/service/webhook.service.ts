import { createHash, randomBytes } from "crypto";
import { WebhookRepository } from "../repository/webhook.repository.js";
import { SubscriptionService } from "../../../services/subscription.service.js";
import { USAGE_METRIC } from "../../../constants/subscription.constant.js";
import { buildPagination } from "../../../utils/paginationBuilder.js";
import { HttpError } from "../../../utils/http.error.js";

export class WebhookService {
  constructor(private webhookRepo = new WebhookRepository()) {}

  async createToken({
    accountId,
    organizationId,
    createdBy,
    name,
    description,
  }: {
    accountId: string;
    organizationId: string;
    createdBy: string;
    name?: string;
    description?: string;
  }) {
    const tokenName = name?.trim() || "";
    if (!tokenName) {
      throw HttpError.badRequest("Token name is required");
    }

    await new SubscriptionService().checkLimit(
      organizationId,
      USAGE_METRIC.WEBHOOKS,
    );

    const token = `webhook_${randomBytes(32).toString("hex")}`;
    const tokenHash = createHash("sha256").update(token).digest("hex");

    const savedToken = await this.webhookRepo.create({
      accountId,
      organizationId,
      name: tokenName,
      description: description?.trim() || "",
      tokenHash,
      tokenPrefix: token.substring(0, 18),
      createdBy,
    });

    return {
      response: { savedToken, token },
      msg: "New token generated successfully",
    };
  }

  async listTokens({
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
    const { docs, totalDocs } = await this.webhookRepo.list({
      accountId,
      organizationId,
      page,
      limit,
    });

    return {
      docs,
      pagination: buildPagination({
        page,
        limit,
        docsCount: docs.length,
        totalDocs,
      }),
    };
  }

  async deleteToken({
    tokenId,
    accountId,
    organizationId,
  }: {
    tokenId: string;
    accountId: string;
    organizationId: string;
  }) {
    const deleted = await this.webhookRepo.deleteById({
      tokenId,
      accountId,
      organizationId,
    });
    if (!deleted) {
      throw HttpError.notFound("Webhook token not found");
    }
    return { id: tokenId };
  }
}
