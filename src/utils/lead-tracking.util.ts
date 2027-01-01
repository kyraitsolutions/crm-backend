import { isIP } from "net";

// Where a lead came from: the page, the campaign, the channel and the visitor's device.
// Pure helpers (no network): the IP → place lookup is in services/visitor-geo.service.ts.
// Every outside entry point uses them: lead forms, the chat widget and the incoming webhook,
// so a lead looks the same whichever way it arrived.
//
// What a website can send (all optional), either inside `tracking` or as flat fields:
//   tracking: { pageUrl, pageTitle, referrer, landingPage, firstReferrer, firstVisitAt,
//               visits, pagesViewed, language, timezone, screen,
//               utm: { source, medium, campaign, term, content },
//               clickIds: { gclid, gbraid, wbraid, fbclid, msclkid, ttclid, li_fat_id },
//               firstTouch: { source, medium, campaign, landingPage, referrer, at },
//               ip, userAgent }            (ip / userAgent: when a server forwards a visitor)
//   flat:     utm_source … utm_content, gclid, fbclid, msclkid, page_url, page_title,
//             referrer, landing_page, ip_address, user_agent
// The Kyra tracking script (KyraTrack.get()), the lead-form embed and the chat widget all
// send the `tracking` shape.

export const CHANNELS = [
  "google_ads",
  "meta_ads",
  "microsoft_ads",
  "paid_search",
  "paid_social",
  "display",
  "email",
  "messaging",
  "organic_search",
  "organic_social",
  "ai_assistant",
  "referral",
  "campaign",
  "direct",
] as const;
export type TChannel = (typeof CHANNELS)[number];

export type TLeadDevice = {
  /** "server": the request came from a program (curl, a website's backend), not a browser. */
  type: "mobile" | "tablet" | "desktop" | "bot" | "server" | "";
  browser: string;
  browserVersion: string;
  os: string;
  osVersion: string;
  brand: string;
  model: string;
  /** The app whose built-in browser opened the page: Instagram, Facebook, WhatsApp… */
  inApp: string;
};

export type TLeadPage = {
  url: string;
  title: string;
  /** host + path of `url`, without the query: what the dashboard groups pages by. */
  host: string;
  path: string;
  referrer: string;
  landingPage: string;
};

export type TFirstTouch = { source: string; medium: string; campaign: string; landingPage: string; referrer: string; at: Date | null };

export type TLeadAttribution = {
  /** "" when nothing is known (a server sent the lead and said nothing about the visit). */
  channel: TChannel | "";
  source: string;
  medium: string;
  campaign: string;
  term: string;
  content: string;
  gclid: string;
  fbclid: string;
  msclkid: string;
  ttclid: string;
  firstTouch: TFirstTouch;
};

export type TLeadVisitor = {
  firstVisitAt: Date | null;
  visits: number;
  pagesViewed: number;
  language: string;
  timezone: string;
  screen: string;
};

export type TTrackingInput = {
  pageUrl: string;
  pageTitle: string;
  referrer: string;
  landingPage: string;
  firstReferrer: string;
  utm: { source: string; medium: string; campaign: string; term: string; content: string };
  clickIds: { gclid: string; gbraid: string; wbraid: string; fbclid: string; msclkid: string; ttclid: string; li_fat_id: string };
  firstTouch: TFirstTouch;
  firstVisitAt: Date | null;
  visits: number;
  pagesViewed: number;
  language: string;
  timezone: string;
  screen: string;
  ip: string;
  userAgent: string;
};

/** Body keys that describe the visit, not the lead: never copied into custom fields. */
export const TRACKING_KEYS = new Set([
  "tracking",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "gclid",
  "gbraid",
  "wbraid",
  "fbclid",
  "msclkid",
  "ttclid",
  "li_fat_id",
  "page_url",
  "pageUrl",
  "source_url",
  "sourceUrl",
  "page_title",
  "pageTitle",
  "referrer",
  "referer",
  "landing_page",
  "landingPage",
  "ip",
  "ip_address",
  "ipAddress",
  "visitor_ip",
  "user_agent",
  "userAgent",
]);

