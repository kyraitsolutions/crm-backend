import { z } from "zod";
import { HttpError } from "../utils/http.error.js";

// Settings › Configuration: one status (lead or conversation). Only the label, colour and
// order can be set; system / editable / deletable / isDefault are the server's. Bad input is a
// 400 with a readable message (was `throw new Error(...)`, a 500).

const ItemSchema = z
  .object({
    label: z.string().trim().min(1, "Enter a status name").max(40, "Keep the status name under 40 characters"),
    color: z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{6}$/, "Choose a colour like #22C55E")
      .transform((value) => value.toUpperCase())
      .optional(),
    order: z.number().int().min(0).max(10_000).optional(),
  })
  .strip();

export type TConfigItemInput = z.infer<typeof ItemSchema>;

export class ConfigurationItemDto {
  label!: string;
  key?: string;
  color?: string;
  order?: number;

  constructor(data: unknown) {
    const parsed = ItemSchema.safeParse(data ?? {});
    if (!parsed.success) {
      throw HttpError.badRequest(parsed.error.issues[0]?.message || "Invalid status", z.flattenError(parsed.error), "CONFIG_ITEM_INVALID");
    }
    Object.assign(this, parsed.data);
  }
}

const ReorderSchema = z.object({
  items: z
    .array(z.object({ id: z.string().regex(/^[a-f0-9]{24}$/i), order: z.number().int().min(0).max(10_000) }))
    .min(1)
    .max(200),
});

export function parseReorder(data: unknown) {
  const parsed = ReorderSchema.safeParse(data ?? {});
  if (!parsed.success) throw HttpError.badRequest("Send the new order of the statuses", z.flattenError(parsed.error), "CONFIG_ORDER_INVALID");
  return parsed.data.items;
}
