import ffmpeg from "fluent-ffmpeg";
import ffmpegStaticPath from "ffmpeg-static";
import { randomUUID } from "crypto";
import { existsSync } from "fs";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { HttpError } from "../../../../utils/http.error.js";
import logger from "../../../../utils/logger.js";

/**
 * Turns browser recordings (wav / webm) into OGG Opus, the voice-note format WhatsApp accepts.
 *
 * ffmpeg comes from `ffmpeg-static`, whose binary is downloaded by its install script. If that
 * download was skipped or failed (offline install, `--ignore-scripts`, a copied node_modules),
 * fall back to an `ffmpeg` on PATH or FFMPEG_PATH, and if there is none, fail with a clear
 * message instead of "spawn … ENOENT".
 */
const resolveFfmpegPath = (): string | null => {
  const candidates = [process.env.FFMPEG_PATH, ffmpegStaticPath as unknown as string | null];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  // Let fluent-ffmpeg look for "ffmpeg" on PATH.
  return null;
};

const ffmpegPath = resolveFfmpegPath();
if (ffmpegPath) {
  ffmpeg.setFfmpegPath(ffmpegPath);
} else {
  logger.warn(
    "ffmpeg binary not found (ffmpeg-static download missing and FFMPEG_PATH unset). Voice notes need ffmpeg on PATH; run `node node_modules/ffmpeg-static/install.js` to fetch it.",
  );
}

const EXTENSION_BY_MIME: Record<string, string> = {
  "audio/webm": "webm",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/x-pn-wav": "wav",
};

const isMissingBinary = (error: unknown) => {
  const err = error as { code?: string; message?: string };
  return err?.code === "ENOENT" || /ENOENT|Cannot find ffmpeg/i.test(err?.message || "");
};

export class AudioConverterService {
  async convertWavToOgg(file: Express.Multer.File): Promise<Express.Multer.File> {
    if (!file?.buffer?.length) {
      throw HttpError.badRequest("The voice note is empty. Record it again and resend.", undefined, "AUDIO_EMPTY");
    }

    const id = randomUUID();
    const extension = EXTENSION_BY_MIME[file.mimetype] ?? "bin";
    const inputPath = path.join(os.tmpdir(), `kyra-${id}.${extension}`);
    const outputPath = path.join(os.tmpdir(), `kyra-${id}.ogg`);

    try {
      await fs.writeFile(inputPath, file.buffer);

      await new Promise<void>((resolve, reject) => {
        ffmpeg(inputPath)
          .audioCodec("libopus")
          .format("ogg")
          .on("end", () => resolve())
          .on("error", reject)
          .save(outputPath);
      });

      const buffer = await fs.readFile(outputPath);
      if (!buffer.length) {
        throw new Error("ffmpeg produced an empty file");
      }

      return {
        ...file,
        originalname: (file.originalname || "voice-note").replace(/\.\w+$/, "") + ".ogg",
        mimetype: "audio/ogg",
        buffer,
        size: buffer.length,
      };
    } catch (error) {
      if (error instanceof HttpError) throw error;

      logger.error("Voice note conversion failed", {
        message: (error as Error)?.message,
        mimetype: file.mimetype,
        size: file.size,
      });

      if (isMissingBinary(error)) {
        throw new HttpError(
          503,
          "Voice notes can't be sent right now: the audio converter isn't installed on the server. Ask your admin to reinstall it, or attach an audio file instead.",
          undefined,
          "AUDIO_CONVERTER_UNAVAILABLE",
        );
      }

      throw HttpError.badRequest(
        "This recording couldn't be converted for WhatsApp. Record it again, or attach an MP3, M4A, AAC or OGG file.",
        undefined,
        "AUDIO_CONVERSION_FAILED",
      );
    } finally {
      await fs.unlink(inputPath).catch(() => {});
      await fs.unlink(outputPath).catch(() => {});
    }
  }
}

export const audioConverterService = new AudioConverterService();
