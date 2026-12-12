import { HttpError } from "../../../../utils/http.error.js";
import { whatsappMediaClient } from "../../shared/clients/whatsapp-media.client.js";
import { baseMimeType } from "../utils/media-validator.js";
import { audioConverterService } from "./audio-converter.service.js";

type ResolveMediaParams = {
  //   type: "image" | "video" | "audio" | "document" | "sticker";
  media?: {
    link?: string;
    id?: string;
    caption?: string;
    // filename?: string;
  };
  file?: Express.Multer.File;
  accessToken: string;
  phoneNumberId: string;
};

/** Browser recordings WhatsApp won't take as-is; they go out as OGG Opus voice notes. */
const NEEDS_OGG = new Set(["audio/wav", "audio/x-wav", "audio/x-pn-wav", "audio/webm"]);

export class MediaService {
  async resolve({
    media,
    file,
    accessToken,
    phoneNumberId,
  }: ResolveMediaParams) {
    // Already uploaded to Meta
    if (media?.id) {
      return {
        id: media.id,
      };
    }

    // External URL
    if (media?.link) {
      return {
        link: media.link,
      };
    }

    // Upload new file to Meta
    if (file) {
      const mime = baseMimeType(file.mimetype);
      let uploadFile: Express.Multer.File = { ...file, mimetype: mime || file.mimetype };

      if (NEEDS_OGG.has(mime)) {
        uploadFile = await audioConverterService.convertWavToOgg(uploadFile);
      }

      const uploaded = await whatsappMediaClient.uploadMedia({
        accessToken,
        phoneNumberId,
        file: uploadFile,
      });

      if (!uploaded?.id) {
        throw new HttpError(502, "WhatsApp didn't accept the file. Try attaching it again.", undefined, "MEDIA_UPLOAD_FAILED");
      }

      return {
        id: uploaded.id,
      };
    }

    throw HttpError.badRequest("Attach a file to send.", undefined, "MEDIA_REQUIRED");
  }
}

export const mediaService = new MediaService();
