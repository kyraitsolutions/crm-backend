// Password recovery checks with in-memory Redis and a fake user repository (no DB, no email sent).
// Run: npm run test:password-reset
process.env.FRONTEND_URL = "https://app.kyra.test/";
// Never touches a database; a dummy URL keeps the env check happy without reading .env's.
process.env.DATABASE_URL = "mongodb://127.0.0.1:1/kyra_check";

await import("../../container.js"); // same load order as the app (avoids a circular import)
const { default: redisClient } = await import("../../config/redis.js");
const { UserService } = await import("../../services/user.service.js");
const { JwtUtil, PasswordUtil } = await import("../../utils/index.js");
const jwt = (await import("jsonwebtoken")).default;
const { ENV } = await import("../../constants/env.constants.js");

const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(`FAIL: ${message}`);
  console.log(`  ok  ${message}`);
};
const rejects = async (fn: () => Promise<unknown>, code: string, message: string) => {
  try {
    await fn();
  } catch (error) {
    const got = (error as { code?: string; errorCode?: string })?.code ?? (error as any)?.errorCode;
    assert(got === code, `${message} (got ${got ?? (error as Error).message})`);
    return;
  }
  throw new Error(`FAIL: ${message} (no error)`);
};

// ── In-memory Redis ──────────────────────────────────────────────────────────
const store = new Map<string, unknown>();
Object.assign(redisClient, {
  set: async (k: string, v: unknown) => void store.set(k, v),
  get: async (k: string) => (store.has(k) ? store.get(k) : null),
  del: async (k: string) => void store.delete(k),
  incrementRateLimit: async (k: string) => {
    const n = Number(store.get(k) ?? 0) + 1;
    store.set(k, n);
    return n;
  },
});

// ── Fake user + repositories ────────────────────────────────────────────────
const user: any = {
  id: "u1",
  email: "priya@aarohi.in",
  password: await PasswordUtil.hash("OldPass#123"),
};
const emails: { email: string; otp: string; resetUrl?: string }[] = [];
const userRepository: any = {
  findByEmail: async (email: string) =>
    email.trim().toLowerCase() === user.email ? { ...user } : null,
  update: async (_id: string, patch: any) => Object.assign(user, patch),
};
const emailService: any = {
  queueOTPEmail: async (email: string, otp: string, resetUrl?: string) =>
    void emails.push({ email, otp, resetUrl }),
};
const service = new UserService(userRepository, {} as any, {} as any, emailService);

console.log("password reset checks");

// Unknown email: same reply, nothing sent.
assert(JSON.stringify(await service.forgotPassword("nobody@x.io")) === "{}", "unknown email → same empty reply");
assert(emails.length === 0, "unknown email → no email queued");
await rejects(() => service.forgotPassword("not-an-email"), "INVALID_EMAIL", "bad email → INVALID_EMAIL");

// Known email (mixed case): code + link in a fragment.
await service.forgotPassword("  Priya@Aarohi.in ");
assert(emails.length === 1 && emails[0].email === user.email, "known email → one email to the stored address");
const { otp, resetUrl } = emails[0];
assert(/^\d{6}$/.test(otp), "email has a 6-digit code");
assert(resetUrl?.startsWith("https://app.kyra.test/reset-password#token="), "link uses FRONTEND_URL and a #fragment");
const linkToken = decodeURIComponent(resetUrl!.split("#token=")[1]);
const decoded = jwt.decode(linkToken) as any;
assert(decoded.exp - decoded.iat === 30 * 60, "link token lives 30 minutes (TTL honoured)");
assert(decoded.purpose === "password_reset" && decoded.pwv, "link token has purpose + fingerprint");
assert(!decoded.userId, "link token is not a session token");

// Link check.
assert((await service.checkResetToken(linkToken)).email === user.email, "check accepts a fresh link");
await rejects(() => service.checkResetToken("garbage"), "RESET_LINK_INVALID", "garbage token → RESET_LINK_INVALID");
const sessionToken = JwtUtil.sign({ userId: "u1", email: user.email });
await rejects(() => service.checkResetToken(sessionToken), "RESET_LINK_INVALID", "session token can't reset a password");
const expired = jwt.sign({ email: user.email, purpose: "password_reset", pwv: decoded.pwv }, ENV.AUTH.JWT_SECRET || "default-secret", { expiresIn: -10 });
await rejects(() => service.checkResetToken(expired), "RESET_LINK_EXPIRED", "expired token → RESET_LINK_EXPIRED");

// Code path (old frontend contract): wrong code, then right code → token string.
await rejects(() => service.verifyOTP(user.email, "000000" === otp ? "111111" : "000000"), "OTP_INVALID", "wrong code → OTP_INVALID");
const codeToken = await service.verifyOTP("PRIYA@aarohi.in", otp);
assert(typeof codeToken === "string" && codeToken.split(".").length === 3, "right code (any case) → reset token string");
const codeDecoded = jwt.decode(codeToken) as any;
assert(codeDecoded.exp - codeDecoded.iat === 15 * 60, "code token lives 15 minutes");
await rejects(() => service.verifyOTP(user.email, otp), "OTP_EXPIRED", "code is single use");

// Reset: weak password refused, strong accepted, then both tokens are dead.
await rejects(() => service.resetPassword(linkToken, "short"), "WEAK_PASSWORD", "weak password → WEAK_PASSWORD");
const before = user.password;
assert((await service.resetPassword(linkToken, "NewPass#2026")).email === user.email, "strong password → updated");
assert(user.password !== before && (await PasswordUtil.compare("NewPass#2026", user.password)), "stored hash matches new password");
await rejects(() => service.resetPassword(linkToken, "Another#2026"), "RESET_LINK_USED", "link can't be reused");
await rejects(() => service.resetPassword(codeToken, "Another#2026"), "RESET_LINK_USED", "older code token dies too");

// Tokens from before this release (no fingerprint) are honoured for 15 minutes only.
const secret = ENV.AUTH.JWT_SECRET || "default-secret";
const legacyFresh = jwt.sign({ email: user.email, purpose: "password_reset" }, secret, { expiresIn: "7d" });
assert((await service.checkResetToken(legacyFresh)).email === user.email, "legacy token < 15 min → accepted");
const legacyOld = jwt.sign({ email: user.email, purpose: "password_reset", iat: Math.floor(Date.now() / 1000) - 3600 }, secret, { expiresIn: "7d" });
await rejects(() => service.checkResetToken(legacyOld), "RESET_LINK_EXPIRED", "legacy token > 15 min → expired");

// Send limit.
for (let i = 0; i < 10; i++) await service.forgotPassword(user.email).catch(() => undefined);
await rejects(() => service.forgotPassword(user.email), "OTP_RATE_LIMITED", "too many sends → OTP_RATE_LIMITED");

console.log("password reset checks passed");
process.exit(0);
