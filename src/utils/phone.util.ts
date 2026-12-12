import { z } from "zod";

import { HttpError } from "./http.error.js";
import { loadLibPhoneNumber, type PhoneLengthProblem } from "./libphonenumber-cjs.js";

const libphonenumber = loadLibPhoneNumber();

export const normalizeEmail = (
  email?: string | null,
): string | undefined => {
  const value = String(email || "").trim().toLowerCase();
  if (!value || !value.includes("@")) {
    return undefined;
  }
  return value;
};

export const normalizePhone = (
  phone?: string | null,
): string | undefined => {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 10) {
    return undefined;
  }
  return digits;
};

/** National last-10 digits so CRM contacts match the 10-digit contact form. */
export const toStoredPhone = (
  phone?: string | null,
): string | undefined => {
  const digits = normalizePhone(phone);
  if (!digits) {
    return undefined;
  }
  return digits.slice(-10);
};

/**
 * Store CRM/WhatsApp numbers with country code (E.164).
 * A number written with "+" already has its country (the app's phone picker sends
 * E.164, e.g. Iceland "+3541234567" is 10 digits); without "+", 10 digits mean India.
 */
export const toContactPhone = (
  phone?: string | null,
): string | undefined => {
  const raw = String(phone || "").trim();
  const digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+") && digits.length >= 8 && digits.length <= 15) {
    return `+${digits}`;
  }
  if (digits.length < 10) {
    return undefined;
  }
  const withCountry = digits.length === 10 ? `91${digits}` : digits;
  return `+${withCountry}`;
};

export const toWhatsAppPhone = toContactPhone;

export const phoneMatchValues = (phone?: string | null): string[] => {
  const normalized = normalizePhone(phone);
  if (!normalized) {
    return [];
  }

  const last10 = normalized.slice(-10);
  const withIndia = last10.length === 10 ? `91${last10}` : normalized;
  return Array.from(
    new Set(
      [
        normalized,
        last10,
        withIndia,
        `+${normalized}`,
        `+${withIndia}`,
      ].filter(Boolean),
    ),
  );
};

// ─── Typed-in numbers (forms, APIs): one check for every endpoint ───────────────────
// The app sends E.164 ("+919876543210") from its country picker. Older clients (mobile
// app, old web build) may send "9876543210" or "919876543210": read as India, as before.
// Backend floor = possible for the country (right length, real country code). The web
// forms are stricter (valid number range); imports use the same floor as here.

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
const countryLabel = (country?: string) => (country ? (regionNames.of(country) ?? country) : undefined);

/** Why a typed number was refused (sent as `details.reason`). */
export type PhoneProblem = "REQUIRED" | "NOT_A_NUMBER" | "INVALID_COUNTRY" | "TOO_SHORT" | "TOO_LONG" | "INVALID";

/** Any accepted shape → E.164 (no validation beyond reading it). */
const candidates = (raw: string): string[] => {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return [];
  if (raw.startsWith("+")) return [`+${digits}`];
  if (digits.startsWith("00")) return [`+${digits.slice(2)}`]; // international prefix: 0044…
  if (digits.length === 10) return [`+91${digits}`];
  if (digits.length === 11 && digits.startsWith("0")) return [`+91${digits.slice(1)}`];
  return [`+${digits}`, `+91${digits}`];
};

export type PhoneCheck =
  | { ok: true; e164: string; country?: string }
  | { ok: false; reason: PhoneProblem; message: string; country?: string };

/** Checks one non-empty typed number. `label` names it in the message. */
export const checkPhone = (value: string, label = "phone number"): PhoneCheck => {
  const raw = value.trim();
  const options = candidates(raw);
  if (!options.length) return { ok: false, reason: "NOT_A_NUMBER", message: `Enter a valid ${label}.` };

  let firstProblem: { reason: PhoneProblem; country?: string } | undefined;
  for (const candidate of options) {
    const parsed = libphonenumber.parsePhoneNumberFromString(candidate);
    if (parsed?.isPossible()) return { ok: true, e164: parsed.format("E.164"), country: parsed.country };
    if (!firstProblem) {
      const length: PhoneLengthProblem | undefined = libphonenumber.validatePhoneNumberLength(candidate);
      const reason: PhoneProblem = length === "TOO_SHORT" || length === "TOO_LONG" || length === "INVALID_COUNTRY" || length === "NOT_A_NUMBER" ? length : "INVALID";
      firstProblem = { reason, country: parsed?.country };
    }
  }
  const { reason, country } = firstProblem ?? { reason: "INVALID" as const };
  const where = countryLabel(country);
  const message =
    reason === "TOO_SHORT"
      ? `This ${label} is too short${where ? ` for ${where}` : ""}.`
      : reason === "TOO_LONG"
        ? `This ${label} is too long${where ? ` for ${where}` : ""}.`
        : reason === "INVALID_COUNTRY"
          ? `Check the country code of this ${label}.`
          : `Enter a valid ${label}${where ? ` for ${where}` : ""}.`;
  return { ok: false, reason, message, country };
};

type TPhoneInputOptions = {
  /** Body field name, returned in `details.field` so a form can mark it. */
  field?: string;
  label?: string;
  required?: boolean;
};

/**
 * A phone field from a request body → E.164.
 * - not sent (undefined/null) → undefined (leave as is), or 400 when required;
 * - "" → "" (clear it), or 400 when required;
 * - anything else must be a possible number → E.164, else 400 INVALID_PHONE.
 */
export function parsePhoneInput(value: unknown, options: TPhoneInputOptions = {}): string | undefined {
  const { field = "phone", label = "phone number", required = false } = options;
  const fail = (reason: PhoneProblem, message: string): never => {
    throw HttpError.badRequest(message, { field, reason }, "INVALID_PHONE");
  };
  if (value === undefined || value === null) {
    return required ? fail("REQUIRED", `Enter a ${label}.`) : undefined;
  }
  if (typeof value !== "string" && typeof value !== "number") return fail("NOT_A_NUMBER", `Enter a valid ${label}.`);
  const text = String(value).trim();
  if (!text) return required ? fail("REQUIRED", `Enter a ${label}.`) : "";
  if (text.length > 40) return fail("TOO_LONG", `This ${label} is too long.`);
  const result = checkPhone(text, label);
  return result.ok ? result.e164 : fail(result.reason, result.message);
}

/** Zod version for schema DTOs: optional, "" → undefined, otherwise E.164 or an issue. */
export const phoneSchema = (label = "phone number") =>
  z
    .string()
    .trim()
    .max(40, `This ${label} is too long.`)
    .transform((value, ctx) => {
      if (!value) return undefined;
      const result = checkPhone(value, label);
      if (result.ok) return result.e164;
      ctx.addIssue({ code: "custom", message: result.message });
      return z.NEVER;
    })
    .optional();
