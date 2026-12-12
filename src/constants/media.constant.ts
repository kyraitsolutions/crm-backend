type MediaConfig = {
  maxSize: number;
  mimeTypes: string[];
};

export const MEDIA: Record<string, MediaConfig> = {
  image: {
    maxSize: 5 * 1024 * 1024,
    mimeTypes: [
      "png",
      "jpg",
      "jpeg",
      "image/png",
      "image/jpeg",
      "image/jpg",
      "image/webp",
    ],
  },

  video: {
    maxSize: 100 * 1024 * 1024,
    mimeTypes: ["video/mp4", "video/3gpp", "video/webm", "video/quicktime", "mp4", "3gp", "webm"],
  },

  document: {
    maxSize: 100 * 1024 * 1024,
    mimeTypes: [
      "pdf",
      "doc",
      "docx",
      "xls",
      "xlsx",
      "ppt",
      "pptx",
      "txt",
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

  // WhatsApp audio: AAC, AMR, MP3, M4A (audio/mp4), OGG (Opus), up to 16 MB.
  audio: {
    maxSize: 16 * 1024 * 1024,
    mimeTypes: ["audio/aac", "audio/amr", "audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav"],
  },
};
