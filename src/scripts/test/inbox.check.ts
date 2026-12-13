import assert from "node:assert/strict";
import { Types } from "mongoose";

import {
  buildInboxFilter,
  displayName,
  parseInboxListQuery,
  parseInboxMessagesQuery,
  parseInboxNote,
  parseInboxUpdate,
  replyWindow,
  searchRegex,
  snippet,
  windowFilter,
} from "../../dtos/inbox.dto.js";
import { minutesLeftLabel, parseFollowUpCreate, parseFollowUpUpdate, phoneTailRegex, sortFollowUps } from "../../dtos/follow-up.dto.js";
import { HttpError } from "../../utils/http.error.js";

// Inbox rules. Run: npm run test:inbox

const rejects = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof HttpError, "throws an HttpError");
    return;
  }
  assert.fail("expected a 400");
};

// List query: defaults, limits, bad values.
{
  assert.deepEqual(parseInboxListQuery({}), { platform: "all", view: "all", search: "", page: 1, limit: 30, window: "all", within: 3, waiting: true });
  const q = parseInboxListQuery({ platform: "whatsapp", view: "mine", search: "  priya  ", page: "2", limit: "50" });
  assert.deepEqual(q, { platform: "whatsapp", view: "mine", search: "priya", page: 2, limit: 50, window: "all", within: 3, waiting: true });
  assert.equal(parseInboxListQuery({ search: "x".repeat(150) }).search.length, 100);
  rejects(() => parseInboxListQuery({ platform: "fax" }));
  rejects(() => parseInboxListQuery({ view: "everything" }));
  rejects(() => parseInboxListQuery({ limit: "500" }));
}

// Filters per view.
{
  const accountId = new Types.ObjectId().toString();
  const base = buildInboxFilter({ accountId, view: "all" });
  assert.equal(String(base.accountId), accountId);
  assert.equal(base.isDeleted, false);
  assert.equal(base.platform, undefined);
  assert.equal(buildInboxFilter({ accountId, view: "all", platform: "whatsapp" }).platform, "whatsapp");
  assert.equal(buildInboxFilter({ accountId, view: "all", platform: "all" }).platform, undefined);
  assert.deepEqual(buildInboxFilter({ accountId, view: "unread" }).unreadCount, { $gt: 0 });
  assert.equal(buildInboxFilter({ accountId, view: "mine", userId: "u1" })["metadata.liveChat.assigneeId"], "u1");
  // No user: "mine" matches nothing rather than everything.
  assert.equal(buildInboxFilter({ accountId, view: "mine" })["metadata.liveChat.assigneeId"], "__nobody__");
  assert.ok(Array.isArray(buildInboxFilter({ accountId, view: "unassigned" }).$or));
}

// Search is literal text, not a pattern.
{
  const regex = searchRegex("(a+)+$");
  assert.ok(regex.test("x (a+)+$ y"));
  assert.ok(!regex.test("aaaa"));
  assert.ok(searchRegex("PRIYA").test("priya shah"));
}

// WhatsApp 24-hour window.
{
  const now = new Date("2026-12-09T12:00:00Z");
  assert.deepEqual(replyWindow("chatbot", null, now), { state: "none", msLeft: null });
  assert.equal(replyWindow("whatsapp", null, now).state, "expired");
  assert.equal(replyWindow("whatsapp", "2026-12-09T11:00:00Z", now).state, "expired");
  assert.equal(replyWindow("whatsapp", "2026-12-09T13:30:00Z", now).state, "expiring");
  const open = replyWindow("whatsapp", "2026-12-10T09:00:00Z", now);
  assert.equal(open.state, "open");
  assert.equal(open.msLeft, 21 * 3600_000);
  assert.equal(replyWindow("whatsapp", "not a date", now).state, "expired");
}

// Messages page, notes, updates.
{
  assert.deepEqual(parseInboxMessagesQuery({}), { limit: 40 });
  const page = parseInboxMessagesQuery({ before: "2026-12-09T10:00:00.000Z", limit: "20" });
  assert.equal(page.before?.toISOString(), "2026-12-09T10:00:00.000Z");
  rejects(() => parseInboxMessagesQuery({ before: "yesterday" }));
  assert.equal(parseInboxNote({ text: "  Call back tomorrow  " }).text, "Call back tomorrow");
  rejects(() => parseInboxNote({ text: "   " }));
  rejects(() => parseInboxNote({ text: "x".repeat(2001) }));
  assert.deepEqual(parseInboxUpdate({ assigneeId: null }), { assigneeId: null });
  assert.equal(parseInboxUpdate({ status: "closed" }).status, "closed");
  assert.equal(parseInboxUpdate({ isBlocked: true }).isBlocked, true);
  rejects(() => parseInboxUpdate({}));
  rejects(() => parseInboxUpdate({ assigneeId: "not-an-id" }));
}

