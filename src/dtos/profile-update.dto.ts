import { z } from "zod";

import { HttpError } from "../utils/http.error.js";
import { parsePhoneInput } from "../utils/phone.util.js";

// POST /api/auth/profile/update: a partial update. Only the fields sent are changed, so the
// settings form (name, phone, time zone, photo) no longer blanks the saved address, and the
// older form that sends everything keeps working the same way.

const ADDRESS_KEYS = ["city", "state", "country", "pincode", "addressLine1", "addressLine2"] as const;

const text = (max: number) => z.string().trim().max(max, `Keep this under ${max} characters.`);

const isTimeZone = (value: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

const profileUpdateSchema = z.object({
  firstName: text(60).min(1, "Enter your first name.").optional(),
  lastName: text(60).optional(),
  jobTitle: text(80).optional(),
  // "" clears it.
  timeZone: z
    .string()
    .trim()
    .max(64)
    .refine((value) => value === "" || isTimeZone(value), "Choose a time zone from the list.")
    .optional(),
  // The photo URL from the media upload; "" or null removes the photo.
  avatar: z
    .union([z.literal(""), z.null(), z
        .string()
        .trim()
        .max(2048)
        .refine((value) => /^https?:\/\//i.test(value) && URL.canParse(value), "The photo link isn't valid.")])
    .optional(),
  city: text(120).optional(),
  state: text(120).optional(),
  country: text(120).optional(),
  pincode: text(20).optional(),
  addressLine1: text(200).optional(),
  addressLine2: text(200).optional(),
});

/** The `$set` for the profile: only what the request carries (address as dotted paths). */
export const buildProfileUpdate = (body: unknown): Record<string, unknown> => {
  const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const parsed = profileUpdateSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw HttpError.badRequest(issue?.message || "Check the highlighted fields.", { field: issue?.path?.join(".") }, "INVALID_PROFILE");
  }
  const data = parsed.data;
  const set: Record<string, unknown> = {};

  if (data.firstName !== undefined) set.firstName = data.firstName;
  if (data.lastName !== undefined) set.lastName = data.lastName;
  if (data.jobTitle !== undefined) set.jobTitle = data.jobTitle;
  if (data.timeZone !== undefined) set.timeZone = data.timeZone;
  if (data.avatar !== undefined) set.profilePicture = data.avatar || "";
  // Checked for its country and stored as E.164 (400 INVALID_PHONE otherwise); "" clears it.
  if ("phone" in raw) set.phone = parsePhoneInput(raw.phone) ?? "";
  for (const key of ADDRESS_KEYS) {
    if (data[key] !== undefined) set[`address.${key}`] = data[key];
  }
  return set;
};
