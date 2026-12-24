import { z } from "zod";

import { FEATURE, PLAN_LIMIT } from "../../../constants/subscription.constant.js";
import { fields } from "../../core/admin-http.js";

// What a plan can switch on, and the limits it can set, with the words the dashboard shows.
export const PLAN_CATALOG = {
  features: [
    { key: FEATURE.ACCOUNT_MANAGEMENT, label: "Team & workspaces", description: "Invite teammates and create workspaces." },
    { key: FEATURE.LEAD_MANAGEMENT, label: "Lead management", description: "Leads Centre, forms and follow-ups." },
    { key: FEATURE.CHATBOTS, label: "Website chatbots", description: "Chat widget and chat flows." },
    { key: FEATURE.WHATSAPP_MESSAGING, label: "WhatsApp messaging", description: "Inbox, templates and campaigns." },
    { key: FEATURE.WHATSAPP_AI_AGENT, label: "WhatsApp AI agent", description: "AI replies on WhatsApp (premium)." },
    { key: FEATURE.EMAIL_MARKETING, label: "Email marketing", description: "Campaigns, groups and templates." },
    { key: FEATURE.WEBHOOKS, label: "Webhooks & API", description: "Incoming webhooks and API tokens." },
  ],
  limits: [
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
  ],
} as const;

const featureKeys = PLAN_CATALOG.features.map((f) => f.key) as [string, ...string[]];
const limitKeys = PLAN_CATALOG.limits.map((l) => l.key) as [string, ...string[]];

/** -1 = unlimited. */
export const limitValue = z.coerce.number().int("Use a whole number.").min(-1, "Use -1 for unlimited.").max(100_000_000);
/** Only known keys; values without a key are dropped, so the result is a plain record. */
export const limitsSchema = z.partialRecord(z.enum(limitKeys), limitValue).transform((v) => v as Record<string, number>);
export const featureMapSchema = z.partialRecord(z.enum(featureKeys), z.boolean()).transform((v) => v as Record<string, boolean>);

// Field rules without defaults: an edit only touches the fields it sends. (zod applies .default()
// even inside .partial(), which would reset every field left out of an edit.)
const planFields = {
  code: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, "Use at least 2 characters.")
    .max(40)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, "Lowercase letters, numbers, - and _ only."),
  name: fields.name,
  description: z.string().trim().max(500),
  featured: z.boolean(),
  isActive: z.boolean(),
  isPublic: z.boolean(),
  isTrial: z.boolean(),
  trialDays: z.coerce.number().int().min(0).max(365),
  currency: z.literal("INR"),
  price: z.object({ monthly: fields.rupees, annually: fields.rupees }),
  button: z.string().trim().max(40),
  features: z.array(z.string().trim().min(1).max(120)).max(30),
  featureMap: featureMapSchema,
  limits: limitsSchema,
  sortOrder: z.coerce.number().int().min(0).max(1000),
  pricesIncludeTax: z.boolean(),
  durationDays: z.coerce.number().int().min(1).max(3660),
};

export const createPlanSchema = z.object({
  ...planFields,
  description: planFields.description.default(""),
  featured: planFields.featured.default(false),
  isActive: planFields.isActive.default(true),
  isPublic: planFields.isPublic.default(false),
  isTrial: planFields.isTrial.default(false),
  trialDays: planFields.trialDays.default(0),
  currency: planFields.currency.default("INR"),
  button: planFields.button.optional(),
  features: planFields.features.default([]),
  featureMap: planFields.featureMap.default({}),
  limits: planFields.limits.default({}),
  sortOrder: planFields.sortOrder.default(0),
  pricesIncludeTax: planFields.pricesIncludeTax.default(true),
  durationDays: planFields.durationDays.default(30),
});
export const updatePlanSchema = z.object(planFields).partial();
export const planStatusSchema = z.object({ isActive: z.boolean() });
export const planListSchema = z.object({
  status: z.enum(["all", "active", "archived"]).default("all"),
  visibility: z.enum(["all", "public", "private"]).default("all"),
});
