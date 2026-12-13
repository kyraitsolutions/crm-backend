import assert from "node:assert/strict";
import type { Request } from "express";
import { Types } from "mongoose";

import { AccountModel } from "../../models/accounts.model.js";
import { AuthMiddleware } from "../../middleware/auth.middleware.js";
import { WhatsappAccountRouter } from "../../modules/whatsapp/routes/whatsapp-account.route.js";
import { WhatsappCannedMessageRouter } from "../../modules/whatsapp/routes/whatsapp-canned.route.js";

// Every WhatsApp account and saved-reply route: sign-in first, then the workspace must belong
// to the caller's organisation (before any permission check, which lets owners through).
// No database: the workspace lookup is stubbed. Run with Redis / Mongo pointed nowhere:
//   REDIS_HOST=127.0.0.1 REDIS_PORT=1 DATABASE_URL=mongodb://127.0.0.1:1/none npx tsx src/scripts/test/whatsapp-routes.check.ts

const MINE = new Types.ObjectId().toString();
const THEIRS = new Types.ObjectId().toString();
const ACCOUNT = new Types.ObjectId().toString();

// The workspace belongs to organisation MINE.
(AccountModel as unknown as { findById: unknown }).findById = () => ({ select: () => ({ lean: async () => ({ organizationId: MINE }) }) });

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } };

async function runGuard(handle: (...a: unknown[]) => unknown, organizationId: string) {
  const req = { params: { accountId: ACCOUNT }, body: {}, user: { organizationId } } as unknown as Request;
  return new Promise<unknown>((resolve) => {
    const out = handle(req, {}, (error?: unknown) => resolve(error ?? "next"));
    void Promise.resolve(out).catch(resolve);
  });
}

async function main() {
  const routers = { "whatsapp account": new WhatsappAccountRouter().getRouter(), "saved replies": new WhatsappCannedMessageRouter().getRouter() };
  let checked = 0;
  for (const [name, router] of Object.entries(routers)) {
    const layers = (router as unknown as { stack: Layer[] }).stack.filter((l) => l.route);
    assert.ok(layers.length > 0, `${name}: no routes found`);
    for (const layer of layers) {
      const route = layer.route!;
      const label = `${name} ${Object.keys(route.methods).join(",").toUpperCase()} ${route.path}`;
      const handlers = route.stack.map((s) => s.handle);
      assert.equal(handlers[0], AuthMiddleware.authenticate, `${label}: sign-in must come first`);

      const other = (await runGuard(handlers[1], THEIRS)) as { statusCode?: number; status?: number; code?: string };
      assert.notEqual(other, "next", `${label}: another organisation got through`);
      assert.equal(other?.statusCode ?? other?.status, 404, `${label}: should be 404 for another organisation`);

      assert.equal(await runGuard(handlers[1], MINE), "next", `${label}: own workspace refused`);
      assert.ok(handlers.length >= 4, `${label}: needs a permission check before the handler`);
      checked++;
    }
  }
  console.log(`ok  whatsapp routes: ${checked} routes check sign-in, workspace and permission`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
