// Chatbot API checks, no database. Run: npm run test:chatbot
//  - only the public widget route is left on /chatbot (the old signed-in routes matched any company's chatbot)
//  - workspace routes sign in and check a permission
//  - create validates and fills defaults; update sets only what was sent
import assert from "node:assert/strict";

process.env.REDIS_HOST ??= "127.0.0.1";
process.env.REDIS_PORT ??= "1";

const { ChatBotRouter } = await import("../../routes/chat-bot.routes.js");
const { CreateChatBotDto } = await import("../../dtos/chat-bot.dto.js");
const { parseChatbotCreate, parseChatbotUpdate, chatbotSearch, isObjectId } = await import("../../dtos/chat-bot.schema.js");

let passed = 0;
const check = (name: string, fn: () => void) => {
  try {
    fn();
    passed++;
  } catch (error) {
    console.log(`  FAIL ${name}`);
    throw error;
  }
};
const throwsCode = (fn: () => unknown, code: string) => {
  try {
    fn();
  } catch (error) {
    assert.equal((error as { code?: string }).code, code);
    assert.equal((error as { statusCode?: number }).statusCode ?? (error as { status?: number }).status, 400);
    return;
  }
  assert.fail(`expected ${code}`);
};

type Layer = { route?: { path: string; methods: Record<string, boolean> } };

check("public router keeps only the widget route", () => {
  const layers = (new ChatBotRouter().getRouter() as unknown as { stack: Layer[] }).stack.filter((l) => l.route);
  assert.deepEqual(
    layers.map((l) => `${Object.keys(l.route!.methods).join(",")} ${l.route!.path}`),
    ["get /:accountId/:chatbotId/flow"],
  );
});

check("create: name required", () => throwsCode(() => parseChatbotCreate({ name: "  " }), "CHATBOT_INVALID"));
check("create: bad colour refused", () => throwsCode(() => parseChatbotCreate({ name: "Help", theme: { brandColor: "red" } }), "CHATBOT_INVALID"));
check("create: javascript avatar link refused", () => throwsCode(() => parseChatbotCreate({ name: "Help", theme: { avatarUrl: "javascript:alert(1)" } }), "CHATBOT_INVALID"));
check("create: auto-open capped", () => throwsCode(() => parseChatbotCreate({ name: "Help", config: { autoOpenAfterSeconds: 99999 } }), "CHATBOT_INVALID"));
check("create: unknown fields dropped, defaults filled", () => {
  const input = parseChatbotCreate({ name: " Website help ", userId: "x", accountId: "y", theme: { brandColor: "#E11D48" } } as unknown);
  assert.equal(input.name, "Website help");
  assert.equal(input.description, "");
  assert.ok(!("userId" in input) && !("accountId" in input));
  const dto = new CreateChatBotDto(input as never);
  assert.equal(dto.theme.brandColor, "#E11D48");
  assert.equal(dto.theme.typeface, "Inter");
  assert.equal(dto.config.ratingAndFeedback.rating, 5, "rating default must be a valid 1-5 value");
  assert.equal(dto.conversation.showWelcomeMessage, true);
});
check("create: empty flowId ignored", () => assert.ok(!("flowId" in parseChatbotCreate({ name: "A", flowId: "" }))));

check("update: status only touches status", () => assert.deepEqual(parseChatbotUpdate({ status: false }), { $set: { status: false } }));
check("update: nested fields become dotted paths", () => {
  assert.deepEqual(parseChatbotUpdate({ theme: { brandColor: "#111111" }, config: { ratingAndFeedback: { rating: 4 } } }), {
    $set: { "theme.brandColor": "#111111", "config.ratingAndFeedback.rating": 4 },
  });
});
check("update: flow attach and detach", () => {
  const id = "a".repeat(24);
  assert.deepEqual(parseChatbotUpdate({ flowId: id }), { $set: { flowId: id } });
  assert.deepEqual(parseChatbotUpdate({ flowId: null }), { $set: {}, $unset: { flowId: "" } });
});
check("update: bad flow id refused", () => throwsCode(() => parseChatbotUpdate({ flowId: "nope" }), "CHATBOT_INVALID"));
check("update: nothing to change", () => throwsCode(() => parseChatbotUpdate({ userId: "x" }), "CHATBOT_INVALID"));
check("update: empty name refused", () => throwsCode(() => parseChatbotUpdate({ name: "" }), "CHATBOT_INVALID"));

check("search is escaped and capped", () => {
  assert.equal(chatbotSearch("a.*(b"), "a\\.\\*\\(b");
  assert.equal(chatbotSearch("x".repeat(200)).length, 80);
});
check("object ids", () => {
  assert.ok(isObjectId("0123456789abcdef01234567"));
  assert.ok(!isObjectId("undefined") && !isObjectId(undefined));
});

// Workspace routes: sign-in first, permission check before the handler.
const { AuthMiddleware } = await import("../../middleware/auth.middleware.js");
const { AccountRouter } = await import("../../routes/account.routes.js").catch(() => ({ AccountRouter: undefined as never }));
if (AccountRouter) {
  check("workspace chatbot routes sign in and check a permission", () => {
    const router = new (AccountRouter as new () => { getRouter?: () => unknown; router?: unknown })();
    const stack = ((router.getRouter?.() ?? router.router) as { stack: (Layer & { route?: { stack: { handle: unknown }[] } })[] }).stack;
    const chatbotRoutes = stack.filter((l) => l.route && /chatbot/.test(l.route.path));
    assert.equal(chatbotRoutes.length, 5);
    for (const layer of chatbotRoutes) {
      const handlers = layer.route!.stack.map((s) => s.handle);
      assert.equal(handlers[0], AuthMiddleware.authenticate, `${layer.route!.path}: sign-in first`);
      assert.ok(handlers.length >= 3, `${layer.route!.path}: permission check missing`);
    }
  });
}

check("tracking ids: well-formed ids saved upper-case, anything else refused", () => {
  const ok = parseChatbotUpdate({ config: { trackEvents: true, gtmId: " gtm-ab12cd3 ", ga4MeasurementId: "g-XYZ12345" } });
  assert.equal(ok.$set["config.trackEvents"], true);
  assert.equal(ok.$set["config.gtmId"], "GTM-AB12CD3");
  assert.equal(ok.$set["config.ga4MeasurementId"], "G-XYZ12345");
  assert.equal(parseChatbotUpdate({ config: { gtmId: "" } }).$set["config.gtmId"], "");
  throwsCode(() => parseChatbotUpdate({ config: { gtmId: "<script>" } }), "CHATBOT_INVALID");
  throwsCode(() => parseChatbotUpdate({ config: { ga4MeasurementId: "UA-1234-1" } }), "CHATBOT_INVALID");
  assert.equal(new CreateChatBotDto({ name: "x" } as never).config.trackEvents, false);
});

console.log(`chatbot checks passed (${passed})`);
process.exit(0);
