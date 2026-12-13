import { Types } from "mongoose";
import { z } from "zod";

import { HttpError } from "../utils/http.error.js";

/**
 * Follow-ups: dated reminders on a lead or a chat (stored as Tasks). One lead and its
 * WhatsApp chat share follow-ups, so a reminder set in the inbox shows on the lead too.
 */

export const FOLLOW_UP_ENTITIES = ["lead", "conversation"] as const;
export type FollowUpEntity = (typeof FOLLOW_UP_ENTITIES)[number];

const bad = (message: string) => HttpError.badRequest(message, undefined, "FOLLOW_UP_INVALID");

const objectId = z.string().refine((id) => Types.ObjectId.isValid(id), "Pick a teammate.");
const when = z
  .string()
  .datetime({ offset: true, message: "Pick a date and time." })
  .transform((v) => new Date(v));

const createSchema = z.object({
  title: z.string().trim().max(200, "Keep it under 200 characters.").default(""),
  dueAt: when,
  assigneeId: objectId.nullable().optional(),
});
export type FollowUpCreate = z.infer<typeof createSchema>;

export function parseFollowUpCreate(raw: unknown, now = new Date()): FollowUpCreate {
  const parsed = createSchema.safeParse(raw ?? {});
  if (!parsed.success) throw bad(parsed.error.issues[0]?.message || "Pick a date and time.");
  // A minute of slack for clocks; nothing set in the past.
  if (parsed.data.dueAt.getTime() < now.getTime() - 60_000) throw bad("Pick a time in the future.");
  if (parsed.data.dueAt.getTime() > now.getTime() + 366 * 86_400_000) throw bad("Pick a date within a year.");
  return parsed.data;
}

const updateSchema = z
  .object({
    title: z.string().trim().max(200).optional(),
    dueAt: when.optional(),
    done: z.boolean().optional(),
    assigneeId: objectId.nullable().optional(),
  })
  .refine((b) => b.title !== undefined || b.dueAt !== undefined || b.done !== undefined || b.assigneeId !== undefined, "Nothing to change.");
export type FollowUpUpdate = z.infer<typeof updateSchema>;

export function parseFollowUpUpdate(raw: unknown): FollowUpUpdate {
  const parsed = updateSchema.safeParse(raw ?? {});
  if (!parsed.success) throw bad(parsed.error.issues[0]?.message || "Nothing to change.");
  return parsed.data;
}

/** Last 10 digits of a phone, as a regex that ignores spaces, dashes and the country code. */
export function phoneTailRegex(phone?: string | null): RegExp | null {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 8) return null;
  const tail = digits.slice(-10);
  return new RegExp(`${tail.split("").join("\\D*")}\\D*$`);
}

/** Open first (soonest due), then done (latest first). */
export function sortFollowUps<T extends { done: boolean; dueAt: Date | string | null; completedAt?: Date | string | null }>(items: T[]): T[] {
  const t = (v?: Date | string | null) => (v ? new Date(v).getTime() : 0);
  return [...items].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    return a.done ? t(b.completedAt) - t(a.completedAt) : (t(a.dueAt) || Infinity) - (t(b.dueAt) || Infinity);
  });
}

/** "Priya's WhatsApp chat closes in 45 min" */
export function minutesLeftLabel(expiresAt: Date, now = new Date()) {
  const minutes = Math.max(1, Math.round((expiresAt.getTime() - now.getTime()) / 60_000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60 ? `${minutes % 60}m` : ""}`.trim() : `${minutes} min`;
}