// ---------- small sanitisers ----------

const str = (value: unknown, max = 200) => (typeof value === "string" || typeof value === "number" ? String(value).trim().slice(0, max) : "");

const httpUrl = (value: unknown, max = 1000) => {
  const text = str(value, max);
  if (!text) return "";
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString().slice(0, max) : "";
  } catch {
    return "";
  }
};

const count = (value: unknown) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 1_000_000) : 0;
};

/** A past date (not before 2000, not more than a day ahead), else null. */
const pastDate = (value: unknown) => {
  if (value === null || value === undefined || value === "") return null;
  const date = new Date(typeof value === "number" || /^\d+$/.test(String(value)) ? Number(value) : String(value));
  const time = date.getTime();
  if (!Number.isFinite(time) || time < Date.UTC(2000, 0, 1) || time > Date.now() + 86_400_000) return null;
  return date;
};

const obj = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

const first = (...values: string[]) => values.find(Boolean) ?? "";

/** utm_* and click ids written in a page address (the page the form was on, or the landing page). */
export const paramsOf = (url: string) => {
  try {
    const p = new URL(url).searchParams;
    const get = (key: string) => str(p.get(key));
    return {
      utm: { source: get("utm_source"), medium: get("utm_medium"), campaign: get("utm_campaign"), term: get("utm_term"), content: get("utm_content") },
      clickIds: { gclid: get("gclid"), gbraid: get("gbraid"), wbraid: get("wbraid"), fbclid: get("fbclid"), msclkid: get("msclkid"), ttclid: get("ttclid"), li_fat_id: get("li_fat_id") },
    };
  } catch {
    return null;
  }
};

/** What the client said about the visit, cleaned: strings capped, links http(s) only, counts sane. */
export const parseTrackingInput = (raw: unknown): TTrackingInput => {
  const body = obj(raw);
  const t = obj(body.tracking);
  const utm = obj(t.utm);
  const ids = obj(t.clickIds);
  const ft = obj(t.firstTouch);
  const pick = (nested: unknown, ...flat: string[]) => first(str(nested), ...flat.map((key) => str(body[key])));

  return {
    pageUrl: first(httpUrl(t.pageUrl), httpUrl(body.page_url), httpUrl(body.pageUrl), httpUrl(body.source_url), httpUrl(body.sourceUrl)),
    pageTitle: first(str(t.pageTitle, 300), str(body.page_title, 300), str(body.pageTitle, 300)),
    referrer: first(httpUrl(t.referrer), httpUrl(body.referrer), httpUrl(body.referer)),
    landingPage: first(httpUrl(t.landingPage), httpUrl(body.landing_page), httpUrl(body.landingPage)),
    firstReferrer: httpUrl(t.firstReferrer),
    utm: {
      source: pick(utm.source, "utm_source"),
      medium: pick(utm.medium, "utm_medium"),
      campaign: pick(utm.campaign, "utm_campaign"),
      term: pick(utm.term, "utm_term"),
      content: pick(utm.content, "utm_content"),
    },
    clickIds: {
      gclid: pick(ids.gclid, "gclid"),
      gbraid: pick(ids.gbraid, "gbraid"),
      wbraid: pick(ids.wbraid, "wbraid"),
      fbclid: pick(ids.fbclid, "fbclid"),
      msclkid: pick(ids.msclkid, "msclkid"),
      ttclid: pick(ids.ttclid, "ttclid"),
      li_fat_id: pick(ids.li_fat_id, "li_fat_id"),
    },
    firstTouch: {
      source: str(ft.source),
      medium: str(ft.medium),
      campaign: str(ft.campaign),
      landingPage: httpUrl(ft.landingPage),
      referrer: httpUrl(ft.referrer),
      at: pastDate(ft.at),
    },
    firstVisitAt: pastDate(t.firstVisitAt),
    visits: count(t.visits),
    pagesViewed: count(t.pagesViewed),
    language: str(t.language, 40),
    timezone: str(t.timezone, 60),
    screen: /^\d{2,5}x\d{2,5}$/.test(str(t.screen, 20)) ? str(t.screen, 20) : "",
    ip: normalizeIp(first(str(t.ip, 64), str(body.ip, 64), str(body.ip_address, 64), str(body.ipAddress, 64), str(body.visitor_ip, 64))),
    userAgent: first(str(t.userAgent, 500), str(body.user_agent, 500), str(body.userAgent, 500)),
  };
};

