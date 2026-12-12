// API docs (/api/docs): every $ref resolves and every {param} in a path is declared. Run: npm run test:docs
const { swaggerSpec } = await import("../../docs/swagger.js");

let failures = 0;
const fail = (message: string) => {
  failures++;
  console.log(`  FAIL ${message}`);
};

const schemas = (swaggerSpec.components as { schemas?: Record<string, unknown> }).schemas ?? {};
const walk = (node: unknown, where: string) => {
  if (!node || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node)) {
    if (key === "$ref" && typeof value === "string") {
      const name = value.replace("#/components/schemas/", "");
      if (!(name in schemas)) fail(`${where}: missing schema ${value}`);
    } else walk(value, where);
  }
};

const methods = ["get", "post", "put", "patch", "delete"];
let operations = 0;
for (const [route, item] of Object.entries(swaggerSpec.paths as Record<string, Record<string, any>>)) {
  const declared = route.match(/\{(\w+)\}/g)?.map((p) => p.slice(1, -1)) ?? [];
  for (const method of methods) {
    const op = item[method];
    if (!op) continue;
    operations++;
    const where = `${method.toUpperCase()} ${route}`;
    const inPath = (op.parameters ?? []).filter((p: any) => p.in === "path").map((p: any) => p.name);
    for (const name of declared) if (!inPath.includes(name)) fail(`${where}: {${name}} not in parameters`);
    if (!op.tags?.length) fail(`${where}: no tag`);
    if (!op.responses) fail(`${where}: no responses`);
    walk(op, where);
  }
}
const tags = new Set((swaggerSpec.tags as { name: string }[]).map((t) => t.name));
for (const required of ["Incoming webhook", "Webhook tokens", "Sign-in", "Company", "Configuration", "Automations", "WhatsApp campaigns"]) {
  if (!tags.has(required)) fail(`tag ${required} missing`);
}
if (!("/webhook/{accountId}/lead" in (swaggerSpec.paths as object))) fail("incoming webhook path missing");

console.log(`  ${operations} operations checked`);
if (failures) {
  console.log(`docs checks failed (${failures})`);
  process.exit(1);
}
console.log("docs checks passed");
process.exit(0);
