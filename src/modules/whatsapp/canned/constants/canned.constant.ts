export const CANNED_MESSAGE_TYPES = [
  "text",
  "image",
  "video",
  "document",
  "audio",
] as const;

/**
 * What WhatsApp accepts for each saved-reply type (Cloud API "Supported media types").
 * Saved replies are sent by link, so a type WhatsApp refuses would only fail at send time.
 */
export const CANNED_MEDIA_RULES: Record<"image" | "video" | "audio" | "document", { maxSize: number; mimeTypes: string[] }> = {
  image: { maxSize: 5 * 1024 * 1024, mimeTypes: ["image/jpeg", "image/png"] },
  video: { maxSize: 16 * 1024 * 1024, mimeTypes: ["video/mp4", "video/3gpp"] },
  audio: { maxSize: 16 * 1024 * 1024, mimeTypes: ["audio/aac", "audio/amr", "audio/mpeg", "audio/mp4", "audio/ogg"] },
  document: {
    maxSize: 100 * 1024 * 1024,
    mimeTypes: [
      "application/pdf",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.ms-powerpoint",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "text/plain",
    ],
  },
};

export const CANNED_MESSAGE_STATUS = {
  DRAFT: "DRAFT",
  PUBLISHED: "PUBLISHED",
} as const;
