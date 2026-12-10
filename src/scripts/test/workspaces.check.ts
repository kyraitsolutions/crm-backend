import assert from "node:assert/strict";
import type { Request } from "express";
import { Types } from "mongoose";

import { CreateAccountDto, UpdateAccountDto, cleanWorkspaceEmail, cleanWorkspaceName } from "../../dtos/account.dto.js";
import { AccountModel } from "../../models/accounts.model.js";
import { accountGuard } from "../../modules/integrations/middleware/account-guard.js";

// Settings › Workspaces: create / rename input checks and the organisation guard used by
// GET / PUT / DELETE /account/:accountId. No database (the lookup is stubbed).
// Run: npm run test:workspaces

const code = (fn: () => unknown) => {
  try {
    fn();
    return "ok";
  } catch (error) {
    return (error as { code?: string }).code ?? "ERROR";
  }
};

// Names: trimmed, inner spaces collapsed, 2–60 characters.
assert.equal(cleanWorkspaceName("  Acme   Sales "), "Acme Sales");
assert.equal(cleanWorkspaceName("A"), null);
assert.equal(cleanWorkspaceName("x".repeat(61)), null);
assert.equal(cleanWorkspaceName(42), null);
// Emails: lower-cased and checked.
assert.equal(cleanWorkspaceEmail(" Sales@Acme.COM "), "sales@acme.com");
assert.equal(cleanWorkspaceEmail("nope"), null);
assert.equal(cleanWorkspaceEmail({ $gt: "" }), null);

// Create: both fields, no extras; errors are 400 WORKSPACE_INVALID (they were plain 500s).
assert.deepEqual({ ...new CreateAccountDto({ accountName: " Acme ", email: "A@b.co" }) }, { accountName: "Acme", email: "a@b.co" });
assert.equal(code(() => new CreateAccountDto({ accountName: "Acme" })), "WORKSPACE_INVALID");
assert.equal(code(() => new CreateAccountDto({ accountName: "Acme", email: "a@b.co", organizationId: "x" })), "WORKSPACE_INVALID");
assert.equal(code(() => new CreateAccountDto(null)), "WORKSPACE_INVALID");

// Update: either field, at least one.
assert.deepEqual(JSON.parse(JSON.stringify(new UpdateAccountDto({ accountName: "New name" }))), { accountName: "New name" });
assert.equal(code(() => new UpdateAccountDto({})), "WORKSPACE_INVALID");
assert.equal(code(() => new UpdateAccountDto({ email: "bad" })), "WORKSPACE_INVALID");
assert.equal(code(() => new UpdateAccountDto({ status: "suspended" })), "WORKSPACE_INVALID");

// Guard: another organisation's workspace → 404; own → next().
const MINE = new Types.ObjectId().toString();
const THEIRS = new Types.ObjectId().toString();
const ACCOUNT = new Types.ObjectId().toString();
(AccountModel as unknown as { findById: unknown }).findById = () => ({ select: () => ({ lean: async () => ({ organizationId: MINE }) }) });

const run = (organizationId: string, accountId = ACCOUNT) =>
  new Promise<unknown>((resolve) => {
    const req = { params: { accountId }, body: {}, user: { organizationId } } as unknown as Request;
    void accountGuard("params")(req, {} as never, (error?: unknown) => resolve(error ?? "next"));
  });

async function main() {
  assert.equal(await run(MINE), "next");
  const refused = (await run(THEIRS)) as { statusCode?: number; status?: number; code?: string };
  assert.equal(refused.code, "ACCOUNT_NOT_FOUND");
  assert.notEqual(await run(MINE, "not-an-id"), "next");
  console.log("workspaces: all checks passed");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
