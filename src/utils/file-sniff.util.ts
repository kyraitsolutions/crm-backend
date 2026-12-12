// Checks a file's first bytes against the type it claims, so an upload named "photo.png"
// that is really something else is refused. Covers every type the media library accepts
// (constants/media.constant.ts). Plain text has no signature: it only must not be binary.

const ascii = (bytes: Uint8Array, start: number, text: string) => [...text].every((ch, i) => bytes[start + i] === ch.charCodeAt(0));
const starts = (bytes: Uint8Array, ...sig: number[]) => sig.every((b, i) => bytes[i] === b);

const isMp4Family = (b: Uint8Array) => ascii(b, 4, "ftyp"); // mp4, mov, 3gp, m4a
const isRiff = (b: Uint8Array, form: string) => ascii(b, 0, "RIFF") && ascii(b, 8, form);
const isOle = (b: Uint8Array) => starts(b, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1); // doc, xls, ppt
const isZip = (b: Uint8Array) => starts(b, 0x50, 0x4b, 0x03, 0x04); // docx, xlsx, pptx
const isMp3 = (b: Uint8Array) => ascii(b, 0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
const isAdts = (b: Uint8Array) => b[0] === 0xff && (b[1] & 0xf6) === 0xf0; // AAC

const CHECKS: Record<string, (b: Uint8Array) => boolean> = {
  "image/png": (b) => starts(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
  "image/jpeg": (b) => starts(b, 0xff, 0xd8, 0xff),
  "image/jpg": (b) => starts(b, 0xff, 0xd8, 0xff),
  "image/webp": (b) => isRiff(b, "WEBP"),
  "video/mp4": isMp4Family,
  "video/quicktime": isMp4Family,
  "video/3gpp": isMp4Family,
  "video/webm": (b) => starts(b, 0x1a, 0x45, 0xdf, 0xa3),
  "audio/mp4": isMp4Family,
  "audio/mpeg": isMp3,
  "audio/aac": (b) => isAdts(b) || isMp4Family(b),
  "audio/ogg": (b) => ascii(b, 0, "OggS"),
  "audio/amr": (b) => ascii(b, 0, "#!AMR"),
  "audio/wav": (b) => isRiff(b, "WAVE"),
  "application/pdf": (b) => ascii(b, 0, "%PDF"),
  "application/msword": isOle,
  "application/vnd.ms-excel": isOle,
  "application/vnd.ms-powerpoint": isOle,
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": isZip,
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": isZip,
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": isZip,
  "text/plain": (b) => !b.includes(0),
};

/** True when the bytes look like `mimeType`. Unknown types are refused. */
export function sniffMatches(mimeType: string, head: Uint8Array): boolean {
  const check = CHECKS[String(mimeType).split(";")[0].trim().toLowerCase()];
  return Boolean(check && head.length >= 4 && check(head));
}

export const SNIFF_TYPES = Object.keys(CHECKS);
