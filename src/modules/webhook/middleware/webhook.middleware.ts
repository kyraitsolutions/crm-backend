import { NextFunction, Request, Response } from "express";
import { WebhookRepository } from "../repository/webhook.repository.js";
import { hashToken } from "../service/webhook.service.js";

// Checks the "Authorization: Bearer webhook_…" token on incoming-webhook requests.
// The token must belong to the workspace in the address (any valid token could add leads
// to any workspace before) and must not be paused.
//
// Each refusal says which mistake it is, so whoever wires up a website can fix it alone:
//   WEBHOOK_TOKEN_MISSING          no token sent
//   WEBHOOK_TOKEN_MALFORMED        something was sent, but it isn't a Kyra token (cut short, a placeholder…)
//   WEBHOOK_TOKEN_INVALID          a well-formed token we don't know: deleted, or from another Kyra account
//   WEBHOOK_TOKEN_WRONG_WORKSPACE  a real token, sent to another workspace's address
//   WEBHOOK_TOKEN_PAUSED (403)     paused in Settings › Webhooks
// Common slips are forgiven: quotes around the token, "Bearer Bearer …", a missing "Bearer ",
// or the token in an X-Api-Key header.

const repo = new WebhookRepository();

const TOKEN = /^webhook_[a-f0-9]{64}$/;

const deny = (res: Response, status: number, message: string, code: string) =>
  res.status(status).json({ success: false, responseStatusCode: status, responseMessage: message, code });

const header = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) || "";

/** The token from the request, with the usual copy-paste slips undone. "" when none was sent. */
export const tokenFromRequest = (headers: Request["headers"]) => {
  let raw = header(headers.authorization) || header(headers["x-api-key"]) || header(headers["x-webhook-token"]);
  const unquote = (value: string) => value.trim().replace(/^["'`<]+|["'`>]+$/g, "").trim();
  for (let i = 0; i < 3; i++) raw = unquote(unquote(raw).replace(/^bearer\s*[:=]?\s*/i, ""));
  return raw;
};

export class WebhookMiddleware {
  static async authenticate(req: Request, res: Response, next: NextFunction): Promise<unknown> {
    try {
      const token = tokenFromRequest(req.headers);
      if (!token) {
        return deny(res, 401, "Webhook token missing. Send it in the header \"Authorization: Bearer <token>\".", "WEBHOOK_TOKEN_MISSING");
      }
      if (!TOKEN.test(token)) {
        return deny(
          res,
          401,
          "That isn't a complete webhook token. Tokens start with \"webhook_\" and are 72 characters long. Copy it again from Settings › Webhooks.",
          "WEBHOOK_TOKEN_MALFORMED",
        );
      }

      const webhook = await repo.findByHash(hashToken(token));
      if (!webhook) {
        return deny(
          res,
          401,
          "Invalid webhook token. It may have been deleted, or it belongs to another account. Create or copy a token in Settings › Webhooks.",
          "WEBHOOK_TOKEN_INVALID",
        );
      }
      if (String(webhook.accountId) !== String(req.params.accountId)) {
        return deny(
          res,
          401,
          "This token belongs to a different workspace. Use the webhook address shown in Settings › Webhooks of the workspace where you created the token.",
          "WEBHOOK_TOKEN_WRONG_WORKSPACE",
        );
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
