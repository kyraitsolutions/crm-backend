import crypto from "crypto";

import type { TUser } from "../types/index.js";
import { JwtUtil } from "./jwt.util.js";

/** First 16 hex of sha256(password hash): a reset token stops working once the password changes. */
export const passwordFingerprint = (user: Pick<TUser, "password">) =>
  crypto.createHash("sha256").update(String(user.password ?? "")).digest("hex").slice(0, 16);

/** One-time "set / reset your password" token, opened at FRONTEND_URL/reset-password#token=… */
export const issueResetToken = (user: Pick<TUser, "email" | "password">, ttl: `${number}m`) =>
  JwtUtil.shortLivedToken({ email: user.email, purpose: "password_reset", pwv: passwordFingerprint(user) }, ttl);
