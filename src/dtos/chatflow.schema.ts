import { z } from "zod";
import { HttpError } from "../utils/http.error.js";

/**
 * Chatflow create / update validation. Only these fields can be written: an update used to spread
 * the whole body into the document, so `accountId`, `organizationId` or `createdBy` could be changed.
 */

export const CHATFLOW_STATUSES = ["draft", "published", "archived"] as const;
export type TChatflowStatus = (typeof CHATFLOW_STATUSES)[number];

const MAX_NODES = 500;
const MAX_EDGES = 2000;

// Nodes and edges keep their editor shape; Mongoose checks the required parts (id, type, position, data).
const NodeSchema = z
  .object({
    id: z.string().trim().min(1).max(100),
    type: z.string().trim().min(1).max(60),
    position: z.object({ x: z.number().finite(), y: z.number().finite() }),
    data: z.record(z.string(), z.unknown()),
  })
  .passthrough();

const EdgeSchema = z
  .object({
    id: z.string().trim().min(1).max(200),
    source: z.string().trim().min(1).max(100),
    target: z.string().trim().min(1).max(100),
  })
  .passthrough();

const name = z.string().trim().min(1, "Give the flow a name").max(120, "Use up to 120 characters");
const description = z.string().trim().max(500, "Use up to 500 characters");

const CreateSchema = z
  .object({
    name,
    description: description.optional(),
    status: z.enum(["draft", "published"]).default("draft"),
    nodes: z.array(NodeSchema).min(1, "Add at least one step").max(MAX_NODES, `Use up to ${MAX_NODES} steps`),
    edges: z.array(EdgeSchema).max(MAX_EDGES).default([]),
  })
  .strip();

const UpdateSchema = z
  .object({
    name,
    description,
    status: z.enum(CHATFLOW_STATUSES),
    nodes: z.array(NodeSchema).min(1, "Add at least one step").max(MAX_NODES, `Use up to ${MAX_NODES} steps`),
    edges: z.array(EdgeSchema).max(MAX_EDGES),
  })
  .partial()
  .strip();

export type TChatflowCreate = z.infer<typeof CreateSchema>;
export type TChatflowUpdate = z.infer<typeof UpdateSchema>;

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const details = result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
  throw HttpError.badRequest(details[0]?.message || "Check the flow and try again", details, "CHATFLOW_INVALID");
}

export const parseChatflowCreate = (body: unknown) => parse(CreateSchema, body);

export const parseChatflowUpdate = (body: unknown) => {
  const data = parse(UpdateSchema, body);
  if (!Object.keys(data).length) throw HttpError.badRequest("Nothing to save", [], "CHATFLOW_INVALID");
  return data;
};

export const isObjectId = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);

/** Search text for a regex: escaped and capped. */
export const chatflowSearch = (value: unknown) => {
  const raw = String(value ?? "").trim().slice(0, 80);
  return raw ? raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "";
};

export const chatflowStatusFilter = (value: unknown): TChatflowStatus | undefined =>
  (CHATFLOW_STATUSES as readonly string[]).includes(String(value)) ? (String(value) as TChatflowStatus) : undefined;

/** Page and limit from the query. No limit keeps the old "every flow" answer (capped at 200). */
export const chatflowPaging = (query: Record<string, unknown>) => {
  const page = Math.max(1, Math.floor(Number(query.page)) || 1);
  const limit = Math.min(200, Math.max(1, Math.floor(Number(query.limit)) || 200));
  return { page, limit };
};
