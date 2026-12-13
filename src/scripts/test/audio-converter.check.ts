/**
 * Voice-note conversion smoke check: a browser-style webm recording → OGG Opus, and a broken
 * file → a readable 400 instead of a raw ffmpeg error.
 *   npx tsx src/scripts/test/audio-converter.check.ts
 */
import ffmpeg from "fluent-ffmpeg";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { audioConverterService } from "../../modules/whatsapp/messages/services/audio-converter.service.js";
import { HttpError } from "../../utils/http.error.js";

const fileOf = (buffer: Buffer, mimetype: string, originalname: string) =>
  ({ buffer, mimetype, originalname, size: buffer.length, fieldname: "file", encoding: "7bit" }) as Express.Multer.File;

async function makeWebm(): Promise<Buffer> {
  const out = path.join(os.tmpdir(), `kyra-check-${Date.now()}.webm`);
  await new Promise<void>((resolve, reject) =>
    ffmpeg()
      .input("sine=frequency=440:duration=1")
      .inputFormat("lavfi")
      .audioCodec("libopus")
      .format("webm")
      .on("end", () => resolve())
      .on("error", reject)
      .save(out),
  );
  const buffer = await fs.readFile(out);
  await fs.unlink(out).catch(() => {});
  return buffer;
}

const webm = await makeWebm();
const converted = await audioConverterService.convertWavToOgg(fileOf(webm, "audio/webm", "voice.webm"));
if (converted.mimetype !== "audio/ogg" || !converted.size || converted.buffer.subarray(0, 4).toString() !== "OggS") {
  throw new Error("webm → ogg conversion produced an unexpected file");
}
if (converted.originalname !== "voice.ogg") throw new Error(`bad name ${converted.originalname}`);
console.log(`ok  webm → ogg (${webm.length} → ${converted.size} bytes)`);

try {
  await audioConverterService.convertWavToOgg(fileOf(Buffer.from("not audio"), "audio/wav", "broken.wav"));
  throw new Error("a broken recording should fail");
} catch (error) {
  if (!(error instanceof HttpError) || error.statusCode !== 400 || error.code !== "AUDIO_CONVERSION_FAILED") throw error;
  console.log(`ok  broken file → 400 "${error.message}"`);
}

try {
  await audioConverterService.convertWavToOgg(fileOf(Buffer.alloc(0), "audio/webm", "empty.webm"));
  throw new Error("an empty recording should fail");
} catch (error) {
  if (!(error instanceof HttpError) || error.code !== "AUDIO_EMPTY") throw error;
  console.log(`ok  empty file → 400 "${error.message}"`);
}
