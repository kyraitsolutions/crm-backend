import { randomUUID } from "crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Types } from "mongoose";

import { config } from "../config/index.js";
import { s3Client } from "../config/s3.client.js";
import { EmailSignatureModel } from "../models/email-signature.model.js";
import { sanitizeEmailHtml } from "../utils/html-sanitize.js";
import { HttpError } from "../utils/http.error.js";

type Ctx = { organizationId: string; accountId: string; userId: string };
const ERR = "SIGNATURE_INVALID";
export const MAX_SIGNATURES = 10;
export const SIGNATURE_MAX_HTML = 20_000;

/** Pictures inside an email body (logo, banner): public, because the recipient's inbox loads them. */
export const INLINE_IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
export const INLINE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

export function cleanSignature(body: Record<string, unknown>, partial = false) {
  const out: { name?: string; html?: string; isDefault?: boolean } = {};
  if (!partial || body.name !== undefined) {
    const name = String(body.name ?? "").replace(/\s+/g, " ").trim();
    if (name.length < 1 || name.length > 60) throw HttpError.badRequest("Give the signature a name (up to 60 characters).", undefined, ERR);
    out.name = name;
  }
  if (!partial || body.html !== undefined) {
    const html = sanitizeEmailHtml(String(body.html ?? ""));
    if (html.length > SIGNATURE_MAX_HTML) throw HttpError.badRequest("The signature is too long.", undefined, ERR);
    out.html = html;
  }
  if (body.isDefault !== undefined) out.isDefault = !!body.isDefault;
  return out;
}

export class EmailSignatureService {
  private scope = (ctx: Ctx) => ({ accountId: ctx.accountId, organizationId: ctx.organizationId, userId: ctx.userId });

  async list(ctx: Ctx) {
    const docs = await EmailSignatureModel.find(this.scope(ctx)).sort({ createdAt: 1 });
    return docs.map((d) => d.toJSON());
  }

  private async get(ctx: Ctx, id: string) {
    if (!Types.ObjectId.isValid(id)) throw HttpError.notFound("Signature not found", undefined, "SIGNATURE_NOT_FOUND");
    const doc = await EmailSignatureModel.findOne({ _id: id, ...this.scope(ctx) });
    if (!doc) throw HttpError.notFound("Signature not found", undefined, "SIGNATURE_NOT_FOUND");
    return doc;
  }

  /** Only one default per person and workspace. */
  private async clearDefault(ctx: Ctx, except?: Types.ObjectId) {
    await EmailSignatureModel.updateMany({ ...this.scope(ctx), ...(except ? { _id: { $ne: except } } : {}) }, { $set: { isDefault: false } });
  }

  async create(ctx: Ctx, body: Record<string, unknown>) {
    const input = cleanSignature(body);
    const count = await EmailSignatureModel.countDocuments(this.scope(ctx));
    if (count >= MAX_SIGNATURES) throw HttpError.badRequest(`Up to ${MAX_SIGNATURES} signatures.`, undefined, ERR);
    const isDefault = input.isDefault ?? count === 0;
    const doc = await EmailSignatureModel.create({ ...this.scope(ctx), ...input, isDefault });
    if (isDefault) await this.clearDefault(ctx, doc._id);
    return doc.toJSON();
  }

  async update(ctx: Ctx, id: string, body: Record<string, unknown>) {
    const doc = await this.get(ctx, id);
    Object.assign(doc, cleanSignature(body, true));
    await doc.save();
    if (doc.isDefault) await this.clearDefault(ctx, doc._id);
    return doc.toJSON();
  }

  async remove(ctx: Ctx, id: string) {
    const doc = await this.get(ctx, id);
    await doc.deleteOne();
    if (doc.isDefault) {
      const next = await EmailSignatureModel.findOne(this.scope(ctx)).sort({ createdAt: 1 });
      if (next) {
        next.isDefault = true;
        await next.save();
      }
    }
    return { id };
  }

  async imageUploadUrl(accountId: string, body: { fileName?: unknown; size?: unknown }) {
    if (!config.aws.bucket) throw HttpError.badRequest("File uploads aren't set up on this server.", undefined, "UPLOADS_NOT_CONFIGURED");
    const fileName = String(body.fileName ?? "").trim().slice(0, 120);
    const ext = fileName.toLowerCase().split(".").pop() ?? "";
    const contentType = INLINE_IMAGE_TYPES[ext];
    const size = Number(body.size);
    if (!contentType) throw HttpError.badRequest("Pictures must be PNG, JPG, GIF or WebP.", undefined, "IMAGE_INVALID");
    if (!Number.isInteger(size) || size < 1 || size > INLINE_IMAGE_MAX_BYTES) throw HttpError.badRequest("Pictures up to 2 MB.", undefined, "IMAGE_INVALID");
    const key = `email-images/${accountId}/${randomUUID()}.${ext === "jpeg" ? "jpg" : ext}`;
    const uploadUrl = await getSignedUrl(
      s3Client,
      new PutObjectCommand({ Bucket: config.aws.bucket, Key: key, ContentType: contentType, ContentLength: size, CacheControl: "public, max-age=31536000, immutable" }),
      { expiresIn: 600, signableHeaders: new Set(["content-type"]) },
    );
    const cdn = config.aws.cdnDomain?.replace(/^https?:\/\//, "").replace(/\/+$/, "");
    const publicUrl = cdn ? `https://${cdn}/${key}` : `https://${config.aws.bucket}.s3.amazonaws.com/${key}`;
    return { uploadUrl, publicUrl, contentType, key };
  }
}

export const emailSignatureService = new EmailSignatureService();