// ---------- IP ----------

/** "::ffff:1.2.3.4" → "1.2.3.4", "1.2.3.4:5678" → "1.2.3.4", "[::1]" → "::1". Not an IP → "". */
export function normalizeIp(raw: string | undefined | null) {
  let ip = String(raw || "").trim();
  if (!ip) return "";
  if (ip.startsWith("[")) ip = ip.slice(1, ip.indexOf("]") > 0 ? ip.indexOf("]") : undefined);
  if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) ip = ip.slice(0, ip.lastIndexOf(":"));
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(ip)) ip = ip.slice(7);
  return isIP(ip) ? ip : "";
}

/**
 * The IP as it is stored: the network, not the device. IPv4 keeps its first three parts
 * ("49.36.12.87" → "49.36.12.0"), IPv6 its first three groups (a /48: "2405:201:c00b::").
 * The full address is used only in memory, for the place lookup, and is never saved: the
 * shortened one still shows the network and rough area, but no longer points at one person.
 * Private and local addresses (localhost, 192.168.x.x…) say nothing about a visitor: "".
 */
export function maskIp(raw: string | undefined | null) {
  const ip = normalizeIp(raw);
  if (!ip || !isPublicIp(ip)) return "";
  if (isIP(ip) === 4) return ip.replace(/\.\d+$/, ".0");
  // Expand "::" so the first three groups are real groups, then keep those.
  const [head, tail = ""] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  return `${groups.slice(0, 3).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::`;
}

/** Place coordinates from an IP are only ever city-level: keep them at about 10 km, no finer. */
export const roughCoord = (value: number | null) => (value === null || !Number.isFinite(value) ? null : Math.round(value * 10) / 10);

/** False for private, loopback, link-local and carrier-grade NAT addresses: they have no place. */
export function isPublicIp(ip: string) {
  const kind = isIP(ip);
  if (kind === 4) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }
  if (kind === 6) {
    const v = ip.toLowerCase();
    return !(v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb"));
  }
  return false;
}

/**
 * The visitor's address. The first public address in X-Forwarded-For (what the app has always
 * used: it is right behind several proxies, e.g. CDN → load balancer → nginx), else Express's
 * req.ip. A visitor could forge the header, but that only changes the place shown on their own lead.
 */
export function visitorIp(headers: Record<string, unknown>, fallback?: string) {
  const forwarded = String(headers["x-forwarded-for"] || "")
    .split(",")
    .map((part) => normalizeIp(part))
    .find((ip) => ip && isPublicIp(ip));
  return forwarded || normalizeIp(fallback) || "";
}

// ---------- device ----------

