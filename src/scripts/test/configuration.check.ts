// Settings › Configuration (statuses) with an in-memory repository (no DB). Run: npm run test:configuration
const { ConfigBootstrapService } = await import("../../services/configBootstrap.service.js");
const { ConfigurationItemDto, parseReorder } = await import("../../dtos/configuration.dto.js");

const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(`FAIL: ${message}`);
  console.log(`  ok  ${message}`);
};
const rejects = async (fn: () => unknown, status: number, message: string) => {
  try {
    await fn();
  } catch (error) {
    const got = (error as { statusCode?: number }).statusCode;
    assert(got === status, `${message} (got ${got}: ${(error as Error).message})`);
    return;
  }
  throw new Error(`FAIL: ${message} (no error)`);
};

const id = (n: number) => n.toString(16).padStart(24, "0");
const config = {
  _id: "c1",
  organizationId: "org-a",
  values: [
    { _id: id(1), key: "open", label: "Open", color: "#22C55E", order: 1, system: true, editable: true, deletable: false },
    { _id: id(2), key: "hot", label: "Hot", color: "#F97316", order: 2, system: false, editable: true, deletable: true },
  ],
};
const calls: string[] = [];
const repo = {
  findById: async (configId: string) => (configId === "c1" ? config : null),
  addItem: async (_: string, item: unknown) => (calls.push(`add ${JSON.stringify(item)}`), config),
  updateItem: async (_: string, itemId: string, dto: unknown) => (calls.push(`update ${itemId} ${JSON.stringify(dto)}`), config),
  removeItem: async (_: string, itemId: string) => (calls.push(`remove ${itemId}`), config),
  reorderItems: async () => (calls.push("reorder"), config),
};
const service = new ConfigBootstrapService(repo as never);

console.log("status input");
await rejects(() => new ConfigurationItemDto({ label: "  " }), 400, "empty name is a 400 (was a 500)");
await rejects(() => new ConfigurationItemDto({ label: "Warm", color: "red" }), 400, "bad colour refused");
const dto = new ConfigurationItemDto({ label: " Follow up ", color: "#3b82f6", system: true, isDefault: true, deletable: false });
assert(dto.label === "Follow up" && dto.color === "#3B82F6", "name trimmed, colour upper-cased");
assert(!("system" in dto) && !("deletable" in dto), "system / deletable can't be set by the client");

console.log("organisation scope");
await rejects(() => service.createConfigItem("org-b", "c1", dto), 404, "another organisation can't add to it");
await rejects(() => service.updateConfigItem("org-b", "c1", id(2), dto), 404, "another organisation can't edit it");
await rejects(() => service.deleteConfigItem("org-b", "c1", id(2)), 404, "another organisation can't delete from it");

console.log("rules");
await service.createConfigItem("org-a", "c1", dto);
assert(calls.at(-1)?.includes('"key":"follow_up"') && calls.at(-1)?.includes('"order":3'), "key made from the name, added at the end");
await rejects(() => service.createConfigItem("org-a", "c1", new ConfigurationItemDto({ label: "hot" })), 409, "duplicate name refused");
await rejects(() => service.updateConfigItem("org-a", "c1", id(2), new ConfigurationItemDto({ label: "OPEN" })), 409, "rename onto another status refused");
await service.updateConfigItem("org-a", "c1", id(1), new ConfigurationItemDto({ label: "New", color: "#000000" }));
assert(calls.at(-1) === `update ${id(1)} {"label":"New","color":"#000000"}`, "system status can be renamed and recoloured");
await rejects(() => service.deleteConfigItem("org-a", "c1", id(1)), 403, "system status can't be deleted");
await service.deleteConfigItem("org-a", "c1", id(2));
assert(calls.at(-1) === `remove ${id(2)}`, "custom status deleted");

console.log("reorder");
await rejects(() => service.reorderConfigItems("org-a", "c1", [{ id: id(1), order: 1 }]), 400, "partial list refused");
await service.reorderConfigItems("org-a", "c1", parseReorder({ items: [{ id: id(2), order: 1 }, { id: id(1), order: 2 }] }));
assert(calls.at(-1) === "reorder", "full list reordered");
await rejects(() => parseReorder({ items: [{ id: "x", order: 1 }] }), 400, "bad ids refused");
console.log("configuration checks passed");
