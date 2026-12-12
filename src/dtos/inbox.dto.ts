import { Types } from "mongoose";
import { z } from "zod";

import { HttpError } from "../utils/http.error.js";
import { escapeRegex } from "./lead-list.dto.js";

/**
 * Inbox (Figma "N6 Inbox"): query rules and the pure helpers behind the list, kept apart
 * from Mongo so `npm run test:inbox` can check them.
 */

export const INBOX_VIEWS = ["all", "unassigned", "mine", "unread"] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];

export const INBOX_PLATFORMS = ["whatsapp", "chatbot", "instagram", "messenger", "telegram", "email"] as const;
export type InboxPlatform = (typeof INBOX_PLATFORMS)[number];

const bad = (message: string) => HttpError.badRequest(message, undefined, "INBOX_INVALID");

const listSchema = z.object({
  platform: z.enum([...INBOX_PLATFORMS, "all"]).default("all"),
  view: z.enum(INBOX_VIEWS).default("all"),
  search: z.string().trim().max(200).default(""),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type InboxListQuery = z.infer<typeof listSchema>;

export function parseInboxListQuery(raw: unknown): InboxListQuery {
  const parsed = listSchema.safeParse(raw ?? {});
  if (!parsed.success) throw bad("Check the inbox filters and try again.");
  return { ...parsed.data, search: parsed.data.search.slice(0, 100) };
}

const messagesSchema = z.object({
  before: z
    .string()
    .datetime({ offset: true })
    .optional()
    .transform((value) => (value ? new Date(value) : undefined)),
  limit: z.coerce.number().int().min(1).max(100).default(40),
});
export type InboxMessagesQuery = z.infer<typeof messagesSchema>;

export function parseInboxMessagesQuery(raw: unknown): InboxMessagesQuery {
  const parsed = messagesSchema.safeParse(raw ?? {});
  if (!parsed.success) throw bad("Couldn't load older messages.");
  return parsed.data;
}

const noteSchema = z.object({ text: z.string().trim().min(1, "Write a note first.").max(2000, "Notes can be up to 2,000 characters.") });

export function parseInboxNote(raw: unknown) {
  const parsed = noteSchema.safeParse(raw ?? {});
  if (!parsed.success) throw bad(parsed.error.issues[0]?.message || "Write a note first.");
  return parsed.data;
}

const updateSchema = z
  .object({
    status: z.string().trim().min(1).max(40).optional(),
    // A teammate's user id, or null to unassign.
    assigneeId: z
      .string()
      .refine((id) => Types.ObjectId.isValid(id), "Pick a teammate.")
      .nullable()
      .optional(),
    isBlocked: z.boolean().optional(),
  })
  .refine((body) => body.status !== undefined || body.assigneeId !== undefined || body.isBlocked !== undefined, "Nothing to change.");
export type InboxUpdate = z.infer<typeof updateSchema>;

export function parseInboxUpdate(raw: unknown): InboxUpdate {
  const parsed = updateSchema.safeParse(raw ?? {});
  if (!parsed.success) throw bad(parsed.error.issues[0]?.message || "Nothing to change.");
  return parsed.data;
}

/** The Mongo filter for a list view. `platform` is left out when counting per channel. */
export function buildInboxFilter(args: {
  accountId: string;
  userId?: string | null;
  view: InboxView;
  platform?: InboxPlatform | "all";
}): Record<string, unknown> {
  const filter: Record<string, unknown> = { accountId: new Types.ObjectId(args.accountId), isDeleted: false };
  if (args.platform && args.platform !== "all") filter.platform = args.platform;
  switch (args.view) {
    case "unassigned":
      filter.$or = [{ "metadata.liveChat.assigneeId": { $exists: false } }, { "metadata.liveChat.assigneeId": { $in: [null, ""] } }];
      break;
    case "mine":
      filter["metadata.liveChat.assigneeId"] = String(args.userId ?? "__nobody__");
      break;
    case "unread":
      filter.unreadCount = { $gt: 0 };
      break;
  }
  return filter;
}

/** Case-insensitive "contains" match for the search box (escaped: no regex tricks). */
export const searchRegex = (search: string) => new RegExp(escapeRegex(search.slice(0, 100)), "i");

/**
 * WhatsApp's 24-hour customer window: free-form replies only while it is open.
 * "expiring" in the last 2 hours, so the list can warn. Other channels have no window.
 */
export function replyWindow(platform: string, expiresAt: Date | string | null | undefined, now = new Date()) {
  if (platform !== "whatsapp") return { state: "none" as const, msLeft: null };
  if (!expiresAt) return { state: "expired" as const, msLeft: 0 };
  const msLeft = new Date(expiresAt).getTime() - now.getTime();
  if (Number.isNaN(msLeft) || msLeft <= 0) return { state: "expired" as const, msLeft: 0 };
  return { state: msLeft <= 2 * 3600_000 ? ("expiring" as const) : ("open" as const), msLeft };
}

/** "Ananya Rao" from a profile, else the email, else "Teammate". */
export const displayName = (first?: string | null, last?: string | null, email?: string | null) =>
  [first, last].filter(Boolean).join(" ").trim() || String(email || "").trim() || "Teammate";

/** "…the pricing for Growth plan…": the matched words with a little context. */
export function snippet(text: string, search: string, radius = 40) {
  const at = text.toLowerCase().indexOf(search.toLowerCase());
  if (at < 0) return text.slice(0, radius * 2);
  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, at + search.length + radius);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}