const IN_APP: [RegExp, string][] = [
  [/Instagram/i, "Instagram"],
  [/FBAN\/Messenger|FB_IAB\/MESSENGER|MessengerForiOS/i, "Messenger"],
  [/FBAN|FBAV|FB_IAB|FBIOS|FB4A/i, "Facebook"],
  [/WhatsApp/i, "WhatsApp"],
  [/LinkedInApp/i, "LinkedIn"],
  [/musical_ly|BytedanceWebview|TikTok/i, "TikTok"],
  [/Snapchat/i, "Snapchat"],
  [/Pinterest/i, "Pinterest"],
  [/Twitter/i, "X (Twitter)"],
  [/\bLine\//, "LINE"],
  [/Telegram/i, "Telegram"],
  [/ GSA\//, "Google app"],
];

const BOT = /bot\b|crawler|spider|crawling|slurp|headlesschrome|lighthouse|facebookexternalhit|embedly|preview|monitor/i;
const SERVER = /^(curl|wget|axios|node-fetch|undici|node|python-requests|python-urllib|aiohttp|go-http-client|java|okhttp|apache-httpclient|postmanruntime|insomnia|php|guzzlehttp|ruby|dart|zapier|make\.com|integromat|n8n)/i;

const version = (match: RegExpMatchArray | null, index = 1) => (match?.[index] || "").replace(/_/g, ".");
const major = (v: string) => v.split(".").slice(0, 2).join(".").replace(/\.0$/, "");

/** Browser, system, phone and in-app browser from a User-Agent. Empty fields when unknown. */
export function parseUserAgent(raw: string | undefined | null): TLeadDevice {
  const ua = String(raw || "").slice(0, 600);
  const device: TLeadDevice = { type: "", browser: "", browserVersion: "", os: "", osVersion: "", brand: "", model: "", inApp: "" };
  if (!ua) return device;
  if (SERVER.test(ua)) return { ...device, type: "server", browser: ua.split(/[/\s]/)[0] };
  if (BOT.test(ua)) return { ...device, type: "bot", browser: (ua.match(/([A-Za-z-]*bot[A-Za-z-]*)/i)?.[1] || "Bot").slice(0, 40) };

  device.inApp = IN_APP.find(([re]) => re.test(ua))?.[1] ?? "";

  // System
  let m: RegExpMatchArray | null;
  if ((m = ua.match(/Windows NT (\d+\.\d+)/))) {
    device.os = "Windows";
    device.osVersion = ({ "10.0": "10/11", "6.3": "8.1", "6.2": "8", "6.1": "7" } as Record<string, string>)[m[1]] ?? m[1];
  } else if ((m = ua.match(/(?:iPhone|CPU) OS (\d+[_.]\d+)/)) || /iPad|iPhone|iPod/.test(ua)) {
    device.os = /iPad/.test(ua) ? "iPadOS" : "iOS";
    device.osVersion = major(version(m));
  } else if ((m = ua.match(/Android (\d+(?:\.\d+)?)/))) {
    device.os = "Android";
    device.osVersion = m[1];
  } else if (/CrOS/.test(ua)) {
    device.os = "ChromeOS";
  } else if (/Mac OS X|Macintosh/.test(ua)) {
    device.os = "macOS"; // browsers freeze the version at 10.15.7, so it says nothing
  } else if (/Linux/.test(ua)) {
    device.os = "Linux";
  }

  // Phone maker and model: in-app browsers say it plainly; plain Android sometimes does.
  if ((m = ua.match(/Instagram [\d.]+ Android \((\d+)\/([\d.]+);\s*\d+dpi;\s*\d+x\d+;\s*([^;]+);\s*([^;]+);/))) {
    device.osVersion = m[2]; // the real version (the main User-Agent is frozen at "Android 10")
    device.brand = m[3].trim();
    device.model = m[4].trim();
  } else if (/FBAN|FBAV/.test(ua)) {
    const fb = (key: string) => ua.match(new RegExp(`${key}/([^;\\]]+)`))?.[1]?.trim() ?? "";
    device.brand = fb("FBMF") || fb("FBBD");
    device.model = fb("FBDV");
    if (device.os === "Android" && fb("FBSV")) device.osVersion = fb("FBSV");
  } else if (device.os === "Android" && (m = ua.match(/Android [\d.]+;\s*(?:[a-z]{2}[-_][a-z]{2};\s*)?([^;)]+?)(?:\s+Build\/[^;)]*)?\)/i)) && m[1].trim() !== "K") {
    device.model = m[1].trim();
    if (/^SM-|^GT-|^Galaxy/i.test(device.model)) device.brand = "Samsung";
    else if (/^Pixel/i.test(device.model)) device.brand = "Google";
    else if (/^Redmi|^Mi |^POCO|^M\d{4}/i.test(device.model)) device.brand = "Xiaomi";
    else if (/^CPH|^OPPO/i.test(device.model)) device.brand = "OPPO";
    else if (/^RMX/i.test(device.model)) device.brand = "realme";
    else if (/^V\d{4}|^vivo/i.test(device.model)) device.brand = "vivo";
    else if (/^(ONEPLUS|KB|LE|NE|IN|HD|GM)\d/i.test(device.model)) device.brand = "OnePlus";
  } else if (/iPhone/.test(ua)) {
    device.brand = "Apple";
    device.model = "iPhone";
  } else if (/iPad/.test(ua)) {
    device.brand = "Apple";
    device.model = "iPad";
  }

  // Browser (order matters: Edge and Opera also say "Chrome", Chrome also says "Safari")
  const browsers: [RegExp, string][] = [
    [/Edg(?:e|A|iOS)?\/([\d.]+)/, "Edge"],
    [/OPR\/([\d.]+)|Opera\/([\d.]+)/, "Opera"],
    [/SamsungBrowser\/([\d.]+)/, "Samsung Internet"],
    [/UCBrowser\/([\d.]+)/, "UC Browser"],
    [/YaBrowser\/([\d.]+)/, "Yandex"],
    [/(?:Firefox|FxiOS)\/([\d.]+)/, "Firefox"],
    [/CriOS\/([\d.]+)/, "Chrome"],
    [/Chrome\/([\d.]+)/, "Chrome"],
    [/Version\/([\d.]+).*Safari/, "Safari"],
  ];
  for (const [re, name] of browsers) {
    const hit = ua.match(re);
    if (!hit) continue;
    device.browser = name;
    device.browserVersion = (hit[1] || hit[2] || "").split(".")[0];
    break;
  }
  if (device.browser === "Chrome" && /; wv\)/.test(ua)) device.browser = "Android WebView";
  if (!device.browser && /AppleWebKit/.test(ua) && device.os.startsWith("i")) device.browser = "Safari";

  device.type = /iPad|Tablet/i.test(ua) || (device.os === "Android" && !/Mobile/.test(ua))
    ? "tablet"
    : /Mobi|iPhone|iPod|Windows Phone/i.test(ua) || device.os === "Android"
      ? "mobile"
      : "desktop";
  return device;
}

