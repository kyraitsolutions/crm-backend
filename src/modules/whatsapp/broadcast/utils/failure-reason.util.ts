/**
 * Why a campaign message failed, grouped for the report ("Not on WhatsApp · 24"), and whether
 * sending it again can work. Uses Meta's error code when we have it (sends since this change,
 * and the webhook's failed status), otherwise the stored message.
 * Codes: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
 */

export type TFailureGroup =
  | "invalid_number"
  | "opted_out"
  | "held_back"
  | "template"
  | "rate_limit"
  | "account"
  | "plan_limit"
  | "other";

export const FAILURE_GROUPS: Record<TFailureGroup, { label: string; hint: string; retryable: boolean }> = {
  invalid_number: {
    label: "Not on WhatsApp",
    hint: "The number isn't on WhatsApp, is wrong, or the customer's app is too old.",
    retryable: false,
  },
  opted_out: {
    label: "Stopped marketing messages",
    hint: "The customer turned off marketing messages from you, or replied STOP.",
    retryable: false,
  },
  held_back: {
    label: "Held back by WhatsApp",
    hint: "WhatsApp limits how many marketing messages one person gets. Try again in a day or two.",
    retryable: true,
  },
  template: {
    label: "Template problem",
    hint: "A variable was missing or the template was paused. Check the template and variables.",
    retryable: true,
  },
  rate_limit: {
    label: "Temporary failure",
    hint: "WhatsApp was busy or limiting requests. Retrying usually works.",
    retryable: true,
  },
  account: {
    label: "WhatsApp account problem",
    hint: "Billing, a locked account or an expired connection. Check Meta Business Manager.",
    retryable: true,
  },
  plan_limit: {
    label: "Plan limit reached",
    hint: "Your Kyra plan's WhatsApp message limit was reached.",
    retryable: true,
  },
  other: { label: "Other", hint: "See the error on each recipient.", retryable: true },
};

const BY_CODE: Record<string, TFailureGroup> = {
  "131026": "invalid_number",
  "131021": "invalid_number",
  INVALID_PHONE: "invalid_number",
  "131050": "opted_out",
  OPTED_OUT: "opted_out",
  "131049": "held_back",
  "130472": "held_back",
  "132000": "template",
  "132001": "template",
  "132005": "template",
  "132007": "template",
  "132012": "template",
  "132015": "template",
  "132016": "template",
  "131008": "template",
  "131009": "template",
  "100": "template",
  TEMPLATE_PARAMS_MISSING: "template",
  "4": "rate_limit",
  "80007": "rate_limit",
  "130429": "rate_limit",
  "131056": "rate_limit",
  "1": "rate_limit",
  "2": "rate_limit",
  "131000": "rate_limit",
  "131016": "rate_limit",
  META_UNREACHABLE: "rate_limit",
  "0": "account",
  "10": "account",
  "190": "account",
  "200": "account",
  "294": "account",
  "368": "account",
  "131031": "account",
  "131042": "account",
  "131045": "account",
  "133010": "account",
  PLAN_LIMIT_REACHED: "plan_limit",
  WHATSAPP_MESSAGE_LIMIT_REACHED: "plan_limit",
};

/** Older recipients only have the text (our friendly Meta message or Meta's own). */
const BY_TEXT: [RegExp, TFailureGroup][] = [
  [/not be on whatsapp|undeliverable|not a valid whatsapp|invalid whatsapp number|isn't on whatsapp/i, "invalid_number"],
  [/stopped receiving marketing|opted.?out/i, "opted_out"],
  [/healthy|ecosystem|experiment/i, "held_back"],
  [/template|variable|parameter/i, "template"],
  [/rate limit|too many|try again in a moment|temporarily unavailable|overloaded|took too long|couldn't reach/i, "rate_limit"],
  [/payment|locked|blocked|expired|permission|isn't registered|reconnect/i, "account"],
  [/limit/i, "plan_limit"],
];

export function failureGroup(code?: string | number | null, message?: string | null): TFailureGroup {
  const key = code === undefined || code === null || code === "" ? "" : String(code);
  if (key && BY_CODE[key]) return BY_CODE[key];
  const text = String(message || "");
  for (const [pattern, group] of BY_TEXT) if (pattern.test(text)) return group;
  return "other";
}

/** The code worth keeping from a thrown send error (Meta's code first, then ours). */
export function failureCodeOf(error: unknown): string | undefined {
  const err = error as { code?: unknown; details?: { metaCode?: unknown } } | null;
  const meta = err?.details?.metaCode;
  if (meta !== undefined && meta !== null && meta !== "") return String(meta);
  return typeof err?.code === "string" && err.code ? err.code : undefined;
}
