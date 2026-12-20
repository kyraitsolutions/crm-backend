import { Types } from "mongoose";

import redisClient from "../config/redis.js";
import logger from "../utils/logger.js";

/**
 * Dashboard cache versioning.
 *
 * Each workspace has a small counter in Redis. The dashboard cache key includes that
 * counter, so bumping it makes every cached dashboard of the workspace (all ranges and
 * time zones) stale at once, without scanning for keys. Old entries expire on their own
 * (60 s TTL), so nothing is left behind.
 */

// Outlives the 60 s dashboard entries by far, so a counter that expires after a quiet day
// and restarts at 0 can never collide with a cached entry still alive.
const VERSION_TTL_SECONDS = 24 * 60 * 60;

const versionKey = (accountId: string) => `dashboard:ver:${accountId}`;

/** The workspace's current dashboard cache version (0 when none is stored or Redis is down). */
export async function getDashboardCacheVersion(accountId: string): Promise<number> {
  try {
    const value = await redisClient.getClient().get(versionKey(accountId));
    return Number(value) || 0;
  } catch {
    return 0;
  }
}

/** Accepts ObjectIds, strings and `{ $in: [...] }` filters; returns valid ids as strings. */
export function accountIdsFrom(value: unknown): string[] {
  if (value == null) return [];
  if (Array.isArray(value)) return value.flatMap(accountIdsFrom);
  if (typeof value === "object" && !(value instanceof Types.ObjectId)) {
    const inList = (value as { $in?: unknown; $eq?: unknown }).$in ?? (value as { $eq?: unknown }).$eq;
    return inList === undefined ? [] : accountIdsFrom(inList);
  }
  const id = String(value);
  return Types.ObjectId.isValid(id) ? [id] : [];
}

/**
 * Marks the dashboards of these workspaces as stale. Fire-and-forget: a Redis outage
 * must never fail a lead write, it only means the dashboard refreshes on its 60 s TTL.
 */
export function invalidateDashboardCache(accountIds: Iterable<string>): void {
  const ids = [...new Set(accountIds)].filter(Boolean);
  if (!ids.length) return;
  try {
    const pipeline = redisClient.getClient().pipeline();
    for (const id of ids) {
      pipeline.incr(versionKey(id));
      pipeline.expire(versionKey(id), VERSION_TTL_SECONDS);
    }
    pipeline.exec().catch((error: unknown) => {
      logger.warn("Dashboard cache invalidation failed", { error: (error as Error)?.message });
    });
  } catch (error) {
    logger.warn("Dashboard cache invalidation failed", { error: (error as Error)?.message });
  }
}