// ---------- channel ----------

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

const ends = (host: string, ...domains: string[]) => domains.some((d) => host === d || host.endsWith(`.${d}`));

const AI = ["chatgpt.com", "chat.openai.com", "openai.com", "perplexity.ai", "gemini.google.com", "bard.google.com", "copilot.microsoft.com", "claude.ai", "you.com", "meta.ai", "deepseek.com", "grok.com"];
const MAIL = ["mail.google.com", "outlook.live.com", "outlook.office.com", "outlook.office365.com", "mail.yahoo.com", "mail.zoho.com", "mail.zoho.in"];
const SEARCH: [RegExp, string][] = [
  [/(^|\.)google\.[a-z.]+$/, "google"],
  [/(^|\.)bing\.com$/, "bing"],
  [/(^|\.)yahoo\.[a-z.]+$/, "yahoo"],
  [/(^|\.)duckduckgo\.com$/, "duckduckgo"],
  [/(^|\.)yandex\.[a-z.]+$/, "yandex"],
  [/(^|\.)baidu\.com$/, "baidu"],
  [/(^|\.)ecosia\.org$/, "ecosia"],
  [/(^|\.)search\.brave\.com$/, "brave"],
  [/(^|\.)naver\.com$/, "naver"],
];
const SOCIAL: [string[], string][] = [
  [["instagram.com"], "instagram"],
  [["facebook.com", "fb.com", "fb.me", "messenger.com"], "facebook"],
  [["t.co", "twitter.com", "x.com"], "x"],
  [["linkedin.com", "lnkd.in"], "linkedin"],
  [["youtube.com", "youtu.be"], "youtube"],
  [["pinterest.com", "pin.it"], "pinterest"],
  [["reddit.com"], "reddit"],
  [["quora.com"], "quora"],
  [["threads.net", "threads.com"], "threads"],
  [["tiktok.com"], "tiktok"],
  [["snapchat.com"], "snapchat"],
  [["whatsapp.com", "wa.me"], "whatsapp"],
  [["t.me", "telegram.org"], "telegram"],
];
const SOCIAL_NAMES = new Set(["facebook", "fb", "instagram", "ig", "meta", "linkedin", "twitter", "x", "youtube", "pinterest", "reddit", "tiktok", "snapchat", "threads", "quora", "whatsapp", "telegram"]);
const SEARCH_NAMES = new Set(["google", "bing", "yahoo", "duckduckgo", "yandex", "baidu", "ecosia", "brave", "naver"]);
const AI_NAMES = new Set(["chatgpt", "chatgpt.com", "openai", "perplexity", "gemini", "copilot", "claude", "claude.ai"]);
const META_NAMES = new Set(["facebook", "fb", "instagram", "ig", "meta", "messenger", "audience_network", "an"]);

