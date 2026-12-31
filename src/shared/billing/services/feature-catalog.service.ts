import { FEATURE, PLAN_LIMIT } from "../../../constants/subscription.constant.js";
import { HttpError } from "../../../utils/http.error.js";
import { PlanFeature, type FeatureGroup, type FeatureStatus } from "../models/plan-feature.model.js";

// The features the CRM already checks in code. They are created in the catalog on first use (insert
// only: labels edited in the admin are never overwritten) and can't be deleted or retired.
export const SYSTEM_FEATURES: { key: string; label: string; description: string; group: FeatureGroup; sortOrder: number }[] = [
  { key: FEATURE.ACCOUNT_MANAGEMENT, label: "Team & workspaces", description: "Invite teammates and create workspaces.", group: "core", sortOrder: 10 },
  { key: FEATURE.LEAD_MANAGEMENT, label: "Lead management", description: "Leads Centre, forms and follow-ups.", group: "core", sortOrder: 20 },
  { key: FEATURE.CHATBOTS, label: "Website chatbots", description: "Chat widget and chat flows.", group: "messaging", sortOrder: 30 },
  { key: FEATURE.WHATSAPP_MESSAGING, label: "WhatsApp messaging", description: "Inbox, templates and campaigns.", group: "messaging", sortOrder: 40 },
  { key: FEATURE.WHATSAPP_AI_AGENT, label: "WhatsApp AI agent", description: "AI replies on WhatsApp (premium).", group: "ai", sortOrder: 50 },
  { key: FEATURE.EMAIL_MARKETING, label: "Email marketing", description: "Campaigns, groups and templates.", group: "marketing", sortOrder: 60 },
  { key: FEATURE.WEBHOOKS, label: "Webhooks & API", description: "Incoming webhooks and API tokens.", group: "integrations", sortOrder: 70 },
];

// Features the CRM has but doesn't check per plan (yet). They are added to the catalog once, live
// and listed on pricing, so plans can switch them on and plan cards can show them. Unlike the
// built-in ones they can be edited, retired or (when nothing uses them) deleted in the admin. A
// deleted one comes back on the next server start: retire it instead to keep it off pricing.
export const STARTER_FEATURES: { key: string; label: string; description: string; group: FeatureGroup; sortOrder: number }[] = [
  { key: "LEAD_SOURCE_TRACKING", label: "Lead source tracking", description: "City, device, page and campaign on every lead, with channel and location reports.", group: "core", sortOrder: 22 },
  { key: "CAREERS_HIRING", label: "Careers & hiring", description: "Job posts on your website, applications in Kyra and posting to LinkedIn.", group: "core", sortOrder: 80 },
  { key: "AI_KNOWLEDGE_REVIEW", label: "AI knowledge review", description: "See what the AI agent learned from your website and files, and turn pages off.", group: "ai", sortOrder: 55 },
  { key: "META_ADS", label: "Meta Ads manager", description: "Create and run Facebook and Instagram ads, budgets, spending limit and budget alerts.", group: "meta", sortOrder: 110 },
  { key: "FACEBOOK_PAGE_TOOLS", label: "Facebook Page comments & insights", description: "Reply to, hide or delete Page comments and see Page insights.", group: "meta", sortOrder: 120 },
];

/** The limits a plan can set, with their labels (-1 = unlimited). */
export const LIMIT_CATALOG = [
  { key: PLAN_LIMIT.TEAM_MEMBERS, label: "Team members", unit: "people" },
  { key: PLAN_LIMIT.ACCOUNTS, label: "Workspaces", unit: "workspaces" },
  { key: PLAN_LIMIT.CHATBOTS, label: "Chatbots", unit: "chatbots" },
  { key: PLAN_LIMIT.WEBHOOKS, label: "Webhooks", unit: "webhooks" },
  { key: PLAN_LIMIT.CONTACTS, label: "Contacts", unit: "contacts" },
  { key: PLAN_LIMIT.LEADS_PER_MONTH, label: "Leads per month", unit: "per month" },
  { key: PLAN_LIMIT.WHATSAPP_MESSAGES_PER_MONTH, label: "WhatsApp messages per month", unit: "per month" },
  { key: PLAN_LIMIT.AI_CONVERSATIONS_PER_MONTH, label: "AI conversations per month", unit: "per month" },
  { key: PLAN_LIMIT.EMAILS_PER_MONTH, label: "Emails per month", unit: "per month" },
  { key: PLAN_LIMIT.EMAIL_CAMPAIGNS_PER_MONTH, label: "Email campaigns per month", unit: "per month" },
  { key: PLAN_LIMIT.EMAIL_RECIPIENTS_PER_CAMPAIGN, label: "Recipients per campaign", unit: "per campaign" },
] as const;

