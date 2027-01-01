import assert from "node:assert/strict";

import { isBlockedBot, isBlockedOnDocs } from "../../middleware/bot-block.middleware.js";

// AI crawlers are refused; browsers, Google, Meta, payment webhooks and plain HTTP clients are not.
// Run: npm run test:bot-block

const blocked = [
  "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)",
  "Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
  "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
  "Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
  "CCBot/2.0 (https://commoncrawl.org/faq/)",
  "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
  "Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)",
  "Scrapy/2.11 (+https://scrapy.org)",
];
const allowed = [
  undefined,
  "",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  "AdsBot-Google (+http://www.google.com/adsbot.html)",
  "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
  "facebookexternalua",
  "Razorpay-Webhook/v1",
  "axios/1.7.2",
  "python-requests/2.32.3",
  "curl/8.5.0",
  "Dart/3.5 (dart:io)",
  "okhttp/4.12.0",
];

for (const ua of blocked) assert.equal(isBlockedBot(ua), true, `should block: ${ua}`);
for (const ua of allowed) assert.equal(isBlockedBot(ua), false, `should allow: ${ua}`);

// API docs: people only (no bots, scripts or headless browsers).
assert.equal(isBlockedOnDocs("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"), false);
for (const ua of [undefined, "curl/8.5.0", "python-requests/2.32.3", "Mozilla/5.0 (compatible; Googlebot/2.1)", "Mozilla/5.0 HeadlessChrome/131.0", "GPTBot/1.2"]) {
  assert.equal(isBlockedOnDocs(ua), true, `docs should block: ${ua}`);
}

console.log("bot-block checks passed");