const PAID = /^(cpc|ppc|paid|paidsearch|paid_search|paid-search|sem|cpm|cpv|cpa|cpl|paid_social|paidsocial|paid-social|social_paid|social-paid|ads?|display|banner|programmatic|retargeting|remarketing)$/;
const PAID_SEARCH = /^(cpc|ppc|paidsearch|paid_search|paid-search|sem)$/;
const PAID_SOCIAL = /^(paid_social|paidsocial|paid-social|social_paid|social-paid)$/;
const DISPLAY = /^(display|banner|cpm|programmatic|retargeting|remarketing|cpv)$/;

const socialFromHost = (host: string) => SOCIAL.find(([domains]) => ends(host, ...domains))?.[1] ?? "";

/**
 * The marketing channel, like analytics tools group visits: ad clicks first (their click ids
 * can't be faked by accident), then the campaign tags (utm_*), then the site that sent the
 * visitor, then the app whose browser opened the page; nothing at all is "direct".
 */
export function classifyChannel(input: {
  utm: { source: string; medium: string };
  clickIds: Partial<TTrackingInput["clickIds"]>;
  referrer: string;
  pageUrl?: string;
  inApp?: string;
}): { channel: TChannel; source: string } {
  const s = input.utm.source.toLowerCase();
  const m = input.utm.medium.toLowerCase();
  const ids = input.clickIds;
  const paid = PAID.test(m);

  if (ids.gclid || ids.gbraid || ids.wbraid || (s === "google" && paid)) return { channel: "google_ads", source: "google" };
  if (ids.msclkid || (s === "bing" && paid)) return { channel: "microsoft_ads", source: "bing" };
  if (META_NAMES.has(s) && paid) return { channel: "meta_ads", source: s === "ig" ? "instagram" : s === "fb" ? "facebook" : s };
  if (ids.fbclid && paid) return { channel: "meta_ads", source: s || "facebook" };
  if (ids.ttclid) return { channel: "paid_social", source: "tiktok" };
  if (ids.li_fat_id) return { channel: "paid_social", source: "linkedin" };
  if (PAID_SOCIAL.test(m) || (paid && SOCIAL_NAMES.has(s))) return { channel: "paid_social", source: s };
  if (PAID_SEARCH.test(m)) return { channel: "paid_search", source: s };
  if (DISPLAY.test(m)) return { channel: "display", source: s };
  if (/^(e-?mail|newsletter)$/.test(m) || s === "newsletter") return { channel: "email", source: s || "email" };
  if (/^(sms|whatsapp|messaging|push)$/.test(m)) return { channel: "messaging", source: s || m };
  if (s) {
    if (AI_NAMES.has(s)) return { channel: "ai_assistant", source: s };
    if (SEARCH_NAMES.has(s)) return { channel: "organic_search", source: s };
    if (SOCIAL_NAMES.has(s) || /^(social|social-network|social-media|sm|social_network|social_media)$/.test(m)) return { channel: "organic_social", source: s };
    if (/^(referral|link)$/.test(m)) return { channel: "referral", source: s };
    return { channel: "campaign", source: s };
  }

  const page = hostOf(input.pageUrl || "");
  const ref = hostOf(input.referrer);
  // A referrer from the same site is a click between its own pages, not a source.
  if (ref && ref !== page) {
    if (ends(ref, ...AI)) return { channel: "ai_assistant", source: ref };
    if (ends(ref, ...MAIL)) return { channel: "email", source: ref };
    const search = SEARCH.find(([re]) => re.test(ref));
    if (search) return { channel: "organic_search", source: search[1] };
    const social = socialFromHost(ref);
    if (social) return { channel: "organic_social", source: social };
    return { channel: "referral", source: ref };
  }
  if (ids.fbclid) return { channel: "organic_social", source: "facebook" };
  if (input.inApp && !["Google app"].includes(input.inApp)) return { channel: "organic_social", source: input.inApp.toLowerCase().replace(/\s*\(.*\)/, "") };
  return { channel: "direct", source: "" };
}