const ENFORCED = new Set<string>(Object.values(FEATURE));
/** True when CRM code checks this key today; otherwise switching it on only changes what's listed. */
export const isEnforced = (key: string) => ENFORCED.has(key);

export interface CatalogFeature {
  id: string;
  key: string;
  label: string;
  description: string;
  group: FeatureGroup;
  status: FeatureStatus;
  showOnPricing: boolean;
  sortOrder: number;
  isSystem: boolean;
  enforced: boolean;
}

let seeded: Promise<void> | null = null;
/** Insert the built-in and starter features that are missing. Safe to run any number of times. */
export function ensureSystemFeatures(): Promise<void> {
  seeded ??= PlanFeature.bulkWrite([
    ...SYSTEM_FEATURES.map((f) => ({
      updateOne: { filter: { key: f.key }, update: { $setOnInsert: { ...f, status: "live" as const, showOnPricing: true }, $set: { isSystem: true } }, upsert: true },
    })),
    // Insert only: what the admin changed (label, status, pricing) is never touched.
    ...STARTER_FEATURES.map((f) => ({
      updateOne: { filter: { key: f.key }, update: { $setOnInsert: { ...f, status: "live" as const, showOnPricing: true, isSystem: false } }, upsert: true },
    })),
  ])
    .then(() => undefined)
    .catch((error) => {
      seeded = null;
      throw error;
    });
  return seeded;
}

const CACHE_MS = 60_000;
let cache: { at: number; docs: CatalogFeature[] } | null = null;
/** Call after any change to the catalog. */
export const invalidateFeatureCatalog = () => {
  cache = null;
};

const toCatalog = (f: any): CatalogFeature => ({
  id: String(f._id),
  key: f.key,
  label: f.label,
  description: f.description || "",
  group: f.group || "core",
  status: f.status || "live",
  showOnPricing: f.showOnPricing !== false,
  sortOrder: f.sortOrder ?? 100,
  isSystem: Boolean(f.isSystem),
  enforced: isEnforced(f.key),
});

/** Every feature in the catalog (retired included), ordered for display. Cached for a minute. */
export async function listFeatures(): Promise<CatalogFeature[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.docs;
  await ensureSystemFeatures();
  let docs = (await PlanFeature.find().sort({ sortOrder: 1, label: 1 }).lean()).map(toCatalog);
  // Someone removed built-in rows (or the collection was dropped): put them back once.
  if (docs.filter((f) => f.isSystem).length < SYSTEM_FEATURES.length) {
    seeded = null;
    await ensureSystemFeatures();
    docs = (await PlanFeature.find().sort({ sortOrder: 1, label: 1 }).lean()).map(toCatalog);
  }
  cache = { at: Date.now(), docs };
  return docs;
}

/**
 * Refuse feature keys that aren't in the catalog, and switching on a retired one. `already` is what
 * the record has today: a retired feature it already has may stay on (retiring never takes a feature
 * away from a plan or client). `field` names the request field for the error ("featureMap"…).
 */
export async function assertFeatureKeys(map: Record<string, boolean> | string[] | undefined, field: string, already?: Record<string, boolean> | string[] | null): Promise<void> {
  if (!map) return;
  const on = Array.isArray(map) ? new Map(map.map((k) => [k, true])) : new Map(Object.entries(map));
  if (!on.size) return;
  const byKey = new Map((await listFeatures()).map((f) => [f.key, f]));
  const had = new Set(Array.isArray(already) ? already : Object.entries(already || {}).filter(([, v]) => v).map(([k]) => k));
  const errors: { field: string; message: string }[] = [];
  for (const [key, value] of on) {
    const feature = byKey.get(key);
    if (!feature) {
      if (!had.has(key)) errors.push({ field: `${field}.${key}`, message: `"${key}" isn't in the feature catalog.` });
    } else if (feature.status === "retired" && value && !had.has(key)) errors.push({ field: `${field}.${key}`, message: `${feature.label} is retired and can't be switched on.` });
  }
  if (errors.length) throw HttpError.badRequest("Some features aren't available.", errors, "FEATURE_UNKNOWN");
}
