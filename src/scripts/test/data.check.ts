// Settings › Data: storage summary and workspace scoping (no DB). Run: npm run test:data
const { StorageService } = await import("../../services/storage.service.js");
const { workspaceOutsideOrg } = await import("../../middleware/authorization.middleware.js");
const { AccountModel } = await import("../../models/accounts.model.js");

const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(`FAIL: ${message}`);
  console.log(`  ok  ${message}`);
};

console.log("storage");
let now = 1_000_000;
let countCalls = 0;
const fake = (name: string) => ({ modelName: name }) as never;
const counts: Record<string, number> = { Lead: 120, Message: 5000, Recycle: 3 };
const service = new StorageService(
  [
    { key: "leads", label: "Leads", group: "CRM", model: async () => fake("Lead") },
    { key: "messages", label: "Messages", group: "Inbox", model: async () => fake("Message") },
    { key: "broken", label: "Broken", group: "System", model: async () => { throw new Error("no model"); } },
    { key: "recycleBin", label: "Recycle bin", group: "System", model: async () => fake("Recycle") },
  ],
  {
    count: async (model: any, accountId) => {
      countCalls++;
      return accountId === "w1" ? counts[model.modelName] ?? 0 : 0;
    },
    avgSize: async (model: any) => (model.modelName === "Message" ? 400 : 1000),
    now: () => now,
  },
);
const first = await service.summary("w1");
assert(first.modules.find((m) => m.key === "leads")?.count === 120, "counts the workspace's records per module");
assert(first.modules.find((m) => m.key === "messages")?.approxBytes === 2_000_000, "size = count × average document size");
assert(first.modules.find((m) => m.key === "broken")?.count === 0, "a failing module shows 0 instead of failing the page");
assert(first.totals.records === 5123 && first.recycleBin === 3, "totals and recycle bin count");
const calls = countCalls;
await service.summary("w1");
assert(countCalls === calls, "cached for a couple of minutes");
await service.summary("w1", { fresh: true });
assert(countCalls > calls, "?fresh=1 recounts");
now += 3 * 60 * 1000;
const before = countCalls;
await service.summary("w1");
assert(countCalls > before, "recounts after the cache expires");
assert((await service.summary("w2")).totals.records === 0, "another workspace has its own numbers");

console.log("workspace scoping");
const ORG = "a".repeat(24);
const accounts: Record<string, unknown> = { ["1".repeat(24)]: { organizationId: ORG }, ["2".repeat(24)]: { organizationId: "b".repeat(24) }, ["3".repeat(24)]: {} };
(AccountModel as any).findById = (id: string) => ({ select: () => ({ lean: async () => accounts[id] ?? null }) });
assert((await workspaceOutsideOrg("1".repeat(24), ORG)) === false, "own workspace passes");
assert((await workspaceOutsideOrg("2".repeat(24), ORG)) === true, "another organization's workspace is refused");
assert((await workspaceOutsideOrg("3".repeat(24), ORG)) === false, "an old workspace without an organization still passes");
assert((await workspaceOutsideOrg("9".repeat(24), ORG)) === false, "unknown workspace: left to the route (404 there)");
assert((await workspaceOutsideOrg("not-an-id", ORG)) === false, "non-id values are not looked up");

console.log("data checks passed");
process.exit(0);