// Small helpers.
{
  assert.equal(displayName("Ananya", "Rao", "a@x.com"), "Ananya Rao");
  assert.equal(displayName(null, null, "a@x.com"), "a@x.com");
  assert.equal(displayName(), "Teammate");
  assert.equal(snippet("Hello, could you share the pricing for the Growth plan please?", "pricing", 10), "…share the pricing for the G…");
  assert.equal(snippet("short", "zzz"), "short");
}

// Reply-window tabs
{
  const now = new Date("2026-04-28T12:00:00Z");
  const q = parseInboxListQuery({});
  assert.equal(q.window, "all");
  assert.equal(q.within, 3);
  assert.equal(q.waiting, true);
  assert.equal(parseInboxListQuery({ window: "expiring", within: "12", waiting: "false" }).waiting, false);
  rejects(() => parseInboxListQuery({ within: "5" }));
  rejects(() => parseInboxListQuery({ window: "soon" }));
  assert.equal(windowFilter({ window: "all", within: 3, waiting: true, now }), null);
  assert.deepEqual(windowFilter({ window: "active", within: 3, waiting: true, now }), { platform: { $in: ["whatsapp", "instagram"] }, customerWindowExpiresAt: { $gt: now } });
  assert.deepEqual(windowFilter({ window: "expiring", within: 1, waiting: true, now }), {
    platform: { $in: ["whatsapp", "instagram"] },
    customerWindowExpiresAt: { $gt: now, $lte: new Date("2026-04-28T13:00:00Z") },
    "lastMessage.from": "user",
  });
  assert.equal("lastMessage.from" in (windowFilter({ window: "expiring", within: 3, waiting: false, now }) as object), false);
  assert.deepEqual((windowFilter({ window: "expired", within: 3, waiting: true, now }) as { $or: unknown }).$or, [{ customerWindowExpiresAt: { $lte: now } }, { customerWindowExpiresAt: null }]);
  assert.equal(replyWindow("instagram", new Date("2026-04-28T20:00:00Z"), now).state, "open");
  assert.equal(replyWindow("chatbot", null, now).state, "none");
}

// Follow-ups
{
  const now = new Date("2026-04-28T12:00:00Z");
  const ok = parseFollowUpCreate({ dueAt: "2026-04-29T04:30:00.000Z", title: " Call back " }, now);
  assert.equal(ok.title, "Call back");
  assert.equal(ok.dueAt.toISOString(), "2026-04-29T04:30:00.000Z");
  assert.equal(parseFollowUpCreate({ dueAt: "2026-04-29T10:00:00+05:30" }, now).title, "");
  rejects(() => parseFollowUpCreate({ dueAt: "2026-04-28T10:00:00Z" }, now)); // past
  rejects(() => parseFollowUpCreate({ dueAt: "2027-06-01T10:00:00Z" }, now)); // > a year
  rejects(() => parseFollowUpCreate({ dueAt: "tomorrow" }, now));
  rejects(() => parseFollowUpCreate({ dueAt: "2026-04-29T04:30:00Z", assigneeId: "nope" }, now));
  rejects(() => parseFollowUpUpdate({}));
  assert.equal(parseFollowUpUpdate({ done: true }).done, true);

  const re = phoneTailRegex("+91 98200 11223")!;
  for (const stored of ["919820011223", "+919820011223", "9820011223", "98200 11223", "+91-98200-11223"]) assert.ok(re.test(stored), stored);
  assert.ok(!re.test("9820011224"));
  assert.ok(!re.test("98200112234"));
  assert.equal(phoneTailRegex("123"), null);
  assert.equal(phoneTailRegex(".*"), null);

  const sorted = sortFollowUps([
    { id: "done-old", done: true, dueAt: null, completedAt: "2026-04-01T00:00:00Z" },
    { id: "later", done: false, dueAt: "2026-05-02T00:00:00Z" },
    { id: "done-new", done: true, dueAt: null, completedAt: "2026-04-20T00:00:00Z" },
    { id: "soon", done: false, dueAt: "2026-04-29T00:00:00Z" },
  ]);
  assert.deepEqual(sorted.map((x) => x.id), ["soon", "later", "done-new", "done-old"]);

  assert.equal(minutesLeftLabel(new Date("2026-04-28T12:45:00Z"), now), "45 min");
  assert.equal(minutesLeftLabel(new Date("2026-04-28T13:30:00Z"), now), "1h 30m");
  assert.equal(minutesLeftLabel(new Date("2026-04-28T14:00:00Z"), now), "2h");
}

console.log("inbox checks passed");
