// Pure: turns the Create ad wizard's answers into Meta Marketing API bodies (campaign, ad set,
// creative, ad). No database or network: checked by npm run test:meta-ads.

import { HttpError } from "../../../utils/http.error.js";
import { toMinor } from "./meta-ads.utils.js";

export const AD_TYPES = ["lead", "traffic", "messages", "boost"] as const;
export type TAdType = (typeof AD_TYPES)[number];

export const CALL_TO_ACTIONS: Record<TAdType, string[]> = {
  lead: ["SIGN_UP", "APPLY_NOW", "GET_QUOTE", "LEARN_MORE", "SUBSCRIBE", "BOOK_NOW", "CONTACT_US", "DOWNLOAD", "GET_OFFER"],
  traffic: ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "BOOK_NOW", "CONTACT_US", "GET_OFFER", "APPLY_NOW", "SUBSCRIBE", "DOWNLOAD", "GET_QUOTE"],
  messages: ["WHATSAPP_MESSAGE", "MESSAGE_PAGE"],
  boost: [],
};

export type TPlace = { key: string; type: "country" | "region" | "city"; name: string; radiusKm?: number };

export type TCreateAdInput = {
  type: TAdType;
  name: string;
  pageId: string;
  budget: { kind: "daily" | "lifetime"; amount: number };
  schedule: { start: string | null; end: string | null };
  audience: {
    places: TPlace[];
    ageMin: number;
    ageMax: number;
    genders: (1 | 2)[];
    interests: { id: string; name: string }[];
    advantage: boolean;
  };
  placements: "automatic" | ("facebook" | "instagram")[];
  /** Housing, employment, credit, politics: Meta limits targeting for these and needs them declared. */
  specialCategory: "NONE" | "HOUSING" | "EMPLOYMENT" | "FINANCIAL_PRODUCTS_SERVICES" | "ISSUES_ELECTIONS_POLITICS";
  creative: {
    primaryText: string;
    headline: string;
    description: string;
    imageHash: string | null;
    link: string | null;
    callToAction: string | null;
    leadFormId: string | null;
    channel: "whatsapp" | "messenger" | null;
    postId: string | null;
  };
};

const SPECIAL = ["NONE", "HOUSING", "EMPLOYMENT", "FINANCIAL_PRODUCTS_SERVICES", "ISSUES_ELECTIONS_POLITICS"] as const;
const text = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);
const bad = (message: string): never => {
  throw HttpError.badRequest(message, undefined, "META_AD_INVALID");
};

