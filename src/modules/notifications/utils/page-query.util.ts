import type { Request } from "express";
import {
  NOTIFICATION_LIST_MODULES,
  type NotificationListModule,
  type NotificationPageQuery,
} from "../../../repositories/notification.repository.js";

const MAX_PAGE = 1000;
const MAX_LIMIT = 50;
const MAX_SEARCH = 100;

/** `?page=&limit=&module=&unread=1&q=` → a safe query; anything odd falls back to a default. */
export function parsePageQuery(query: Request["query"]): NotificationPageQuery | null {
  const wantsPage = ["page", "limit", "module", "unread", "q"].some((key) => query[key] !== undefined);
  if (!wantsPage) return null;
  const int = (value: unknown, fallback: number, max: number) => {
    const parsed = Number.parseInt(String(value ?? ""), 10);
    return Number.isFinite(parsed) && parsed >= 1 ? Math.min(parsed, max) : fallback;
  };
  const module = String(query.module || "");
  const search = String(query.q || "").trim().slice(0, MAX_SEARCH);
  return {
    page: int(query.page, 1, MAX_PAGE),
    limit: int(query.limit, 20, MAX_LIMIT),
    module: (NOTIFICATION_LIST_MODULES as readonly string[]).includes(module) ? (module as NotificationListModule) : undefined,
    unreadOnly: query.unread === "1" || query.unread === "true",
    search: search || undefined,
  };
}

