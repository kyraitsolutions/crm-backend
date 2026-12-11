import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Types } from "mongoose";

import { config } from "../config/index.js";
import { s3Client } from "../config/s3.client.js";
import { MEDIA } from "../constants/media.constant.js";
import { attachmentPrefix } from "../dtos/email-compose.dto.js";
import { EmailActivity, EmailStatus } from "../models/emailActivity.model.js";
import { MediaFileModel } from "../models/media-file.model.js";
import { MessageModel } from "../models/messages.model.js";
import { RecyclebinModel } from "../models/recyclebin.model.js";
import { RecycleBinType } from "../enums/recyclebin.enum.js";
import { sniffMatches } from "../utils/file-sniff.util.js";
import { HttpError } from "../utils/http.error.js";

// Settings › Data › Storage › Media files: every file a workspace keeps, by kind, to view,
// upload or delete.
//  - WhatsApp chat media (messages): viewed through the WhatsApp media proxy (Meta id) or its link.
//    Deleting removes the file from Kyra (our S3 copy when there is one) and leaves the message
//    with "removed"; Meta keeps its own copy for up to 30 days and then drops it.
//  - Uploads (media library): signed PUT to S3, then confirm() checks the stored object
//    (exists, size within the type's limit, allowed type, first bytes match the type) before
//    it's recorded. A file that fails is deleted from S3.
//  - Email attachments: files sent with emails. Deleting takes them off the email (not from
//    emails still waiting to be sent).
// Deleting moves a file to the recycle bin first (hidden, restorable for 30 days, then deleted
// for good by sweepExpired); "Delete forever" (permanent) skips the bin.

export const MEDIA_KINDS_LISTED = ["image", "video", "audio", "document", "emailAttachment"] as const;
export type TMediaListKind = (typeof MEDIA_KINDS_LISTED)[number];
type TChatKind = Exclude<TMediaListKind, "emailAttachment">;

export type TMediaItem = {
  id: string;
  kind: TMediaListKind;
  source: "whatsapp" | "upload" | "email";
  name: string;
  mimeType: string | null;
  size: number | null;
  createdAt: string;
  /** A link to view the file (signed for S3 files; expires in 15 minutes). */
  url?: string;
  /** For WhatsApp files kept by Meta: API path of the media proxy (prefix with the API base). */
  proxyPath?: string;
  direction?: "received" | "sent";
  conversationId?: string;
  subject?: string;
};

const LIBRARY_PREFIX = (accountId: string) => `media-library/${accountId}/`;
const VIEW_TTL = 15 * 60;
const SNIFF_BYTES = 64;

/** "image/png" → "image"; null when the type isn't accepted. */
export const kindForMime = (mimeType: string): TChatKind | null => {
  const mime = String(mimeType).split(";")[0].trim().toLowerCase();
  if (!mime.includes("/")) return null; // the library wants real MIME types, not extensions
  const entry = Object.entries(MEDIA).find(([, cfg]) => cfg.mimeTypes.includes(mime));
  return (entry?.[0] as TChatKind) ?? null;
};

export const maxSizeFor = (kind: TChatKind) => MEDIA[kind]?.maxSize ?? 0;