/** Checks the wizard's answers; throws a plain-words error for the first problem. */
export function parseCreateInput(body: any, now = new Date()): TCreateAdInput {
  const type = String(body?.type ?? "") as TAdType;
  if (!AD_TYPES.includes(type)) bad("Choose what the ad should do.");
  const name = text(body?.name, 200) || bad("Give the campaign a name.");
  const pageId = text(body?.pageId, 40);
  if (!/^\d{5,25}$/.test(pageId)) bad("Choose the Facebook Page the ad runs from.");

  const kind = body?.budget?.kind === "lifetime" ? "lifetime" : "daily";
  const amount = Number(body?.budget?.amount);
  if (!Number.isFinite(amount) || amount <= 0) bad("Enter a budget above zero.");

  const start = body?.schedule?.start ? new Date(body.schedule.start) : null;
  const end = body?.schedule?.end ? new Date(body.schedule.end) : null;
  if (start && Number.isNaN(start.getTime())) bad("The start date isn't valid.");
  if (end && Number.isNaN(end.getTime())) bad("The end date isn't valid.");
  if (kind === "lifetime" && !end) bad("A total budget needs an end date.");
  if (end && end.getTime() <= (start ?? now).getTime() + 3600_000) bad("The end date must be at least an hour after the start.");

  const places: TPlace[] = (Array.isArray(body?.audience?.places) ? body.audience.places : [])
    .filter((p: any) => p && ["country", "region", "city"].includes(p.type) && p.key)
    .slice(0, 50)
    .map((p: any) => ({
      key: text(p.key, 40),
      type: p.type,
      name: text(p.name, 120),
      ...(p.type === "city" && Number(p.radiusKm) ? { radiusKm: Math.min(Math.max(Math.round(Number(p.radiusKm)), 17), 80) } : {}),
    }));
  if (!places.length) bad("Add at least one place where people see the ad.");
  const ageMin = Math.min(Math.max(Math.round(Number(body?.audience?.ageMin) || 18), 18), 65);
  const ageMax = Math.min(Math.max(Math.round(Number(body?.audience?.ageMax) || 65), ageMin), 65);
  const genders = (Array.isArray(body?.audience?.genders) ? body.audience.genders : []).map(Number).filter((g: number) => g === 1 || g === 2);
  const interests = (Array.isArray(body?.audience?.interests) ? body.audience.interests : [])
    .filter((i: any) => i?.id)
    .slice(0, 25)
    .map((i: any) => ({ id: text(i.id, 40), name: text(i.name, 120) }));

  const rawPlacements = body?.placements;
  const placements: TCreateAdInput["placements"] =
    Array.isArray(rawPlacements) && rawPlacements.length
      ? (rawPlacements.filter((p: unknown) => p === "facebook" || p === "instagram") as ("facebook" | "instagram")[])
      : "automatic";
  if (Array.isArray(placements) && !placements.length) bad("Choose where the ad shows.");

  const specialCategory = (SPECIAL as readonly string[]).includes(body?.specialCategory) ? body.specialCategory : "NONE";

  const c = body?.creative ?? {};
  const creative: TCreateAdInput["creative"] = {
    primaryText: text(c.primaryText, 2000),
    headline: text(c.headline, 255),
    description: text(c.description, 255),
    imageHash: c.imageHash ? text(c.imageHash, 64) : null,
    link: c.link ? text(c.link, 1000) : null,
    callToAction: c.callToAction ? text(c.callToAction, 40) : null,
    leadFormId: c.leadFormId ? text(c.leadFormId, 40) : null,
    channel: c.channel === "messenger" ? "messenger" : c.channel === "whatsapp" ? "whatsapp" : null,
    postId: c.postId ? text(c.postId, 80) : null,
  };

  if (type === "boost") {
    if (!creative.postId || !/^\d+_\d+$/.test(creative.postId)) bad("Choose the post to boost.");
  } else {
    if (!creative.imageHash) bad("Add a picture for the ad.");
    if (!creative.primaryText) bad("Write the ad text.");
    if (creative.callToAction && !CALL_TO_ACTIONS[type].includes(creative.callToAction)) bad("Choose a button from the list.");
  }
  if (type === "lead" && !/^\d{5,25}$/.test(creative.leadFormId ?? "")) bad("Choose the lead form people fill in.");
  if (type === "traffic") {
    try {
      const url = new URL(creative.link ?? "");
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
    } catch {
      bad("Enter the full website address, starting with https://");
    }
  }
  if (type === "messages" && !creative.channel) bad("Choose WhatsApp or Messenger.");

  return { type, name, pageId, budget: { kind, amount }, schedule: { start: start?.toISOString() ?? null, end: end?.toISOString() ?? null }, audience: { places, ageMin, ageMax, genders, interests, advantage: Boolean(body?.audience?.advantage) }, placements, specialCategory, creative };
}

const OBJECTIVE: Record<TAdType, string> = {
  lead: "OUTCOME_LEADS",
  traffic: "OUTCOME_TRAFFIC",
  messages: "OUTCOME_ENGAGEMENT",
  boost: "OUTCOME_ENGAGEMENT",
};

export function campaignBody(input: TCreateAdInput) {
  return {
    name: input.name,
    objective: OBJECTIVE[input.type],
    status: "PAUSED",
    buying_type: "AUCTION",
    special_ad_categories: JSON.stringify(input.specialCategory === "NONE" ? [] : [input.specialCategory]),
    // Budget lives on the ad set (one ad set per campaign from Kyra).
    is_adset_budget_sharing_enabled: false,
  };
}

