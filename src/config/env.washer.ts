// Env washer: cleans process.env right after dotenv loads it, then checks it once at boot.
//
// 1. washEnv()   — trims stray spaces around keys/values and strips one pair of wrapping
//                  quotes, so `MAX_ATTEMPTS = 5` or `KEY="abc" ` behave like `KEY=abc`.
// 2. reportEnv() — fails fast with ONE readable list when a variable the server cannot run
//                  without is missing, and only warns when an optional feature is off.
//                  Never prints values.
//
// Do not import config/index.ts or the logger here: this runs before they exist.

/** `unless`: another variable that also turns the feature on (then `keys` are not needed). */
type TEnvGroup = { feature: string; keys: string[]; unless?: string };

/** The server cannot start without these. */
const REQUIRED: TEnvGroup[] = [
  { feature: "Database", keys: ["DATABASE_URL"] },
  { feature: "Auth tokens", keys: ["JWT_SECRET"] },
];

/** Login/registration work without these, but something is degraded. */
const RECOMMENDED: TEnvGroup[] = [
  { feature: "Redis (OTP codes, rate limits, queues)", keys: ["REDIS_HOST", "REDIS_PORT"] },
  { feature: "Google sign-in", keys: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_CALLBACK_URL"] },
  { feature: "Google sign-in redirect back to the app", keys: ["FRONT_END_CALLBACK_URL"] },
  { feature: "CORS allow-list", keys: ["CORS_ORIGINS"] },
  { feature: "Kyra admin dashboard sign-in (required in production)", keys: ["ADMIN_JWT_SECRET", "ADMIN_FRONTEND_URL"] },
];

/** Feature switches: missing keys only turn that feature off. */
const OPTIONAL: TEnvGroup[] = [
  { feature: "Payments (Razorpay)", keys: ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"] },
  {
    feature: "Push notifications (Firebase)",
    keys: ["FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY"],
    unless: "FIREBASE_SERVICE_ACCOUNT_PATH",
  },
  { feature: "SMS (Twilio)", keys: ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_PHONE_NUMBER"] },
  { feature: "WhatsApp / Meta", keys: ["META_APP_ID", "META_APP_SECRET"] },
  { feature: "File uploads (S3)", keys: ["AWS_ACCESS_KEY_ID", "AWS_S3_BUCKET", "AWS_REGION"] },
  { feature: "Postal code lookup outside India (Google Geocoding)", keys: ["GOOGLE_MAPS_API_KEY"] },
];

/** Path part of a Mongo URL (the database name), without credentials or options. */
const databaseNameOf = (url: string): string => {
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]*)/.exec(url.trim());
  return match ? decodeURIComponent(match[1]) : "";
};

const missing = (keys: string[]) => keys.filter((key) => !process.env[key]);

const unquote = (value: string) => {
  const v = value.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1);
  }
  return v;
};

export function washEnv(): void {
  for (const rawKey of Object.keys(process.env)) {
    const value = process.env[rawKey];
    if (value === undefined) continue;
    const key = rawKey.trim();
    const clean = unquote(value);
    if (key !== rawKey) {
      delete process.env[rawKey];
      if (process.env[key] === undefined) process.env[key] = clean;
    } else if (clean !== value) {
      process.env[key] = clean;
    }
  }
}

let reported = false;

export function reportEnv(): void {
  if (reported) return;
  reported = true;

  const required = REQUIRED.map((g) => ({ ...g, missing: missing(g.keys) })).filter((g) => g.missing.length);
  if (required.length) {
    const lines = required.map((g) => `  - ${g.feature}: ${g.missing.join(", ")}`).join("\n");
    console.error(
      `\n[env] Cannot start: required variables are missing.\n${lines}\n` +
        `[env] Add them to .env (or .env.${process.env.NODE_ENV || "development"}). See .env.example.\n`,
    );
    process.exit(1);
  }

  // Mongo database names cannot contain "/". `mongodb+srv://host/KyraCRM/kyra_prod` makes
  // EVERY query fail with "Invalid namespace" while the connection itself looks fine.
  const dbName = databaseNameOf(process.env.DATABASE_URL || "");
  if (dbName && dbName.includes("/")) {
    console.error(
      `\n[env] Cannot start: DATABASE_URL database name "${dbName}" contains "/".\n` +
        `[env] Use a single name after the host, e.g. mongodb+srv://<user>:<pass>@<host>/kyra_dev?retryWrites=true\n`,
    );
    process.exit(1);
  }
  if (dbName && /prod/i.test(dbName) && (process.env.NODE_ENV || "development") !== "production") {
    console.warn(`[env] WARNING: NODE_ENV is not production but DATABASE_URL points at "${dbName}".`);
  }

  const warn = (title: string, groups: TEnvGroup[]) => {
    const off = groups
      .filter((g) => !(g.unless && process.env[g.unless]))
      .map((g) => ({ ...g, missing: missing(g.keys) }))
      .filter((g) => g.missing.length);
    if (!off.length) return;
    console.warn(`[env] ${title}`);
    for (const g of off) console.warn(`  - ${g.feature}: ${g.missing.join(", ")}`);
  };

  warn("Recommended variables missing (server runs, feature degraded):", RECOMMENDED);
  warn("Optional features turned off (variables not set):", OPTIONAL);
}
