import { MediaType } from "../utils/s3-key.builder..utils.js";
import { HttpError } from "../utils/http.error.js";

/** "../My Photo (1).PNG" → "My-Photo-1.PNG": safe as one S3 key segment. */
const safeFileName = (name: unknown) =>
  String(name ?? "")
    .split(/[\\/]/)
    .pop()!
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+/, "")
    .slice(-100);

export class CreateMediaUploadUrlDto {
  userId?: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  type?: MediaType;
  flowId?: string;
  messageId?: string;
  templateId?: string;

  constructor(data: Partial<CreateMediaUploadUrlDto>) {
    Object.assign(this, data);
    this.fileName = safeFileName(data?.fileName);
    this.mimeType = String(data?.mimeType ?? "").trim().toLowerCase();
    this.fileSize = Number(data?.fileSize);
    this.validate();
  }

  private validate() {
    // HttpError (400), not Error (500): these are caller mistakes.
    if (!this.fileName) throw HttpError.badRequest("fileName is required");
    if (!this.mimeType) throw HttpError.badRequest("file type is required");
    if (!Number.isInteger(this.fileSize) || this.fileSize <= 0) throw HttpError.badRequest("fileSize is required");

    // 🔥 conditional validation (VERY IMPORTANT)
    switch (this.type) {
      case MediaType.CHATBOT_IMAGE:
        if (!this.flowId)
          throw HttpError.badRequest("flowId is required for chatbot media");
        break;
      case MediaType.WHATSAPP_INCOMING:
      case MediaType.WHATSAPP_OUTGOING:
        if (!this.messageId)
          throw HttpError.badRequest("messageId is required for whatsapp media");
        break;
      case MediaType.WHATSAPP_TEMPLATE:
        if (!this.templateId) throw HttpError.badRequest("templateId is required");
        break;
    }
  }
}
