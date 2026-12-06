import { HttpError } from "../utils/http.error.js";
// services/media.service.ts

import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { S3KeyBuilder } from "../utils/s3-key.builder..utils.js";
import { MEDIA } from "../constants/index.js";
import { CreateMediaUploadUrlDto } from "../dtos/media.dto.js";
import { config } from "../config/index.js";

// Some clients send an extension ("png") as mimeType; the whitelist accepts both.
// The signed Content-Type must be the real type the browser PUTs, so extensions are
// mapped to it (jpg/jpeg → image/jpeg, what browsers send for .jpg files).
const MIME_FOR_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  mp4: "video/mp4",
  webm: "video/webm",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
};

export class MediaService {
  constructor(private s3: S3Client) {}

  async createMediaUploadUrl(input: Partial<CreateMediaUploadUrlDto>) {
    const dto = input instanceof CreateMediaUploadUrlDto ? input : new CreateMediaUploadUrlDto(input);
    this.validate(dto);

    const key = S3KeyBuilder.build(dto);
    const contentType = MIME_FOR_EXTENSION[dto.mimeType] ?? dto.mimeType;

    // Signed into the URL: S3 rejects an upload whose Content-Type or size differs
    // from what was validated here (before, any type/size could be PUT).
    const command = new PutObjectCommand({
      Bucket: config.aws.bucket,
      Key: key,
      ContentType: contentType,
      ContentLength: dto.fileSize,
    });

    const uploadUrl = await getSignedUrl(this.s3, command, {
      expiresIn: 600,
      // content-length is signed by default; content-type only when asked.
      signableHeaders: new Set(["content-type"]),
    });

    return {
      uploadUrl,
      key,
      // The client must PUT with exactly this Content-Type.
      contentType,
      fileUrl: `https://${config.aws.cdnDomain}/${key}`,
    };
  }

  async deleteByFileUrl(fileUrl: string) {
    const key = this.keyFromFileUrl(fileUrl);
    if (!key || !config.aws.bucket) return;
    await this.s3.send(
      new DeleteObjectCommand({
        Bucket: config.aws.bucket,
        Key: key,
      }),
    );
  }

  private keyFromFileUrl(fileUrl: string) {
    const raw = String(fileUrl || "").trim();
    if (raw.startsWith("s3:")) return raw.slice(3);
    try {
      const url = new URL(raw);
      const host = String(config.aws.cdnDomain || "")
        .replace(/^https?:\/\//, "")
        .replace(/\/$/, "");
      if (!host || url.host !== host) return "";
      return decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    } catch {
      return "";
    }
  }

  private validate(dto: CreateMediaUploadUrlDto) {
    const config = this.getMediaConfig(dto.mimeType);

    if (!config) {
      throw HttpError.badRequest("Unsupported media type");
    }

    if (dto.fileSize > config.maxSize) {
      throw HttpError.badRequest("File too large");
    }
  }

  private getMediaConfig(mimeType: string) {
    return Object.values(MEDIA).find((media) =>
      media.mimeTypes.includes(mimeType),
    );
  }
}