// ---------- the lead's `meta` ----------

/** Drops empty strings, nulls, zeros and objects left empty, so a lead only stores what is known. */
export function compactMeta<T>(value: T): Partial<T> {
  if (value instanceof Date) return value as Partial<T>;
  if (!value || typeof value !== "object" || Array.isArray(value)) return value as Partial<T>;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    const kept = v && typeof v === "object" && !(v instanceof Date) ? compactMeta(v) : v;
    if (kept === "" || kept === null || kept === undefined || kept === 0) continue;
    if (kept && typeof kept === "object" && !(kept instanceof Date) && !Object.keys(kept).length) continue;
    out[key] = kept;
  }
  return out as Partial<T>;
}

export type TGeo = {
  city: string;
  region: string;
  regionCode: string;
  country: string;
  countryCode: string;
  postalCode: string;
  timezone: string;
  isp: string;
  lat: number | null;
  lng: number | null;
  source: "cdn" | "ipapi" | "";
};

export const EMPTY_GEO: TGeo = { city: "", region: "", regionCode: "", country: "", countryCode: "", postalCode: "", timezone: "", isp: "", lat: null, lng: null, source: "" };

export type TRequestFacts = {
  /** The address the request came from (already the visitor's, see visitorIp). */
  ip: string;
  userAgent: string;
  acceptLanguage?: string;
  /** Request headers: a browser posting straight from the page sends its address here. */
  referer?: string;
  origin?: string;
};

/** Which address and browser describe the visitor: a server forwarding a visitor may say. */
/** No User-Agent at all, or a program's one: a server sent this, not the visitor's browser. */
export const sentByServer = (userAgent: string) => !userAgent || parseUserAgent(userAgent).type === "server";

export function visitorOf(request: TRequestFacts, input: TTrackingInput) {
  const fromServer = sentByServer(request.userAgent);
  const forwardedIp = input.ip && isPublicIp(input.ip) ? input.ip : "";
  return {
    // A page posting straight from the browser: the request is the visitor. A server: only
    // what it says about the visitor (its own address would place the lead at its data centre).
    ip: fromServer ? forwardedIp : request.ip || forwardedIp,
    userAgent: input.userAgent && fromServer ? input.userAgent : request.userAgent,
  };
}

/**
 * The lead's `meta`: the old fields (ip, userAgent, location.city/country/address/coordinates)
 * plus the place in full, the device, the page, the campaign and the visit.
 */
