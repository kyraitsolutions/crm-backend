import { NextFunction, Request, Response } from "express";
import { WebhookRepository } from "../repository/webhook.repository.js";
import { hashToken } from "../service/webhook.service.js";

// Checks the "Authorization: Bearer webhook_…" token on incoming-webhook requests.
// The token must belong to the workspace in the address (any valid token could add leads
// to any workspace before) and must not be paused.

const repo = new WebhookRepository();

const deny = (res: Response, status: number, message: string, code: string) =>
  res.status(status).json({ success: false, responseStatusCode: status, responseMessage: message, code });

export class WebhookMiddleware {
  static async authenticate(req: Request, res: Response, next: NextFunction): Promise<unknown> {
    try {
      const auth = req.headers.authorization;
      if (!auth?.startsWith("Bearer ")) return deny(res, 401, "Webhook token missing", "WEBHOOK_TOKEN_MISSING");

      const token = auth.slice("Bearer ".length).trim();
      const webhook = token ? await repo.findByHash(hashToken(token)) : null;
      if (!webhook || String(webhook.accountId) !== String(req.params.accountId)) {
        return deny(res, 401, "Invalid webhook token", "WEBHOOK_TOKEN_INVALID");
      }
      if (!webhook.isActive) {
        return deny(res, 403, "This webhook token is paused. Resume it in Settings › Webhooks.", "WEBHOOK_TOKEN_PAUSED");
      }

      req.webhook = {
        accountId: webhook.accountId,
        organizationId: webhook.organizationId,
        webhookId: webhook._id,
        createdBy: webhook.createdBy,
      };
      await repo.touch(webhook._id);
      return next();
    } catch (error) {
      return next(error);
    }
  }
}