/** Meta targeting spec. Special categories forbid age / gender / interest narrowing. */
export function targetingSpec(input: TCreateAdInput) {
  const special = input.specialCategory !== "NONE";
  const geo: Record<string, unknown> = {};
  const countries = input.audience.places.filter((p) => p.type === "country").map((p) => p.key);
  const regions = input.audience.places.filter((p) => p.type === "region").map((p) => ({ key: p.key }));
  const cities = input.audience.places
    .filter((p) => p.type === "city")
    .map((p) => ({ key: p.key, ...(p.radiusKm ? { radius: p.radiusKm, distance_unit: "kilometer" } : {}) }));
  if (countries.length) geo.countries = countries;
  if (regions.length) geo.regions = regions;
  if (cities.length) geo.cities = cities;
  return {
    geo_locations: geo,
    age_min: special ? 18 : input.audience.ageMin,
    age_max: special ? 65 : input.audience.ageMax,
    ...(!special && input.audience.genders.length === 1 ? { genders: input.audience.genders } : {}),
    ...(!special && input.audience.interests.length ? { flexible_spec: [{ interests: input.audience.interests }] } : {}),
    ...(input.placements === "automatic" ? {} : { publisher_platforms: input.placements }),
    targeting_automation: { advantage_audience: input.audience.advantage && !special ? 1 : 0 },
  };
}

export function optimizationGoal(input: TCreateAdInput) {
  switch (input.type) {
    case "lead":
      return "LEAD_GENERATION";
    case "traffic":
      return "LINK_CLICKS";
    case "messages":
      return "CONVERSATIONS";
    default:
      return "POST_ENGAGEMENT";
  }
}

export function adSetBody(input: TCreateAdInput, campaignId: string, currency: string | null) {
  const destination = input.type === "lead" ? "ON_AD" : input.type === "traffic" ? "WEBSITE" : input.type === "messages" ? (input.creative.channel === "messenger" ? "MESSENGER" : "WHATSAPP") : "ON_POST";
  return {
    name: `${input.name} · ad set`,
    campaign_id: campaignId,
    status: "PAUSED",
    billing_event: "IMPRESSIONS",
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    optimization_goal: optimizationGoal(input),
    destination_type: destination,
    ...(input.type === "traffic" ? {} : { promoted_object: JSON.stringify({ page_id: input.pageId }) }),
    [input.budget.kind === "daily" ? "daily_budget" : "lifetime_budget"]: toMinor(input.budget.amount, currency),
    ...(input.schedule.start ? { start_time: input.schedule.start } : {}),
    ...(input.schedule.end ? { end_time: input.schedule.end } : {}),
    targeting: JSON.stringify(targetingSpec(input)),
  };
}

/** The ad itself. `instagramId` lets it show on Instagram as the Page's linked account. */
export function creativeBody(input: TCreateAdInput, instagramId: string | null) {
  const c = input.creative;
  const ig = instagramId && input.placements !== "automatic" && !input.placements.includes("instagram") ? null : instagramId;
  if (input.type === "boost") {
    return { name: `${input.name} · boosted post`, object_story_id: c.postId!, ...(ig ? { instagram_user_id: ig } : {}) };
  }
  const base: Record<string, unknown> = {
    image_hash: c.imageHash,
    message: c.primaryText,
    ...(c.headline ? { name: c.headline } : {}),
    ...(c.description ? { description: c.description } : {}),
  };
  let linkData: Record<string, unknown>;
  if (input.type === "lead") {
    linkData = { ...base, link: "http://fb.me/", call_to_action: { type: c.callToAction || "SIGN_UP", value: { lead_gen_form_id: c.leadFormId } } };
  } else if (input.type === "traffic") {
    linkData = { ...base, link: c.link, call_to_action: { type: c.callToAction || "LEARN_MORE", value: { link: c.link } } };
  } else if (c.channel === "messenger") {
    linkData = { ...base, link: "https://fb.com/messenger_doc/", call_to_action: { type: "MESSAGE_PAGE", value: { app_destination: "MESSENGER" } } };
  } else {
    linkData = { ...base, link: "https://api.whatsapp.com/send", call_to_action: { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP" } } };
  }
  return {
    name: `${input.name} · ad`,
    object_story_spec: JSON.stringify({ page_id: input.pageId, ...(ig ? { instagram_user_id: ig } : {}), link_data: linkData }),
  };
}