export function buildLeadMeta(request: TRequestFacts, input: TTrackingInput, geo: TGeo = EMPTY_GEO) {
  const who = visitorOf(request, input);
  const device = parseUserAgent(who.userAgent);
  const fromServer = sentByServer(request.userAgent);

  // The page: what the client said, else what the browser's own headers say.
  const headerPage = fromServer ? "" : first(httpUrl(request.referer), httpUrl(request.origin));
  const pageUrl = first(input.pageUrl, headerPage);
  const landingPage = first(input.landingPage, input.firstTouch.landingPage);
  let host = "";
  let path = "";
  try {
    const url = new URL(pageUrl);
    host = url.hostname.replace(/^www\./, "");
    path = (url.pathname.replace(/\/+$/, "") || "/").slice(0, 300);
  } catch {
    /* no page */
  }

  // Campaign: what the client tracked; else tags in the page or landing page address.
  const fromUrls = paramsOf(pageUrl) ?? paramsOf(landingPage);
  const utm = { ...input.utm };
  const clickIds = { ...input.clickIds };
  if (fromUrls) {
    for (const key of Object.keys(utm) as (keyof typeof utm)[]) utm[key] ||= fromUrls.utm[key];
    for (const key of Object.keys(clickIds) as (keyof typeof clickIds)[]) clickIds[key] ||= fromUrls.clickIds[key];
  }
  const referrer = first(input.referrer, input.firstReferrer);
  const classified = classifyChannel({ utm, clickIds, referrer, pageUrl: pageUrl || landingPage, inApp: device.inApp });
  // A server that says nothing about the visit: unknown, not "direct".
  const nothingKnown = fromServer && !pageUrl && !landingPage && !referrer && !utm.source && !Object.values(clickIds).some(Boolean) && !device.inApp;
  const channel = nothingKnown ? "" : classified.channel;
  const source = nothingKnown ? "" : classified.source;

  const place = [geo.city, geo.region, geo.country].filter(Boolean);
  const language = first(input.language, str(request.acceptLanguage, 200).split(",")[0]?.split(";")[0] ?? "");

  return {
    // The fields leads have always had, always present. The IP is stored shortened (maskIp).
    ip: maskIp(who.ip),
    userAgent: who.userAgent.slice(0, 500),
    location: {
      address: [...new Set(place)].join(", "),
      city: geo.city,
      country: geo.country,
      coordinates: { lat: roughCoord(geo.lat), lng: roughCoord(geo.lng) },
      ...compactMeta({
        region: geo.region,
        regionCode: geo.regionCode,
        countryCode: geo.countryCode,
        // No postal code: from an IP it pins a neighbourhood, more than a lead needs.
        timezone: geo.timezone,
        isp: geo.isp,
        source: geo.source,
      }),
    },
    // New, stored only when known.
    device: compactMeta(device),
    page: compactMeta({ url: pageUrl, title: input.pageTitle, host, path, referrer, landingPage }),
    attribution: compactMeta({
      channel,
      source: first(utm.source.toLowerCase(), source),
      medium: utm.medium,
      campaign: utm.campaign,
      term: utm.term,
      content: utm.content,
      gclid: first(clickIds.gclid, clickIds.gbraid, clickIds.wbraid),
      fbclid: clickIds.fbclid,
      msclkid: clickIds.msclkid,
      ttclid: clickIds.ttclid,
      firstTouch: input.firstTouch,
    } satisfies TLeadAttribution),
    visitor: compactMeta({
      firstVisitAt: input.firstVisitAt ?? input.firstTouch.at,
      visits: input.visits,
      pagesViewed: input.pagesViewed,
      language,
      timezone: input.timezone,
      screen: input.screen,
    } satisfies TLeadVisitor),
  };
}

export type TLeadMeta = ReturnType<typeof buildLeadMeta>;

/**
 * Extra fields a website sent that aren't lead fields (checkIn, budget, "Which villa?"…):
 * kept as custom fields instead of being dropped. Keys are made safe for Mongo (no "." or
 * leading "$"), values are short text, and there are at most 30.
 */
export function extraFields(body: Record<string, unknown>, known: Set<string>) {
  const out: Record<string, string> = {};
  for (const [rawKey, value] of Object.entries(body ?? {})) {
    if (Object.keys(out).length >= 30) break;
    if (known.has(rawKey) || TRACKING_KEYS.has(rawKey)) continue;
    if (!["string", "number", "boolean"].includes(typeof value)) continue;
    const key = rawKey.trim().replace(/\./g, "_").replace(/^\$+/, "").slice(0, 60);
    const text = String(value).trim().slice(0, 1000);
    if (key && text) out[key] = text;
  }
  return out;
}

/** Custom field keys must be Mongo-safe too (a "." in a Map key throws). */
export function safeCustomFields(raw: unknown) {
  const out: Record<string, unknown> = {};
  for (const [rawKey, value] of Object.entries(obj(raw)).slice(0, 50)) {
    const key = rawKey.trim().replace(/\./g, "_").replace(/^\$+/, "").slice(0, 60);
    if (key) out[key] = typeof value === "string" ? value.slice(0, 2000) : value;
  }
  return out;
}
