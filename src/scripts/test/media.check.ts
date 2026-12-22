// Storage › Media files: upload verification, file ids, delete rules (no DB, no S3). Run: npm run test:media
const { config } = await import("../../config/index.js");
(config.aws as { bucket?: string }).bucket = "test-bucket";
(config.aws as { cdnDomain?: string }).cdnDomain = "cdn.test";
const { sniffMatches } = await import("../../utils/file-sniff.util.js");
const { MediaLibraryService, kindForMime, parseMediaId } = await import("../../services/media-library.service.js");
const { MediaFileModel } = await import("../../models/media-file.model.js");
const { EmailActivity } = await import("../../models/emailActivity.model.js");

const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(`FAIL: ${message}`);
  console.log(`  ok  ${message}`);
};
const rejects = async (run: () => Promise<unknown>, code: string, message: string) => {
  try {
    await run();
  } catch (error) {
    const got = (error as { code?: string }).code;
    return assert(got === code, `${message} (${got})`);
  }
  throw new Error(`FAIL: ${message} (no error)`);
};
const bytes = (...values: (number | string)[]) =>
  new Uint8Array(values.flatMap((v) => (typeof v === "string" ? [...v].map((c) => c.charCodeAt(0)) : [v])));

console.log("file signatures");
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
assert(sniffMatches("image/png", PNG), "a real PNG passes");
assert(!sniffMatches("image/png", bytes("hello world, not png")), "text renamed to .png is refused");
assert(sniffMatches("image/jpeg", bytes(0xff, 0xd8, 0xff, 0xe0)) && sniffMatches("image/webp", bytes("RIFF", 0, 0, 0, 0, "WEBPVP8 ")), "JPEG and WebP");
assert(sniffMatches("application/pdf", bytes("%PDF-1.7")), "PDF");
assert(sniffMatches("application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes(0x50, 0x4b, 3, 4, 0)), "Word (docx)");
assert(sniffMatches("video/mp4", bytes(0, 0, 0, 0x20, "ftypisom")) && sniffMatches("audio/ogg", bytes("OggS", 0)), "MP4 and OGG");
assert(!sniffMatches("text/plain", bytes("abc", 0, "def")) && sniffMatches("text/plain", bytes("plain text")), "text must not be binary");
assert(!sniffMatches("application/x-msdownload", bytes("MZ", 0x90, 0)), "unknown types are refused");

console.log("ids and types");
assert(kindForMime("image/png") === "image" && kindForMime("audio/ogg; codecs=opus") === "audio", "MIME type → kind");
assert(kindForMime("png") === null && kindForMime("application/zip") === null, "extensions and other types are not accepted");
const ID = "6a7c854242116e6531df0bcb";
assert(parseMediaId(`wa_${ID}`)?.source === "whatsapp" && parseMediaId(`up_${ID}`)?.source === "upload", "chat and upload ids");
const em = parseMediaId(`em_${ID}_${Buffer.from("email-attachments/w/x.pdf").toString("base64url")}`);
assert(em?.source === "email" && "key" in em && em.key === "email-attachments/w/x.pdf", "email ids carry the file key");
assert(parseMediaId("wa_123") === null && parseMediaId(`xx_${ID}`) === null && parseMediaId("") === null, "bad ids → null");

console.log("upload");
const ACC = "1".repeat(24);
type Sent = { name: string; input: Record<string, unknown> };
const fakeS3 = (object: { type?: string; size?: number; head?: Uint8Array; missing?: boolean }) => {
  const sent: Sent[] = [];
  return {
    sent,
    s3: {
      send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
        sent.push({ name: command.constructor.name, input: command.input });
        if (command.constructor.name === "HeadObjectCommand") {
          if (object.missing) throw new Error("NotFound");
          return { ContentType: object.type, ContentLength: object.size };
        }
        if (command.constructor.name === "GetObjectCommand") return { Body: { transformToByteArray: async () => object.head ?? new Uint8Array() } };
        return {};
      },
    },
  };
};
const sign = async (command: { input: { Key?: string } }) => `https://signed.test/${command.input.Key}`;
const svc = (o: Parameters<typeof fakeS3>[0]) => {
  const f = fakeS3(o);
  return { ...f, service: new MediaLibraryService(f.s3, sign as never) };
};

const { service } = svc({});
const url = await service.uploadUrl(ACC, { fileName: "../My Photo (1).PNG", mimeType: "image/png", fileSize: 2048 });
assert(url.key.startsWith(`media-library/${ACC}/`) && !url.key.includes("..") && url.kind === "image", "signed upload goes to the workspace folder with a safe name");
await rejects(() => service.uploadUrl(ACC, { fileName: "a.exe", mimeType: "application/x-msdownload", fileSize: 10 }), "MEDIA_TYPE_NOT_ALLOWED", "other file types refused");
await rejects(() => service.uploadUrl(ACC, { fileName: "big.png", mimeType: "image/png", fileSize: 6 * 1024 * 1024 }), "MEDIA_TOO_LARGE", "photos over 5 MB refused");
await rejects(() => service.uploadUrl(ACC, { fileName: "e.png", mimeType: "image/png", fileSize: 0 }), "MEDIA_EMPTY", "empty files refused");

let created: Record<string, unknown> | null = null;
(MediaFileModel as any).create = async (doc: Record<string, unknown>) => {
  created = doc;
  return { toObject: () => ({ _id: "f".repeat(24), createdAt: new Date(), ...doc }) };
};
const key = `media-library/${ACC}/u1/photo.png`;
const good = svc({ type: "image/png", size: 2048, head: PNG });
const item = await good.service.confirm(ACC, "2".repeat(24), { key, name: "photo.png" });
assert(created && (created as { kind: string }).kind === "image" && item.id === `up_${"f".repeat(24)}` && item.url?.includes(key), "a verified upload is recorded with a view link");
assert(good.sent.some((c) => c.name === "GetObjectCommand" && c.input.Range === "bytes=0-63"), "only the first bytes are read to verify");

const fake = svc({ type: "image/png", size: 2048, head: bytes("<html>not an image</html>") });
await rejects(() => fake.service.confirm(ACC, undefined, { key }), "MEDIA_VERIFY_FAILED", "a file whose content doesn't match its type is refused");
assert(fake.sent.some((c) => c.name === "DeleteObjectCommand" && c.input.Key === key), "…and deleted from storage");
const huge = svc({ type: "image/png", size: 9 * 1024 * 1024, head: PNG });
await rejects(() => huge.service.confirm(ACC, undefined, { key }), "MEDIA_TOO_LARGE", "a file bigger than signed is refused");
assert(huge.sent.some((c) => c.name === "DeleteObjectCommand"), "…and deleted");
await rejects(() => svc({ missing: true }).service.confirm(ACC, undefined, { key }), "MEDIA_NOT_UPLOADED", "confirming before the upload finished");
await rejects(() => svc({}).service.confirm(ACC, undefined, { key: `media-library/${"9".repeat(24)}/x/photo.png` }), "MEDIA_KEY_INVALID", "another workspace's file can't be claimed");

console.log("delete → recycle bin");
const { RecyclebinModel } = await import("../../models/recyclebin.model.js");
const FILE = "f".repeat(24);
const UP = `up_${FILE}`;
let binEntry: Record<string, any> | null = null;
let binCleared = false;
(RecyclebinModel as any).create = async (doc: Record<string, unknown>) => {
  binEntry = doc;
  return doc;
};
(RecyclebinModel as any).deleteMany = async () => {
  binCleared = true;
  return { deletedCount: 1 };
};
const updates: { filter: any; update: any }[] = [];
(MediaFileModel as any).findOne = () => ({ select: () => ({ lean: async () => ({ name: "photo.png", kind: "image", size: 2048 }) }) });
(MediaFileModel as any).updateOne = async (filter: unknown, update: unknown) => {
  updates.push({ filter, update });
  return { modifiedCount: 1 };
};
const soft = svc({});
const moved = await soft.service.remove(ACC, UP, { userId: "2".repeat(24) });
assert(moved.permanent === false && updates[0]?.update?.$set?.deletedAt instanceof Date, "Delete hides the file (deletedAt) instead of removing it");
assert(!soft.sent.some((c) => c.name === "DeleteObjectCommand"), "…the stored file is kept");
const bin = binEntry as Record<string, any> | null;
const days = bin ? Math.round((bin.expiresAt.getTime() - Date.now()) / 86_400_000) : 0;
assert(bin?.moduleName === "media" && bin?.data?.fileId === UP && bin?.data?.name === "photo.png" && days === 30, "…and a recycle bin entry is kept for 30 days");
(MediaFileModel as any).updateOne = async () => ({ modifiedCount: 0 });
await rejects(() => soft.service.remove(ACC, UP), "MEDIA_NOT_FOUND", "deleting a file already in the bin → 404");

(MediaFileModel as any).updateOne = async (filter: unknown, update: unknown) => {
  updates.push({ filter, update });
  return { modifiedCount: 1 };
};
assert((await soft.service.restore(ACC, UP)) === true && updates.at(-1)?.update?.$unset?.deletedAt === 1, "restore brings it back");

const hard = svc({});
(MediaFileModel as any).findOneAndDelete = () => ({ lean: async () => ({ key, size: 2048 }) });
const gone = await hard.service.remove(ACC, UP, { permanent: true });
assert(gone.permanent && gone.bytes === 2048 && hard.sent.some((c) => c.name === "DeleteObjectCommand" && c.input.Key === key), "Delete forever removes the stored file");
assert(binCleared, "…and its recycle bin entry");
(MediaFileModel as any).findOneAndDelete = () => ({ lean: async () => null });
await rejects(() => hard.service.remove(ACC, UP, { permanent: true }), "MEDIA_NOT_FOUND", "a file of another workspace → 404");
await rejects(() => hard.service.remove(ACC, "nonsense"), "MEDIA_NOT_FOUND", "bad id → 404");
const otherKey = Buffer.from(`email-attachments/${"9".repeat(24)}/a.pdf`).toString("base64url");
await rejects(() => hard.service.remove(ACC, `em_${ID}_${otherKey}`), "MEDIA_NOT_FOUND", "another workspace's attachment key → 404");
const ownKey = `email-attachments/${ACC}/k/a.pdf`;
(EmailActivity as any).findOne = () => ({ select: () => ({ lean: async () => ({ status: "queued", attachments: [{ key: ownKey, name: "a.pdf", size: 10 }] }) }) });
await rejects(() => hard.service.remove(ACC, `em_${ID}_${Buffer.from(ownKey).toString("base64url")}`), "MEDIA_EMAIL_PENDING", "attachments of emails not sent yet are kept");

console.log("30-day sweep");
const sweep = svc({});
(MediaFileModel as any).find = () => ({ select: () => ({ limit: () => ({ lean: async () => [{ _id: FILE }] }) }) });
const { MessageModel } = await import("../../models/messages.model.js");
(MessageModel as any).find = () => ({ select: () => ({ limit: () => ({ lean: async () => [] }) }) });
(EmailActivity as any).find = () => ({ select: () => ({ limit: () => ({ lean: async () => [] }) }) });
(MediaFileModel as any).findOneAndDelete = () => ({ lean: async () => ({ key, size: 2048 }) });
assert((await sweep.service.sweepExpired(ACC)) === 1 && sweep.sent.some((c) => c.name === "DeleteObjectCommand"), "files in the bin over 30 days are deleted for good");
assert((await sweep.service.sweepExpired(ACC)) === 0, "the sweep runs at most once an hour per workspace");

console.log("media checks passed");
process.exit(0);
