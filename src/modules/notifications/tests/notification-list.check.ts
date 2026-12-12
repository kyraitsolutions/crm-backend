// npm run test:notification-list — notification list visibility, page query parsing,
// module grouping and the browser-side preference channels.
import { parsePageQuery } from "../utils/page-query.util.js";
import { moduleOf, visibleTo } from "../../../repositories/notification.repository.js";
import { isPreferenceChannel, PREFERENCE_CHANNELS } from "../types/notification-config.types.js";

const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(message);
};

const ORG = "665000000000000000000001";
const USER = "665000000000000000000002";

// Visibility: shared + mine only; no user → shared only.
const mine = visibleTo(ORG, USER) as any;
assert(mine.organizationId === ORG, "scoped to the organization");
assert(JSON.stringify(mine.$or) === JSON.stringify([{ recipientId: null }, { recipientId: USER }]), "shared or mine");
assert((visibleTo(ORG, null) as any).recipientId === null, "no user: shared only");
assert((visibleTo(ORG, "not-an-id") as any).recipientId === null, "bad user id: shared only");

// Page query: none → legacy list; values clamped; unknown module dropped.
assert(parsePageQuery({}) === null, "no page params keeps the bell list");
const q = parsePageQuery({ page: "0", limit: "500", module: "hack", unread: "1", q: "  x".repeat(80) } as any)!;
assert(q.page === 1, "page falls back to 1");
assert(q.limit === 50, "limit capped at 50");
assert(q.module === undefined, "unknown module ignored");
assert(q.unreadOnly === true, "unread=1");
assert((q.search || "").length <= 100, "search capped at 100 chars");
assert(parsePageQuery({ module: "leads" } as any)!.module === "leads", "known module kept");

// Module grouping for rows with and without `module`.
assert(moduleOf({ module: "campaigns", eventKey: "lead.created" }) === "campaigns", "module wins");
assert(moduleOf({ eventKey: "lead.assigned" }) === "leads", "lead.* → leads");
assert(moduleOf({ eventKey: "chatbot.handoff" }) === "conversations", "chatbot.* → conversations");
assert(moduleOf({ eventKey: "whatsapp.quality_changed" }) === "system", "whatsapp.* → system");
assert(moduleOf({ type: "new_lead" }) === "leads", "legacy new_lead");
assert(moduleOf({ type: "message" }) === "conversations", "legacy message");

// Preference channels.
assert(PREFERENCE_CHANNELS.join() === "in_app,email,popup,sound,browser", "channels");
assert(isPreferenceChannel("sound") && !isPreferenceChannel("sms"), "channel check");

console.log("notification-list checks passed");
