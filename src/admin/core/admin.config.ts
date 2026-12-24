import crypto from "crypto";

import { ENV } from "../../constants/env.constants.js";

// Settings for the Kyra admin dashboard API. Every key is optional in development; in production
// ADMIN_JWT_SECRET must be set (sign-in answers 503 without it). See .env.example.

const env = (key: string) => String(process.env[key] ?? "").trim();
const int = (key: string, fallback: number, min: number, max: number) => {
  const value = Number(env(key));
  return Number.isFinite(value) && value >= min && value <= max ? Math.round(value) : fallback;
};

const isProduction = () => (ENV.APP.NODE_ENV || "").toLowerCase() === "production";

export const adminConfig = {
  /**
   * Signs admin session tokens. Separate from JWT_SECRET, so a client's token can never open
   * the admin API and admin sessions can be revoked on their own. In development only, a key
   * derived from JWT_SECRET is used when it is unset.
   */
  get jwtSecret(): string | null {
    const own = env("ADMIN_JWT_SECRET");
    if (own) return own;
    if (isProduction() || !ENV.AUTH.JWT_SECRET) return null;
    return crypto.createHmac("sha256", ENV.AUTH.JWT_SECRET).update("kyra-admin-dev").digest("hex");
  },
  get jwtExpiresIn(): string {
    return /^\d+[smhd]$/.test(env("ADMIN_JWT_EXPIRES_IN")) ? env("ADMIN_JWT_EXPIRES_IN") : "12h";
  },
  /** Where the admin dashboard runs; invite and reset links open here. */
  get frontendUrl(): string {
    return (env("ADMIN_FRONTEND_URL") || "http://localhost:5174").replace(/\/+$/, "");
  },
  /** Only these email domains can hold an admin account (Kyra team only). */
  get allowedEmailDomains(): string[] {
    return (env("ADMIN_ALLOWED_EMAIL_DOMAINS") || "kyraitsolutions.com")
      .split(",")
      .map((domain) => domain.trim().toLowerCase().replace(/^@/, ""))
      .filter(Boolean);
  },
  get loginMaxFailures(): number {
    return int("ADMIN_LOGIN_MAX_FAILURES", 5, 1, 50);
  },
  get loginFailureWindowSeconds(): number {
    return int("ADMIN_LOGIN_WINDOW_SECONDS", 15 * 60, 60, 24 * 3600);
  },
  get inviteTtlHours(): number {
    return int("ADMIN_INVITE_TTL_HOURS", 72, 1, 24 * 14);
  },
  get resetTtlMinutes(): number {
    return int("ADMIN_RESET_TTL_MINUTES", 30, 5, 24 * 60);
  },
};

export const isAllowedAdminEmail = (email: string) => {
  const domain = String(email).trim().toLowerCase().split("@")[1] || "";
  return adminConfig.allowedEmailDomains.includes(domain);
};
