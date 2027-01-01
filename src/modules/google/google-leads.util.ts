import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Google Ads lead form assets can send each lead to a webhook: Google POSTs JSON with the key the
 * advertiser pasted into the form ("google_key"), the lead's answers ("user_column_data") and the
 * campaign / ad group / ad ids. Test leads ("Send test data" in Google Ads) carry is_test: true.
 * https://developers.google.com/google-ads/webhook/docs/implementation
 */

export type TGoogleLeadColumn = { column_id?: string; column_name?: string; string_value?: string };

export type TGoogleLeadPayload = {
  lead_id?: string;
  api_version?: string;
  form_id?: string | number;
  campaign_id?: string | number;
  adgroup_id?: string | number;
  creative_id?: string | number;
  asset_group_id?: string | number;
  gcl_id?: string;
  google_key?: string;
  is_test?: boolean;
  lead_submit_time?: string;
  user_column_data?: TGoogleLeadColumn[];
};

export type TMappedGoogleLead = {
  leadId: string;
  isTest: boolean;
  name: string;
  email: string;
  phone: string;
  company: string;
  title: string;
  address: string;
  city: string;
  region: string;
  country: string;
  postalCode: string;
  customFields: Record<string, string>;
  formId: string;
  campaignId: string;
  adgroupId: string;
  creativeId: string;
  gclid: string;
  submittedAt: Date | null;
};

const KEY_BYTES = 24;

/** Google Ads lead ids are unique per advertiser; the prefix keeps them apart from Meta's. */
export const googleLeadgenId = (leadId: string) => `google:${leadId}`;

/** A new webhook key: 32 URL-safe characters (Google allows up to 50). */
export const newLeadKey = () => randomBytes(KEY_BYTES).toString("base64url");
export const hashLeadKey = (key: string) => createHash("sha256").update(`google-lead-key:${key}`).digest("hex");

/** Constant-time check of the key Google sent against the stored hash. */
export function leadKeyMatches(given: unknown, storedHash: string | null | undefined) {
  if (typeof given !== "string" || !given || !storedHash) return false;
  const a = Buffer.from(hashLeadKey(given), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

const clean = (value: unknown, max = 500) => (typeof value === "string" || typeof value === "number" ? String(value).trim().slice(0, max) : "");

/** Custom question name → a safe custom-field key ("What's your budget?" → "whats_your_budget"). */
export function fieldKey(label: string) {
  const key = label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
  // Never let a question overwrite an object's own properties.
  return key && !["__proto__", "constructor", "prototype"].includes(key) ? key : "";
}

const MAX_CUSTOM_FIELDS = 30;

export function mapGoogleLead(payload: TGoogleLeadPayload): TMappedGoogleLead {
  const columns = Array.isArray(payload?.user_column_data) ? payload.user_column_data.slice(0, 80) : [];
  const byId = new Map<string, string>();
  const customFields: Record<string, string> = {};

  for (const column of columns) {
    const id = clean(column?.column_id, 80).toUpperCase();
    const value = clean(column?.string_value, 2000);
    if (!value) continue;
    if (KNOWN_COLUMNS.has(id)) {
      if (!byId.has(id)) byId.set(id, value);
      continue;
    }
    if (Object.keys(customFields).length >= MAX_CUSTOM_FIELDS) continue;
    const key = fieldKey(clean(column?.column_name, 120) || id);
    if (key && !(key in customFields)) customFields[key] = value;
  }

  const get = (...ids: string[]) => ids.map((id) => byId.get(id) ?? "").find(Boolean) ?? "";
  const name = get("FULL_NAME") || [get("FIRST_NAME"), get("LAST_NAME")].filter(Boolean).join(" ");
  const submitted = payload?.lead_submit_time ? new Date(payload.lead_submit_time) : null;

  return {
    leadId: clean(payload?.lead_id, 200),
    isTest: payload?.is_test === true,
    name,
    email: get("EMAIL", "WORK_EMAIL"),
    phone: get("PHONE_NUMBER", "WORK_PHONE"),
    company: get("COMPANY_NAME"),
    title: get("JOB_TITLE"),
    address: get("STREET_ADDRESS"),
    city: get("CITY"),
    region: get("REGION"),
    country: get("COUNTRY"),
    postalCode: get("POSTAL_CODE"),
    customFields: {
      ...(get("POSTAL_CODE") ? { postal_code: get("POSTAL_CODE") } : {}),
      ...(byId.get("WORK_EMAIL") && byId.get("EMAIL") ? { work_email: byId.get("WORK_EMAIL")! } : {}),
      ...(byId.get("WORK_PHONE") && byId.get("PHONE_NUMBER") ? { work_phone: byId.get("WORK_PHONE")! } : {}),
      ...customFields,
    },
    formId: clean(payload?.form_id, 80),
    campaignId: clean(payload?.campaign_id, 80),
    adgroupId: clean(payload?.adgroup_id ?? payload?.asset_group_id, 80),
    creativeId: clean(payload?.creative_id, 80),
    gclid: clean(payload?.gcl_id, 300),
    submittedAt: submitted && !Number.isNaN(submitted.getTime()) ? submitted : null,
  };
}

const KNOWN_COLUMNS = new Set([
  "FULL_NAME",
  "FIRST_NAME",
  "LAST_NAME",
  "EMAIL",
  "WORK_EMAIL",
  "PHONE_NUMBER",
  "WORK_PHONE",
  "COMPANY_NAME",
  "JOB_TITLE",
  "STREET_ADDRESS",
  "CITY",
  "REGION",
  "COUNTRY",
  "POSTAL_CODE",
]);
