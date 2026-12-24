import redisClient from "../../config/redis.js";
import { HttpError } from "../../utils/http.error.js";
import logger from "../../utils/logger.js";

// Brute-force guards for admin sign-in and password links. Fails open (Redis down = no limit),
// like client sign-in, so an outage doesn't lock the team out; bcrypt still slows guessing.

const REDIS_TIMEOUT_MS = 1500;

async function safe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    // The shared client queues commands while Redis is unreachable (maxRetriesPerRequest: null),
    // so without a timeout an outage would hang admin sign-in instead of failing open.
    return await Promise.race([
      fn(),
      new Promise<T>((_, reject) => setTimeout(() => reject(new Error("Redis timed out")), REDIS_TIMEOUT_MS).unref()),
    ]);
  } catch (error) {
    logger.warn("Redis unavailable on admin auth path; continuing", { error: (error as Error)?.message });
    return fallback;
  }
}

export async function assertUnderLimit(key: string, max: number, message: string) {
  const count = Number(await safe(() => redisClient.get(key), 0));
  if (count >= max) throw HttpError.tooManyRequests(message, undefined, "ADMIN_RATE_LIMITED");
}

export const recordHit = (key: string, windowSeconds: number) => safe(() => redisClient.incrementRateLimit(key, windowSeconds * 1000), 0);

export const clearHits = (key: string) => safe(() => redisClient.del(key), undefined);