const safeName = (name: unknown) =>
  String(name ?? "")
    .split(/[\\/]/)
    .pop()!
    .normalize("NFKD")
    .replace(/[^\w.\- ]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(-120);

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");
const unb64 = (text: string) => Buffer.from(text, "base64url").toString("utf8");

/** File ids carry their source: wa_<message>, up_<file>, em_<email>_<base64url key>. */
export type TParsedMediaId = { source: "whatsapp"; ref: string } | { source: "upload"; ref: string } | { source: "email"; ref: string; key: string };
export function parseMediaId(id: string): TParsedMediaId | null {
  const [prefix, ref, rest] = String(id).split("_");
  if (!Types.ObjectId.isValid(ref ?? "") || String(ref).length !== 24) return null;
  if (prefix === "wa" && rest === undefined) return { source: "whatsapp", ref };
  if (prefix === "up" && rest === undefined) return { source: "upload", ref };
  if (prefix === "em" && rest) return { source: "email", ref, key: unb64(rest) };
  return null;
}

const label = (kind: TChatKind) => ({ image: "Photo", video: "Video", audio: "Voice note", document: "Document" })[kind];

type S3Like = { send(command: unknown): Promise<any> };

const BIN_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

export class MediaLibraryService {
  private swept = new Map<string, number>();

  constructor(
    private s3: S3Like = s3Client,
    private sign: (command: GetObjectCommand | PutObjectCommand, expiresIn: number) => Promise<string> = (command, expiresIn) =>
      getSignedUrl(s3Client, command, expiresIn === 600 ? { expiresIn, signableHeaders: new Set(["content-type"]) } : { expiresIn }),
  ) {}

  private bucket() {
    if (!config.aws.bucket) throw HttpError.badRequest("File uploads aren't set up on this server.", undefined, "UPLOADS_NOT_CONFIGURED");
    return config.aws.bucket;
  }

  private viewUrl(key: string, name: string) {
    return this.sign(
      new GetObjectCommand({ Bucket: this.bucket(), Key: key, ResponseContentDisposition: `inline; filename="${name.replace(/"/g, "")}"` }),
      VIEW_TTL,
    );
  }

  /** Step 1 of an upload: checks name, type and size, returns a signed PUT (10 minutes). */
  async uploadUrl(accountId: string, input: { fileName?: unknown; mimeType?: unknown; fileSize?: unknown }) {
    const name = safeName(input.fileName);
    const mimeType = String(input.mimeType ?? "").trim().toLowerCase();
    const size = Number(input.fileSize);
    if (!name) throw HttpError.badRequest("Choose a file to upload.", undefined, "MEDIA_NAME_REQUIRED");
    const kind = kindForMime(mimeType);
    if (!kind) throw HttpError.badRequest("This file type can't be uploaded. Use a photo (JPG, PNG, WebP), video (MP4, 3GP, WebM, MOV), audio (MP3, M4A, AAC, OGG, AMR, WAV) or document (PDF, Word, Excel, PowerPoint, text).", undefined, "MEDIA_TYPE_NOT_ALLOWED");
    if (!Number.isInteger(size) || size <= 0) throw HttpError.badRequest("The file is empty.", undefined, "MEDIA_EMPTY");
    if (size > maxSizeFor(kind)) throw HttpError.badRequest(`This ${label(kind).toLowerCase()} is too large (up to ${Math.round(maxSizeFor(kind) / 1024 / 1024)} MB).`, undefined, "MEDIA_TOO_LARGE");

    const key = `${LIBRARY_PREFIX(accountId)}${randomUUID()}/${name.replace(/ /g, "-")}`;
    const uploadUrl = await this.sign(new PutObjectCommand({ Bucket: this.bucket(), Key: key, ContentType: mimeType, ContentLength: size }), 600);
    return { uploadUrl, key, contentType: mimeType, kind, maxSize: maxSizeFor(kind) };
  }

  /** Step 2: checks what actually reached S3 and records it. A file that fails is deleted. */
  async confirm(accountId: string, userId: string | undefined, input: { key?: unknown; name?: unknown }) {
    const key = String(input.key ?? "");
    if (!key.startsWith(LIBRARY_PREFIX(accountId)) || key.includes("..")) throw HttpError.badRequest("Upload the file again.", undefined, "MEDIA_KEY_INVALID");
    const Bucket = this.bucket();

    let head: { ContentLength?: number; ContentType?: string };
    try {
      head = await this.s3.send(new HeadObjectCommand({ Bucket, Key: key }));
    } catch {
      throw HttpError.badRequest("The upload didn't finish. Try again.", undefined, "MEDIA_NOT_UPLOADED");
    }
    const mimeType = String(head.ContentType ?? "").toLowerCase();
    const size = Number(head.ContentLength ?? 0);
    const kind = kindForMime(mimeType);

    const reject = async (message: string, code: string) => {
      await this.s3.send(new DeleteObjectCommand({ Bucket, Key: key })).catch(() => undefined);
      throw HttpError.badRequest(message, undefined, code);
    };
    if (!kind) return reject("This file type can't be uploaded.", "MEDIA_TYPE_NOT_ALLOWED");
    if (size <= 0 || size > maxSizeFor(kind)) return reject("The file is empty or too large.", "MEDIA_TOO_LARGE");

    const object = await this.s3.send(new GetObjectCommand({ Bucket, Key: key, Range: `bytes=0-${SNIFF_BYTES - 1}` }));
    const headBytes: Uint8Array = object?.Body?.transformToByteArray ? await object.Body.transformToByteArray() : new Uint8Array();
    if (!sniffMatches(mimeType, headBytes)) return reject(`This file isn't a real ${label(kind).toLowerCase()} (its content doesn't match its type). Check the file and try again.`, "MEDIA_VERIFY_FAILED");

    const fileName = safeName(input.name) || key.split("/").pop()!;
    const doc = await MediaFileModel.create({
      accountId: new Types.ObjectId(accountId),
      kind,
      name: fileName,
      key,
      size,
      mimeType,
      uploadedBy: userId && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : undefined,
      verifiedAt: new Date(),
    });
    return this.uploadItem(doc.toObject());
  }

  private async uploadItem(doc: { _id: unknown; kind: TChatKind; name: string; key: string; size: number; mimeType: string; createdAt: Date }): Promise<TMediaItem> {
    return {
      id: `up_${String(doc._id)}`,
      kind: doc.kind,
      source: "upload",
      name: doc.name,
      mimeType: doc.mimeType,
      size: doc.size,
      createdAt: new Date(doc.createdAt).toISOString(),
      url: await this.viewUrl(doc.key, doc.name),
    };
  }

  /** One page of files of a kind, newest first. `before` is the last item's createdAt. */
  async list(accountId: string, kind: string, { before, limit = 24 }: { before?: string; limit?: number } = {}) {
    if (!MEDIA_KINDS_LISTED.includes(kind as TMediaListKind)) throw HttpError.badRequest("Unknown media type.", undefined, "MEDIA_KIND_INVALID");
    await this.sweepExpired(accountId).catch(() => 0);
    const id = new Types.ObjectId(accountId);
    const take = Math.min(Math.max(Number(limit) || 24, 1), 60);
    const date = before && !Number.isNaN(Date.parse(before)) ? new Date(before) : null;
    const olderThan = date ? { createdAt: { $lt: date } } : {};

    let items: TMediaItem[] = [];
    if (kind === "emailAttachment") {
      const emails = await EmailActivity.find({ accountId: id, attachments: { $elemMatch: { deletedAt: { $exists: false } } }, ...olderThan })
        .select("subject attachments createdAt")
        .sort({ createdAt: -1 })
        .limit(take)
        .lean<{ _id: unknown; subject?: string; attachments: { key: string; name: string; size: number; contentType: string }[]; createdAt: Date }[]>();
      for (const email of emails) {
        for (const file of email.attachments) {
          if ((file as { deletedAt?: Date }).deletedAt) continue;
          items.push({
            id: `em_${String(email._id)}_${b64(file.key)}`,
            kind: "emailAttachment",
            source: "email",
            name: file.name,
            mimeType: file.contentType || null,
            size: file.size || null,
            createdAt: new Date(email.createdAt).toISOString(),
            subject: email.subject,
            url: config.aws.bucket ? await this.viewUrl(file.key, file.name) : undefined,
          });
        }
      }
    } else {
      const chatKind = kind as TChatKind;
      const [messages, uploads] = await Promise.all([
        MessageModel.find({ accountId: id, "media.type": chatKind, "media.removedAt": { $exists: false }, ...olderThan })
          .select("media from conversationId createdAt")
          .sort({ createdAt: -1 })
          .limit(take)
          .lean<{ _id: unknown; media: Record<string, any>; from: string; conversationId?: unknown; createdAt: Date }[]>(),
        MediaFileModel.find({ accountId: id, kind: chatKind, deletedAt: { $exists: false }, ...olderThan }).sort({ createdAt: -1 }).limit(take).lean(),
      ]);
      for (const message of messages) {
        const file = message.media?.[chatKind] ?? {};
        const created = new Date(message.createdAt);
        items.push({
          id: `wa_${String(message._id)}`,
          kind: chatKind,
          source: "whatsapp",
          name: file.filename || file.caption || `${label(chatKind)} · ${created.toISOString().slice(0, 10)}`,
          mimeType: file.mimetype || null,
          size: file.size || null,
          createdAt: created.toISOString(),
          ...(file.id ? { proxyPath: `/whatsapp/account/${accountId}/message/media/${encodeURIComponent(file.id)}` } : { url: file.link }),
          direction: message.from === "user" ? "received" : "sent",
          conversationId: message.conversationId ? String(message.conversationId) : undefined,
        });
      }
      for (const doc of uploads) items.push(await this.uploadItem(doc as never));
    }

    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    // Email rows unwind to several files per email; keep whole emails so paging never skips one.
    if (kind !== "emailAttachment") items = items.slice(0, take);
    const last = items.at(-1);
    return { docs: items, nextBefore: items.length >= take && last ? last.createdAt : null };
  }

  /** The file as the recycle bin shows it, or null when it isn't in this workspace. */
  private async describe(accountId: string, fileId: string): Promise<{ name: string; kind: TMediaListKind; source: TMediaItem["source"]; size: number } | null> {
    const parsed = parseMediaId(fileId);
    if (!parsed) return null;
    const id = new Types.ObjectId(accountId);
    const ref = new Types.ObjectId(parsed.ref);
    if (parsed.source === "upload") {
      const doc = await MediaFileModel.findOne({ _id: ref, accountId: id }).select("name kind size").lean();
      return doc ? { name: doc.name, kind: doc.kind, source: "upload", size: doc.size } : null;
    }
    if (parsed.source === "whatsapp") {
      const msg = await MessageModel.findOne({ _id: ref, accountId: id }).select("media createdAt").lean<{ media?: Record<string, any>; createdAt?: Date }>();
      const kind = msg?.media?.type as TChatKind | undefined;
      if (!msg || !kind) return null;
      const file = msg.media?.[kind] ?? {};
      const day = msg.createdAt ? new Date(msg.createdAt).toISOString().slice(0, 10) : "";
      return { name: file.filename || file.caption || `${label(kind)}${day ? ` · ${day}` : ""}`, kind, source: "whatsapp", size: Number(file.size) || 0 };
    }
    if (!parsed.key.startsWith(attachmentPrefix(accountId))) return null;
    const email = await EmailActivity.findOne({ _id: ref, accountId: id, "attachments.key": parsed.key }).select("attachments").lean<{ attachments: { key: string; name: string; size: number }[] }>();
    const file = email?.attachments.find((f) => f.key === parsed.key);
    return file ? { name: file.name, kind: "emailAttachment", source: "email", size: file.size || 0 } : null;
  }

  /**
   * Deletes one file. By default it goes to the recycle bin (hidden, kept 30 days, restorable);
   * `permanent` deletes it for good (see the header for what that means per source).
   */
  async remove(accountId: string, fileId: string, { userId, permanent = false }: { userId?: string; permanent?: boolean } = {}) {
    const parsed = parseMediaId(fileId);
    if (!parsed) throw HttpError.notFound("File not found", undefined, "MEDIA_NOT_FOUND");
    if (parsed.source === "email") await this.assertEmailSent(accountId, parsed.ref, parsed.key);
    if (permanent) {
      const bytes = await this.purge(accountId, fileId);
      await RecyclebinModel.deleteMany({ accountId: new Types.ObjectId(accountId), moduleName: RecycleBinType.MEDIA, "data.fileId": fileId });
      return { removed: 1, bytes, permanent: true };
    }

    const info = await this.describe(accountId, fileId);
    if (!info) throw HttpError.notFound("File not found", undefined, "MEDIA_NOT_FOUND");
    const id = new Types.ObjectId(accountId);
    const ref = new Types.ObjectId(parsed.ref);
    const now = new Date();
    let changed = 0;
    if (parsed.source === "upload") {
      changed = (await MediaFileModel.updateOne({ _id: ref, accountId: id, deletedAt: { $exists: false } }, { $set: { deletedAt: now } })).modifiedCount;
    } else if (parsed.source === "whatsapp") {
      changed = (await MessageModel.updateOne({ _id: ref, accountId: id, "media.removedAt": { $exists: false } }, { $set: { "media.removedAt": now } })).modifiedCount;
    } else {
      changed = (
        await EmailActivity.updateOne(
          { _id: ref, accountId: id },
          { $set: { "attachments.$[f].deletedAt": now } },
          { arrayFilters: [{ "f.key": parsed.key, "f.deletedAt": { $exists: false } }] },
        )
      ).modifiedCount;
    }
    if (!changed) throw HttpError.notFound("File not found", undefined, "MEDIA_NOT_FOUND");

    await RecyclebinModel.create({
      originalId: ref,
      accountId: id,
      moduleName: RecycleBinType.MEDIA,
      data: { fileId, ...info },
      deletedBy: userId && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : id,
      deletedAt: now,
      expiresAt: new Date(now.getTime() + BIN_DAYS * DAY),
    });
    return { removed: 1, bytes: info.size, permanent: false };
  }

  /** Brings a file back from the recycle bin. */
  async restore(accountId: string, fileId: string) {
    const parsed = parseMediaId(fileId);
    if (!parsed) return false;
    const id = new Types.ObjectId(accountId);
    const ref = new Types.ObjectId(parsed.ref);
    if (parsed.source === "upload") return (await MediaFileModel.updateOne({ _id: ref, accountId: id }, { $unset: { deletedAt: 1 } })).modifiedCount > 0;
    if (parsed.source === "whatsapp") {
      // Only while the file is still there (a permanent delete removes link and id).
      const msg = await MessageModel.findOne({ _id: ref, accountId: id }).select("media").lean<{ media?: Record<string, any> }>();
      const kind = msg?.media?.type as TChatKind | undefined;
      const file = kind ? msg?.media?.[kind] : undefined;
      if (!file?.link && !file?.id) return false;
      return (await MessageModel.updateOne({ _id: ref, accountId: id }, { $unset: { "media.removedAt": 1 } })).modifiedCount > 0;
    }
    return (
      (await EmailActivity.updateOne({ _id: ref, accountId: id }, { $unset: { "attachments.$[f].deletedAt": 1 } }, { arrayFilters: [{ "f.key": parsed.key }] })).modifiedCount > 0
    );
  }

  /** Deletes a file for good, whether or not it is in the recycle bin. Returns the bytes freed. */
  async purge(accountId: string, fileId: string): Promise<number> {
    const parsed = parseMediaId(fileId);
    if (!parsed) throw HttpError.notFound("File not found", undefined, "MEDIA_NOT_FOUND");
    const id = new Types.ObjectId(accountId);
    const ref = new Types.ObjectId(parsed.ref);

    if (parsed.source === "upload") {
      const doc = await MediaFileModel.findOneAndDelete({ _id: ref, accountId: id }).lean();
      if (!doc) throw HttpError.notFound("File not found", undefined, "MEDIA_NOT_FOUND");
      await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket(), Key: doc.key })).catch(() => undefined);
      return doc.size;
    }

    if (parsed.source === "whatsapp") {
      const message = await MessageModel.findOne({ _id: ref, accountId: id }).select("media").lean<{ media?: Record<string, any> }>();
      const kind = message?.media?.type as TChatKind | undefined;
      const file = kind ? (message?.media?.[kind] ?? {}) : null;
      if (!message || !kind || !file || (!file.link && !file.id)) throw HttpError.notFound("File not found", undefined, "MEDIA_NOT_FOUND");
      const cdn = String(config.aws.cdnDomain || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
      if (file.link && cdn && config.aws.bucket) {
        try {
          const url = new URL(file.link);
          if (url.host === cdn) await this.s3.send(new DeleteObjectCommand({ Bucket: config.aws.bucket, Key: decodeURIComponent(url.pathname.replace(/^\/+/, "")) }));
        } catch {
          /* not our file: only the reference is removed */
        }
      }
      await MessageModel.updateOne(
        { _id: ref, accountId: id },
        { $set: { "media.removedAt": new Date() }, $unset: { [`media.${kind}.link`]: 1, [`media.${kind}.id`]: 1, [`media.${kind}.size`]: 1 } },
      );
      return Number(file.size) || 0;
    }

    if (!parsed.key.startsWith(attachmentPrefix(accountId))) throw HttpError.notFound("File not found", undefined, "MEDIA_NOT_FOUND");
    const email = await EmailActivity.findOne({ _id: ref, accountId: id, "attachments.key": parsed.key }).select("attachments").lean<{ attachments: { key: string; size: number }[] }>();
    if (!email) throw HttpError.notFound("File not found", undefined, "MEDIA_NOT_FOUND");
    await EmailActivity.updateOne({ _id: ref, accountId: id }, { $pull: { attachments: { key: parsed.key } } });
    if (config.aws.bucket) await this.s3.send(new DeleteObjectCommand({ Bucket: config.aws.bucket, Key: parsed.key })).catch(() => undefined);
    return email.attachments.find((a) => a.key === parsed.key)?.size ?? 0;
  }

  private async assertEmailSent(accountId: string, ref: string, key: string) {
    if (!key.startsWith(attachmentPrefix(accountId))) throw HttpError.notFound("File not found", undefined, "MEDIA_NOT_FOUND");
    const email = await EmailActivity.findOne({ _id: new Types.ObjectId(ref), accountId: new Types.ObjectId(accountId), "attachments.key": key })
      .select("status")
      .lean<{ status?: string }>();
    if (!email) throw HttpError.notFound("File not found", undefined, "MEDIA_NOT_FOUND");
    if (email.status === EmailStatus.QUEUED) throw HttpError.conflict("This email hasn't been sent yet. Cancel it or wait until it's sent, then delete the file.", undefined, "MEDIA_EMAIL_PENDING");
  }

  /**
   * Files in the recycle bin for more than 30 days are deleted for good. (The bin's own entry
   * expires by itself, so this doesn't rely on it.) Runs at most once an hour per workspace.
   */
  async sweepExpired(accountId: string) {
    const last = this.swept.get(accountId) ?? 0;
    if (Date.now() - last < 60 * 60 * 1000) return 0;
    this.swept.set(accountId, Date.now());
    const id = new Types.ObjectId(accountId);
    const cutoff = new Date(Date.now() - BIN_DAYS * DAY);
    const ids: string[] = [];
    const [uploads, messages, emails] = await Promise.all([
      MediaFileModel.find({ accountId: id, deletedAt: { $lte: cutoff } }).select("_id").limit(200).lean(),
      MessageModel.find({ accountId: id, "media.removedAt": { $lte: cutoff }, $or: [{ "media.image.link": { $exists: true } }, { "media.image.id": { $exists: true } }, { "media.video.link": { $exists: true } }, { "media.video.id": { $exists: true } }, { "media.audio.link": { $exists: true } }, { "media.audio.id": { $exists: true } }, { "media.document.link": { $exists: true } }, { "media.document.id": { $exists: true } }] })
        .select("_id")
        .limit(200)
        .lean(),
      EmailActivity.find({ accountId: id, "attachments.deletedAt": { $lte: cutoff } }).select("attachments").limit(200).lean<{ _id: unknown; attachments: { key: string; deletedAt?: Date }[] }[]>(),
    ]);
    for (const doc of uploads) ids.push(`up_${String(doc._id)}`);
    for (const doc of messages) ids.push(`wa_${String(doc._id)}`);
    for (const doc of emails) for (const file of doc.attachments) if (file.deletedAt && file.deletedAt <= cutoff) ids.push(`em_${String(doc._id)}_${b64(file.key)}`);
    let purged = 0;
    for (const fileId of ids) {
      try {
        await this.purge(accountId, fileId);
        purged++;
      } catch {
        /* already gone */
      }
    }
    return purged;
  }
}

export const mediaLibraryService = new MediaLibraryService();
