// Chatflow API checks, no database. Run: npm run test:chatflow
//  - every route signs in and checks a permission; the old id-only routes find the flow's workspace first
//  - create / update accept only name, description, status, nodes, edges (no accountId / organizationId)
//  - search is escaped; paging has caps
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

process.env.REDIS_HOST ??= "127.0.0.1";
process.env.REDIS_PORT ??= "1";

const express = (await import("express")).default;
const { ChatFlowRouter } = await import("../../routes/chatflow.route.js");
const { parseChatflowCreate, parseChatflowUpdate, chatflowSearch, chatflowPaging, chatflowStatusFilter, isObjectId } = await import("../../dtos/chatflow.schema.js");

let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try {
    await fn();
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

type Handle = ((...args: unknown[]) => unknown) & { name: string };
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: { handle: Handle; name: string }[] } };
const routes = (new ChatFlowRouter().getRouter() as unknown as { stack: Layer[] }).stack.filter((l) => l.route).map((l) => l.route!);
const key = (r: NonNullable<Layer["route"]>) => `${Object.keys(r.methods).join(",")} ${r.path}`;
const NODE = { id: "n1", type: "chat", position: { x: 0, y: 0 }, data: { type: "chat", label: "Start", payload: {} } };

await check("routes: the expected set, every one scoped to a workspace", () => {
  assert.deepEqual(routes.map(key).sort(), [
    "delete /:accountId/flow/:chatflowId",
    "delete /:chatflowId",
    "get /:accountId",
    "get /:accountId/flow/:chatflowId",
    "post /:accountId/create",
    "post /:accountId/flow/:chatflowId/duplicate",
    "post /:accountId/generate",
    "put /:accountId/flow/:chatflowId",
    "put /:chatflowId",
  ]);
});
await check("routes: sign-in first, a permission check before the handler", () => {
  for (const r of routes) {
    assert.ok(r.stack.length >= 3, `${key(r)} has auth, permission and handler`);
    assert.match(r.stack[0].handle.toString(), /authorization|token|Unauthorized|jwt/i, `${key(r)} starts with sign-in`);
  }
});
await check("routes: old id-only routes look up the flow's workspace before the permission check", () => {
  for (const r of routes.filter((x) => x.path === "/:chatflowId")) {
    assert.equal(r.stack.length, 4, key(r));
    assert.match(r.stack[1].handle.name, /resolveFlowAccount/, `${key(r)} resolves the workspace second`);
  }
});

await check("express: a workspace id set by an earlier handler reaches the permission check", async () => {
  const app = express();
  app.put(
    "/:chatflowId",
    (req, _res, next) => {
      (req.params as Record<string, string>).accountId = "acc-of-flow";
      next();
    },
    (req, res) => {
      res.json({ accountId: (req.params as Record<string, string>).accountId ?? null });
    },
  );
  const server = http.createServer(app).listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/abc`, { method: "PUT" });
    assert.deepEqual(await res.json(), { accountId: "acc-of-flow" });
  } finally {
    server.close();
  }
});

await check("create: name and a first step required", () => {
  throwsCode(() => parseChatflowCreate({ name: " ", nodes: [NODE] }), "CHATFLOW_INVALID");
  throwsCode(() => parseChatflowCreate({ name: "Welcome", nodes: [] }), "CHATFLOW_INVALID");
  throwsCode(() => parseChatflowCreate({ name: "Welcome", nodes: [{ id: "x" }] }), "CHATFLOW_INVALID");
});
await check("create: only flow fields kept; draft by default; archived not allowed", () => {
  const input = parseChatflowCreate({ name: " Welcome ", nodes: [NODE], accountId: "a".repeat(24), organizationId: "b", createdBy: "c", version: 99 } as unknown);
  assert.equal(input.name, "Welcome");
  assert.equal(input.status, "draft");
  assert.deepEqual(input.edges, []);
  for (const k of ["accountId", "organizationId", "createdBy", "version"]) assert.ok(!(k in input), `${k} dropped`);
  throwsCode(() => parseChatflowCreate({ name: "W", nodes: [NODE], status: "archived" }), "CHATFLOW_INVALID");
});
await check("create: node extras kept (editor data survives)", () => {
  const input = parseChatflowCreate({ name: "W", nodes: [{ ...NODE, width: 220, selected: true }] });
  assert.equal((input.nodes[0] as Record<string, unknown>).width, 220);
});
await check("create: too many steps refused", () => throwsCode(() => parseChatflowCreate({ name: "W", nodes: Array.from({ length: 501 }, (_, i) => ({ ...NODE, id: `n${i}` })) }), "CHATFLOW_INVALID"));

await check("update: only what was sent; workspace fields can't move the flow", () => {
  assert.deepEqual(parseChatflowUpdate({ status: "archived" }), { status: "archived" });
  assert.deepEqual(parseChatflowUpdate({ name: "New", accountId: "a".repeat(24), organizationId: "x" } as unknown), { name: "New" });
});
await check("update: nothing to change / empty name / bad status refused", () => {
  throwsCode(() => parseChatflowUpdate({ accountId: "a".repeat(24) }), "CHATFLOW_INVALID");
  throwsCode(() => parseChatflowUpdate({ name: "" }), "CHATFLOW_INVALID");
  throwsCode(() => parseChatflowUpdate({ status: "live" }), "CHATFLOW_INVALID");
});

await check("search is escaped and capped; status filter knows the three statuses", () => {
  assert.equal(chatflowSearch("a.*(b"), "a\\.\\*\\(b");
  assert.equal(chatflowSearch("x".repeat(200)).length, 80);
  assert.equal(chatflowStatusFilter("published"), "published");
  assert.equal(chatflowStatusFilter("$ne"), undefined);
});
await check("paging: no limit keeps the old 'all flows' answer, capped", () => {
  assert.deepEqual(chatflowPaging({}), { page: 1, limit: 200 });
  assert.deepEqual(chatflowPaging({ page: "3", limit: "20" }), { page: 3, limit: 20 });
  assert.deepEqual(chatflowPaging({ page: "-1", limit: "100000" }), { page: 1, limit: 200 });
});
await check("ids: only 24-hex ids reach Mongo (no CastError 500)", () => {
  assert.ok(isObjectId("a".repeat(24)));
  assert.ok(!isObjectId("abc") && !isObjectId({ $ne: null }));
});

console.log(`chatflow checks passed (${passed})`);
process.exit(0);
