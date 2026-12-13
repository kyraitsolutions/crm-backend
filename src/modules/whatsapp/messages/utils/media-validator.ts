import { HttpError } from "../../../../utils/http.error.js";
import {
  WHATSAPP_MEDIA,
  WhatsAppMediaType,
} from "../constants/media.constants.js";

/** "audio/webm;codecs=opus" → "audio/webm". Browsers add codec parameters to recordings. */
export const baseMimeType = (mime?: string) =>
  String(mime || "").split(";")[0].trim().toLowerCase();

const LABEL: Record<WhatsAppMediaType, string> = {
  image: "Image",
  video: "Video",
  audio: "Audio",
  document: "Document",
};

const FRIENDLY_FORMATS: Record<WhatsAppMediaType, string> = {
  image: "JPG, PNG or WEBP",
  video: "MP4 or 3GP",
  audio: "MP3, M4A, AAC, AMR, OGG or a voice recording",
  document: "PDF, Word, Excel, PowerPoint, TXT or ZIP",
};

export class MediaValidator {
  validate(file: Express.Multer.File, type: WhatsAppMediaType) {
    const config = WHATSAPP_MEDIA[type];

    if (!config) {
      throw HttpError.badRequest(`WhatsApp can't send "${type}" messages.`, undefined, "MEDIA_TYPE_UNSUPPORTED");
    }

    if (!file.size) {
      throw HttpError.badRequest(`The ${type} file is empty.`, undefined, "MEDIA_EMPTY");
    }

    if (file.size > config.maxSize) {
      throw HttpError.badRequest(
        `${LABEL[type]} is too large. WhatsApp allows up to ${config.maxSize / (1024 * 1024)} MB.`,
        undefined,
        "MEDIA_TOO_LARGE",
      );
    }

    const mime = baseMimeType(file.mimetype);

    if (mime && !(config.mimeTypes as readonly string[]).includes(mime)) {
      throw HttpError.badRequest(
        `WhatsApp can't send this ${type} format (${mime}). Use ${FRIENDLY_FORMATS[type]}.`,
        undefined,
        "MEDIA_FORMAT_UNSUPPORTED",
      );
    }
  }
}

export const mediaValidator = new MediaValidator();
