import assert from "node:assert/strict";

import { buildLeadOrigins } from "../../dtos/dashboard.dto.js";
import { VisitorGeoService } from "../../services/visitor-geo.service.js";
import { leadFix } from "../migrate/shorten-visitor-ips.js";
import {
  buildLeadMeta,
  classifyChannel,
  compactMeta,
  extraFields,
  isPublicIp,
  maskIp,
  normalizeIp,
  parseTrackingInput,
  parseUserAgent,
  safeCustomFields,
  visitorIp,
} from "../../utils/lead-tracking.util.js";

// Lead source tracking: device, channel, IP, page and place. No network, Mongo or Redis.
// Run: npm run test:lead-tracking

const ok = (message: string) => console.log(`  ok  ${message}`);

console.log("device");
{
  // A real lead's browser: Instagram's in-app browser on a vivo phone.
  const ig = parseUserAgent(
    "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/159.0.0.0 Mobile Safari/537.36 Instagram 460.0.0.45.74 Android (37/17; 480dpi; 1216x2640; vivo; V2503; V2503; mt6989; en_US; 1144793742; IABMV/1)",
  );
  assert.deepEqual(
    { type: ig.type, os: ig.os, osVersion: ig.osVersion, brand: ig.brand, model: ig.model, inApp: ig.inApp, browser: ig.browser },
    { type: "mobile", os: "Android", osVersion: "17", brand: "vivo", model: "V2503", inApp: "Instagram", browser: "Android WebView" },
  );
  ok("Instagram in-app on Android: real Android version, maker and model");

  const fb = parseUserAgent(
    "Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/447.0.0.40.108;FBMF/samsung;FBBD/samsung;FBDV/SM-S918B;FBSV/14;]",
  );
  assert.equal(fb.inApp, "Facebook");
  assert.equal(fb.brand, "samsung");
  assert.equal(fb.model, "SM-S918B");
  ok("Facebook in-app: maker and model from its tags");

  const iphone = parseUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1");
  assert.deepEqual([iphone.type, iphone.os, iphone.osVersion, iphone.browser, iphone.browserVersion, iphone.model], ["mobile", "iOS", "17.4", "Safari", "17", "iPhone"]);
  ok("iPhone Safari");

  const win = parseUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0");
  assert.deepEqual([win.type, win.os, win.osVersion, win.browser], ["desktop", "Windows", "10/11", "Edge"]);
  ok("Edge on Windows (not mistaken for Chrome)");

  const samsung = parseUserAgent("Mozilla/5.0 (Linux; Android 13; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36");
  assert.deepEqual([samsung.browser, samsung.brand, samsung.model], ["Samsung Internet", "Samsung", "SM-A546E"]);
  ok("Samsung Internet, model from a plain Android User-Agent");

  const tablet = parseUserAgent("Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
  assert.equal(tablet.type, "tablet");
  ok("Android without 'Mobile' is a tablet");

  assert.equal(parseUserAgent("curl/8.4.0").type, "server");
  assert.equal(parseUserAgent("axios/1.13.2").type, "server");
  assert.equal(parseUserAgent("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)").type, "bot");
  assert.equal(parseUserAgent("").type, "");
  ok("programs are 'server', crawlers are 'bot'");
}

console.log("channel");
{
  const none = { source: "", medium: "" };
  const c = (input: Partial<Parameters<typeof classifyChannel>[0]>) =>
    classifyChannel({ utm: none, clickIds: {}, referrer: "", ...input });
  assert.deepEqual(c({ clickIds: { gclid: "abc" } }), { channel: "google_ads", source: "google" });
  assert.deepEqual(c({ utm: { source: "facebook", medium: "cpc" } }), { channel: "meta_ads", source: "facebook" });
  assert.deepEqual(c({ utm: { source: "ig", medium: "paid" } }), { channel: "meta_ads", source: "instagram" });
  assert.deepEqual(c({ clickIds: { msclkid: "x" } }), { channel: "microsoft_ads", source: "bing" });
  assert.deepEqual(c({ utm: { source: "newsletter", medium: "email" } }), { channel: "email", source: "newsletter" });
  assert.deepEqual(c({ utm: { source: "partner-site", medium: "" } }), { channel: "campaign", source: "partner-site" });
  ok("ad click ids and campaign tags");
  assert.deepEqual(c({ referrer: "https://www.google.co.in/" }), { channel: "organic_search", source: "google" });
  assert.deepEqual(c({ referrer: "https://chatgpt.com/" }), { channel: "ai_assistant", source: "chatgpt.com" });
  assert.deepEqual(c({ referrer: "https://gemini.google.com/app" }), { channel: "ai_assistant", source: "gemini.google.com" });
  assert.deepEqual(c({ referrer: "https://l.instagram.com/" }), { channel: "organic_social", source: "instagram" });
  assert.deepEqual(c({ referrer: "https://www.tripadvisor.in/Hotel" }), { channel: "referral", source: "tripadvisor.in" });
  ok("referrers: search, AI assistants, social, other sites");
  assert.deepEqual(c({ referrer: "https://arohapalms.com/villas", pageUrl: "https://www.arohapalms.com/contact" }), { channel: "direct", source: "" });
  ok("a click between the site's own pages is not a source");
  assert.deepEqual(c({ inApp: "Instagram" }), { channel: "organic_social", source: "instagram" });
  assert.deepEqual(c({ clickIds: { fbclid: "x" } }), { channel: "organic_social", source: "facebook" });
  assert.deepEqual(c({}), { channel: "direct", source: "" });
  ok("Instagram's browser with no referrer is Instagram; nothing at all is direct");
}

console.log("IP");
{
  assert.equal(normalizeIp("::ffff:49.37.10.2"), "49.37.10.2");
  assert.equal(normalizeIp("49.37.10.2:51234"), "49.37.10.2");
  assert.equal(normalizeIp("[2405:201::1]"), "2405:201::1");
  assert.equal(normalizeIp("unknown"), "");
  assert.equal(isPublicIp("49.37.10.2"), true);
  for (const ip of ["10.0.0.4", "192.168.1.9", "172.20.0.1", "127.0.0.1", "100.70.1.1", "::1", "fd00::2", "fe80::1"]) assert.equal(isPublicIp(ip), false, ip);
  assert.equal(visitorIp({ "x-forwarded-for": "10.0.0.2, 49.37.10.2, 172.31.0.5" }, "172.31.0.5"), "49.37.10.2");
  assert.equal(visitorIp({}, "::ffff:49.37.10.2"), "49.37.10.2");
  ok("addresses cleaned; private ones skipped; first public forwarded address wins");
}

console.log("what a website sends");
{
  const t = parseTrackingInput({
    utm_source: "google",
    utm_medium: "cpc",
    page_url: "https://arohapalms.com/contact?utm_campaign=goa-winter",
    referrer: "javascript:alert(1)",
    tracking: { visits: "3", pagesViewed: -2, screen: "390x844", firstVisitAt: "2999-01-01", language: "en-IN", landingPage: "https://arohapalms.com/?gclid=g1" },
  });
  assert.equal(t.utm.source, "google");
  assert.equal(t.referrer, "", "javascript: links are dropped");
  assert.equal(t.visits, 3);
  assert.equal(t.pagesViewed, 0);
  assert.equal(t.firstVisitAt, null, "a date in the future is dropped");
  assert.equal(t.screen, "390x844");
  ok("flat and nested fields read, bad values dropped");
}

console.log("lead meta");
{
  const browser = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
  const geo = { city: "Kolkata", region: "West Bengal", regionCode: "WB", country: "India", countryCode: "IN", postalCode: "700001", timezone: "Asia/Kolkata", isp: "Reliance Jio", lat: 22.5, lng: 88.3, source: "ipapi" as const };
  const meta = buildLeadMeta(
    { ip: "49.37.10.2", userAgent: browser, referer: "https://arohapalms.com/contact?utm_source=instagram&utm_medium=social&utm_campaign=reels", origin: "https://arohapalms.com" },
    parseTrackingInput({}),
    geo,
  );
  assert.equal(meta.location.address, "Kolkata, West Bengal, India");
  assert.equal(meta.location.region, "West Bengal");
  assert.equal(meta.page.url, "https://arohapalms.com/contact?utm_source=instagram&utm_medium=social&utm_campaign=reels");
  assert.equal(meta.page.host, "arohapalms.com");
  assert.equal(meta.page.path, "/contact");
  assert.equal(meta.attribution.channel, "organic_social");
  assert.equal(meta.attribution.campaign, "reels");
  assert.equal(meta.device.os, "iOS");
  assert.ok(!("brand" in meta.device) || meta.device.brand === "Apple");
  assert.ok(!("title" in meta.page), "empty values are not stored");
  ok("a browser posting from the page: place, page from Referer, campaign from its address, device");

  // Privacy: the stored lead keeps the network and rough area, not the person's exact address.
  assert.equal(meta.ip, "49.37.10.0", "the IP is stored shortened");
  assert.ok(!("postalCode" in meta.location), "no postal code is stored");
  assert.deepEqual(meta.location.coordinates, { lat: 22.5, lng: 88.3 });
  const precise = buildLeadMeta({ ip: "49.37.10.2", userAgent: browser }, parseTrackingInput({}), { ...geo, lat: 22.57264, lng: 88.36389 });
  assert.deepEqual(precise.location.coordinates, { lat: 22.6, lng: 88.4 }, "coordinates rounded to about 10 km");
  assert.equal(maskIp("49.37.10.2"), "49.37.10.0");
  assert.equal(maskIp("::ffff:49.37.10.2"), "49.37.10.0");
  assert.equal(maskIp("2405:201:c00b:6b9a:1c2d:3e4f:5a6b:7c8d"), "2405:201:c00b::");
  assert.equal(maskIp("2405:201::1"), "2405:201:0::");
  assert.equal(maskIp("not an ip"), "");
  for (const local of ["::1", "127.0.0.1", "192.168.1.9", "10.0.0.4"]) assert.equal(maskIp(local), "", `${local}: a local address isn't stored`);
  ok("privacy: IP shortened (IPv4 /24, IPv6 /48), no postal code, coordinates rounded");

  // The clean-up for leads saved before this: only what needs changing, and nothing twice.
  const id = new (await import("mongoose")).default.Types.ObjectId();
  assert.deepEqual(leadFix({ _id: id, meta: { ip: "49.37.10.2", location: { postalCode: "700001", coordinates: { lat: 22.57264, lng: 88.3 } } } }), {
    $set: { "meta.ip": "49.37.10.0", "meta.location.coordinates.lat": 22.6 },
    $unset: { "meta.location.postalCode": "" },
  });
  assert.equal(leadFix({ _id: id, meta: { ip: "49.37.10.0", location: { coordinates: { lat: 22.6, lng: null } } } }), null, "already clean: no change");
  assert.deepEqual(leadFix({ _id: id, meta: { ip: "not-an-ip" } }), { $set: { "meta.ip": "" } }, "junk in the IP field is cleared");
  ok("clean-up script: shortens old IPs, drops postal codes, rounds coordinates, skips clean leads");

  const server = buildLeadMeta({ ip: "3.6.10.20", userAgent: "axios/1.13.2" }, parseTrackingInput({ name: "A" }));
  assert.equal(server.ip, "", "a server's own address isn't the visitor's");
  assert.equal(server.attribution.channel, undefined, "nothing known: no channel (not 'direct')");
  const forwarded = buildLeadMeta({ ip: "3.6.10.20", userAgent: "axios/1.13.2" }, parseTrackingInput({ ip_address: "49.37.10.2", user_agent: browser, page_url: "https://site.in/a" }));
  assert.equal(forwarded.ip, "49.37.10.0", "a forwarded visitor address is stored shortened too");
  assert.equal(forwarded.device.os, "iOS");
  assert.equal(forwarded.attribution.channel, "direct");
  ok("a server forwarding a visitor: the visitor's address and browser are used");

  assert.deepEqual(compactMeta({ a: "", b: 0, c: null, d: { e: "" }, f: "x", g: new Date(0) }), { f: "x", g: new Date(0) });
  ok("compactMeta keeps only known values");
}

console.log("extra fields");
{
  const known = new Set(["name", "email"]);
  const extra = extraFields({ name: "A", email: "a@b.c", checkIn: "2027-01-02", "a.b": 1, $where: "x", nested: { x: 1 }, utm_source: "g", empty: " " }, known);
  assert.deepEqual(extra, { checkIn: "2027-01-02", a_b: "1", where: "x" });
  assert.deepEqual(safeCustomFields({ "Which.villa": "Caia" }), { Which_villa: "Caia" });
  ok("unknown fields kept as custom fields, Mongo-safe; tracking fields and objects skipped");
}

console.log("place lookup");
{
  const calls: string[] = [];
  const store = new Map<string, unknown>();
  const cache = { get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: never) => void store.set(k, v) };
  const geo = new VisitorGeoService({
    cache,
    fetch: async (ip) => {
      calls.push(ip);
      if (ip === "8.8.4.4") throw new Error("timeout");
      if (ip === "9.9.9.9") return { error: true, reason: "RateLimited" };
      return { city: "Kolkata", region: "West Bengal", region_code: "WB", country_name: "India", country_code: "IN", postal: "700001", timezone: "Asia/Kolkata", org: "Reliance Jio", latitude: 22.5, longitude: 88.3 };
    },
  });
  const kolkata = await geo.lookup("49.37.10.2");
  assert.deepEqual([kolkata.city, kolkata.region, kolkata.country, kolkata.countryCode, kolkata.timezone, kolkata.isp, kolkata.source], ["Kolkata", "West Bengal", "India", "IN", "Asia/Kolkata", "Reliance Jio", "ipapi"]);
  await geo.lookup("49.37.10.2");
  assert.equal(calls.length, 1, "the second lookup of an IP comes from the cache");
  assert.ok([...store.keys()].every((k) => !k.includes("49.37.10.2")), "the cache never holds the full address");
  assert.ok(store.has("geoip:v2:49.37.10.0"), "the cache is keyed by the shortened address");
  ok("ipapi answer mapped and cached");

  assert.equal((await geo.lookup("192.168.1.5")).city, "");
  assert.equal((await geo.lookup("")).city, "");
  assert.equal(calls.length, 1);
  ok("private or missing addresses aren't looked up");

  assert.equal((await geo.lookup("8.8.4.4")).city, "");
  assert.equal((await geo.lookup("8.8.4.4")).city, "");
  assert.equal(calls.filter((ip) => ip === "8.8.4.4").length, 1, "a failed lookup is remembered for a while");
  assert.equal((await geo.lookup("9.9.9.9")).city, "");
  ok("failures and refusals give an empty place and aren't retried at once");

  const cf = await geo.lookup("49.37.10.3", {
    "cloudfront-viewer-country": "IN",
    "cloudfront-viewer-city": "Kolkata",
    "cloudfront-viewer-country-region-name": "West Bengal",
    "cloudfront-viewer-country-region": "WB",
    "cloudfront-viewer-time-zone": "Asia/Kolkata",
  });
  assert.deepEqual([cf.city, cf.region, cf.country, cf.source], ["Kolkata", "West Bengal", "India", "cdn"]);
  const flare = await geo.lookup("49.37.10.4", { "cf-ipcountry": "IN", "cf-ipcity": "Kolkata", "cf-region": "West%20Bengal" });
  assert.deepEqual([flare.city, flare.region, flare.country], ["Kolkata", "West Bengal", "India"]);
  assert.ok(!calls.includes("49.37.10.3") && !calls.includes("49.37.10.4"), "CDN headers need no outside call");
  await geo.lookup("49.38.20.5", { "cloudfront-viewer-country": "US" }, false);
  assert.ok(calls.includes("49.38.20.5"), "a server's CDN headers describe the server, so the visitor's IP is looked up");
  ok("CloudFront and Cloudflare location headers");

  // GEOIP_TEST_IP: a local test gets a place; production never does.
  const asked: string[] = [];
  const kolkataAnswer = async (ip: string) => (asked.push(ip), { city: "Kolkata", country_name: "India", country_code: "IN" });
  const noCache = { get: async () => null, set: async () => undefined };
  const auto = new VisitorGeoService({ cache: noCache, fetch: kolkataAnswer, testIp: () => "auto" });
  assert.equal((await auto.lookup("::1")).city, "Kolkata");
  assert.equal(asked.at(-1), "", "auto asks ipapi about this computer's own connection");
  const fixed = new VisitorGeoService({ cache: noCache, fetch: kolkataAnswer, testIp: () => "49.37.10.2" });
  assert.equal((await fixed.lookup("127.0.0.1")).city, "Kolkata");
  assert.equal(asked.at(-1), "49.37.10.2", "a test IP stands in for the local address");
  await fixed.lookup("8.8.8.8");
  assert.equal(asked.at(-1), "8.8.8.8", "a real visitor address is never replaced");
  const prevEnv = { node: process.env.NODE_ENV, test: process.env.GEOIP_TEST_IP };
  process.env.NODE_ENV = "production";
  process.env.GEOIP_TEST_IP = "auto";
  const prod = new VisitorGeoService({ cache: noCache, fetch: kolkataAnswer });
  assert.equal((await prod.lookup("::1")).city, "", "production ignores GEOIP_TEST_IP");
  if (prevEnv.node === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevEnv.node;
  if (prevEnv.test === undefined) delete process.env.GEOIP_TEST_IP; else process.env.GEOIP_TEST_IP = prevEnv.test;
  ok("GEOIP_TEST_IP: local tests get a place (auto or a set IP); production ignores it");

  const off = new VisitorGeoService({ cache, fetch: async () => ({ city: "X", country_name: "Y" }), enabled: () => false });
  assert.equal((await off.lookup("49.37.10.9")).city, "");
  ok("GEOIP_LOOKUP=off: no outside call");
}

console.log("dashboard origins");
{
  const origins = buildLeadOrigins(
    {
      byChannel: [
        { _id: { channel: "organic_social", source: "webform" }, count: 4, won: 1 },
        { _id: { source: "facebook" }, count: 3 },
        { _id: { channel: "meta_ads", source: "webhook" }, count: 2 },
        { _id: { source: "webform" }, count: 1 },
      ],
      byPlace: [{ _id: { city: "Kolkata", region: "West Bengal", country: "India", countryCode: "IN" }, count: 5 }],
      tracked: [{ n: 6 }],
    },
    10,
  );
  assert.deepEqual(origins.channels, [
    { key: "meta_ads", count: 5, won: 0 },
    { key: "organic_social", count: 4, won: 1 },
    { key: "untracked", count: 1, won: 0 },
  ]);
  assert.equal(origins.places[0].city, "Kolkata");
  assert.equal(origins.tracked, 6);
  ok("Meta lead ads and tracked Meta ads count as one channel; old untracked leads are shown as such");
}

console.log("chat visitor name");
{
  const { conversationService } = await import("../../services/conversations.service.js");
  const { ConversationModel } = await import("../../models/conversations.model.js");
  const ACC = "6a7c854242116e6531df0bcb";
  const chats: Record<string, { _id: string; platform: string; contact: Record<string, string> }> = {
    v1: { _id: "c1", platform: "chatbot", contact: {} },
    v2: { _id: "c2", platform: "chatbot", contact: { name: "Named by a teammate" } },
  };
  const sets: unknown[] = [];
  const lean = <T>(value: T) => ({ sort: () => ({ lean: async () => value }), lean: async () => value });
  (ConversationModel as any).findOne = (filter: { accountId: string; visitorId: string }) => lean(filter.accountId === ACC ? chats[filter.visitorId] ?? null : null);
  (ConversationModel as any).findByIdAndUpdate = (id: string, update: { $set: Record<string, string> }) => {
    sets.push(update.$set);
    const chat = Object.values(chats).find((c) => c._id === id)!;
    return lean({ ...chat, contact: { ...chat.contact, name: update.$set["contact.name"] ?? chat.contact.name, phoneNumber: update.$set["contact.phoneNumber"] ?? chat.contact.phoneNumber } });
  };

  const named = await conversationService.fillVisitorContact(ACC, "v1", { name: "  Sumit   Kumar ", phone: "+91 98765 43210" });
  assert.deepEqual(sets.pop(), { "contact.name": "Sumit Kumar", "contact.phoneNumber": "+91 98765 43210" });
  assert.equal((named as any)?.contact?.name, "Sumit Kumar");
  ok("a visitor's chat takes the name and phone they gave the chatbot");

  assert.equal(await conversationService.fillVisitorContact(ACC, "v2", { name: "Someone else" }), null);
  assert.equal(sets.length, 0);
  ok("a name a teammate already set is kept");

  assert.equal(await conversationService.fillVisitorContact(ACC, "v1", {}), null);
  assert.equal(await conversationService.fillVisitorContact("not-an-id", "v1", { name: "x" }), null);
  assert.equal(await conversationService.fillVisitorContact(ACC, "nobody", { name: "x" }), null);
  ok("nothing to add, a bad workspace or an unknown visitor changes nothing");
}

console.log("lead tracking checks passed");
process.exit(0);
