import crypto from "crypto";
import jwt from "jsonwebtoken";

import { HttpError } from "../../utils/http.error.js";
import { adminConfig } from "./admin.config.js";

// Admin session tokens and password-reset links.
// Sessions: a JWT with its own secret and audience, so a client CRM token can never open the
// admin API. `tv` (token version) is bumped on password change, role change, disable and "sign
// out everywhere", which ends every older session.
// Reset links: 32 random bytes; only the SHA-256 is stored, so a database leak can't be turned
// into working links.

const AUDIENCE = "kyra-admin";
const ISSUER = "kyra-crm";

export type AdminTokenPayload = { sub: string; tv: number; typ: "admin" };

const secretOrFail = () => {
  const secret = adminConfig.jwtSecret;
  if (!secret) {
    throw new HttpError(503, "Admin sign-in is not set up on this server (ADMIN_JWT_SECRET).", undefined, "ADMIN_NOT_CONFIGURED");
  }
  return secret;
};

/** remember: "Remember me" was ticked, so the session lasts ADMIN_REMEMBER_DAYS. */
export function signAdminToken(adminId: string, tokenVersion: number, remember = false): string {
  const payload: AdminTokenPayload = { sub: adminId, tv: tokenVersion, typ: "admin" };
  return jwt.sign(payload, secretOrFail(), {
    expiresIn: (remember ? `${adminConfig.rememberDays}d` : adminConfig.jwtExpiresIn) as jwt.SignOptions["expiresIn"],
    audience: AUDIENCE,
    issuer: ISSUER,
    algorithm: "HS256",
  });
}

export function verifyAdminToken(token: string): AdminTokenPayload | null {
  try {
    const payload = jwt.verify(token, secretOrFail(), { audience: AUDIENCE, issuer: ISSUER, algorithms: ["HS256"] }) as Partial<AdminTokenPayload>;
    if (payload?.typ !== "admin" || typeof payload.sub !== "string") return null;
    return { sub: payload.sub, tv: Number(payload.tv ?? 0), typ: "admin" };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    return null;
  }
}

export const newOneTimeToken = () => crypto.randomBytes(32).toString("base64url");
export const hashOneTimeToken = (token: string) => crypto.createHash("sha256").update(String(token)).digest("hex");
