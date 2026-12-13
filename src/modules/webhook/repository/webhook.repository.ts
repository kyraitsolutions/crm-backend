import { Types } from "mongoose";
import { WebhookTokenModel, type IWebhookToken } from "../models/webhookToken.model.js";

// Every query is scoped to the organization and workspace (owners skip the workspace
// membership check in requirePermission, so the URL's account id alone isn't enough).
export type TTokenScope = { accountId: string; organizationId: string };

const oid = (id: string) => new Types.ObjectId(id);
const scoped = ({ accountId, organizationId }: TTokenScope) => ({ accountId: oid(accountId), organizationId: oid(organizationId) });

export class WebhookRepository {
  list(scope: TTokenScope) {
    return WebhookTokenModel.find(scoped(scope)).sort({ createdAt: -1 }).limit(500);
  }

  create(data: Partial<IWebhookToken>) {
    return WebhookTokenModel.create(data);
  }

  findById(scope: TTokenScope, tokenId: string, withCipher = false) {
    const query = WebhookTokenModel.findOne({ _id: oid(tokenId), ...scoped(scope) });
    return withCipher ? query.select("+tokenCipher") : query;
  }

  update(scope: TTokenScope, tokenId: string, set: Record<string, unknown>) {
    return WebhookTokenModel.findOneAndUpdate({ _id: oid(tokenId), ...scoped(scope) }, { $set: set }, { new: true });
  }

  delete(scope: TTokenScope, tokenId: string) {
    return WebhookTokenModel.findOneAndDelete({ _id: oid(tokenId), ...scoped(scope) });
  }

  findByHash(tokenHash: string) {
    return WebhookTokenModel.findOne({ tokenHash });
  }

  touch(tokenId: Types.ObjectId | string) {
    return WebhookTokenModel.updateOne({ _id: tokenId }, { $set: { lastUsedAt: new Date() } });
  }
}
