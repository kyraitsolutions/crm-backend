import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import { config } from "../config/index.js";

// Reversible encryption for secrets we must be able to show again (webhook API tokens).
// AES-256-GCM, so a changed or forged value fails to open instead of returning garbage.
// Stored as "v1.<iv>.<tag>.<data>" (base64url).

const VERSION = "v1";

const keyFor = (purpose: string) => {
  const secret = config.auth.webhookTokenSecret || config.auth.jwtSecret;
  if (!secret) throw new Error("No secret configured for encryption");
  return createHash("sha256").update(`${purpose}:${secret}`).digest();
};

export const SecretBox = {
  seal(plain: string, purpose = "webhook-token"): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", keyFor(purpose), iv);
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return [VERSION, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
  },

  /** null when it can't be opened (other key, tampered, old format). */
  open(sealed: string | undefined | null, purpose = "webhook-token"): string | null {
    if (!sealed) return null;
    const [version, iv, tag, data] = sealed.split(".");
    if (version !== VERSION || !iv || !tag || !data) return null;
    try {
      const decipher = createDecipheriv("aes-256-gcm", keyFor(purpose), Buffer.from(iv, "base64url"));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
    } catch {
      return null;
    }
  },
};
