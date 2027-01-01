import type { NextFunction, Request, Response } from "express";

// The API is for Kyra's apps, client websites (chat widget, lead forms, webhooks) and the Meta /
// Google / Razorpay webhooks, never for crawlers. Known AI and scraper crawlers are refused here
// by their user agent, and every answer says "don't index". Plain HTTP clients (axios, curl,
// python-requests) stay allowed: client websites and integrations send leads with them.

/** Crawlers that collect pages for AI training, AI search or AI assistants (case-insensitive). */
export const BLOCKED_BOT_PATTERN = new RegExp(
  [
    "GPTBot",
    "ChatGPT-User",
    "ChatGPT-Browser",
    "OAI-SearchBot",
    "ClaudeBot",
    "Claude-User",
    "Claude-SearchBot",
    "Claude-Web",
    "anthropic-ai",
    "PerplexityBot",
    "Perplexity-User",
    "CCBot",
    "Bytespider",
    "TikTokSpider",
    "meta-externalagent",
    "meta-externalfetcher",
    "FacebookBot",
    "Amazonbot",
    "Applebot",
    "cohere-ai",
    "cohere-training-data-crawler",
    "Diffbot",
    "YouBot",
    "MistralAI-User",
    "DuckAssistBot",
    "AI2Bot",
    "Ai2Bot-Dolma",
    "omgili",
    "webzio",
    "ImagesiftBot",
    "PetalBot",
    "Timpibot",
    "PanguBot",
    "Kangaroo Bot",
    "iaskspider",
    "ChatGLM-Spider",
    "PhindBot",
    "Brightbot",
    "FirecrawlAgent",
    "Crawl4AI",
    "TavilyBot",
    "Scrapy",
    "img2dataset",
    "Novellum",
    "QualifiedBot",
    "SemrushBot-OCOB",
    "bigsur\\.ai",
    "Google-CloudVertexBot",
  ].join("|"),
  "i",
);

export const isBlockedBot = (userAgent: string | undefined) => Boolean(userAgent && BLOCKED_BOT_PATTERN.test(userAgent));

/** Any robot, headless browser or scraping tool: refused on the API docs (only people read them). */
const ANY_BOT = /bot|crawl|spider|slurp|scrape|preview|HeadlessChrome|PhantomJS|Puppeteer|Playwright|Selenium|python-requests|python-urllib|aiohttp|httpx|Go-http-client|libwww-perl|Wget|curl/i;
export const isBlockedOnDocs = (userAgent: string | undefined) => !userAgent || isBlockedBot(userAgent) || ANY_BOT.test(userAgent);

export function botBlock(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
  if (req.path === "/robots.txt") {
    res.type("text/plain").setHeader("Cache-Control", "public, max-age=86400");
    res.send("User-agent: *\nDisallow: /\n");
    return;
  }
  const userAgent = req.get("user-agent");
  // The API docs are for developers in a browser; webhooks and apps never read them.
  if (req.path.startsWith("/api/docs") && isBlockedOnDocs(userAgent)) {
    res.status(403).type("text/plain").send("Forbidden");
    return;
  }
  if (isBlockedBot(userAgent)) {
    res.status(403).type("text/plain").send("Forbidden");
    return;
  }
  next();
}
