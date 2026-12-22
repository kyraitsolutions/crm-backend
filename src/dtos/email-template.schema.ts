import { z } from "zod";
import { TemplateCategory } from "../enums/email.enum.js";
import { HttpError } from "../utils/http.error.js";

/**
 * Email template create / update validation. Only the fields a user edits can be written;
 * ownership, version and timestamps stay server-side. HTML is cleaned by the service.
 */

export const EMAIL_TEMPLATE_STATUSES = ["draft", "active", "archived"] as const;
export const EMAIL_TEMPLATE_CATEGORIES = Object.values(TemplateCategory) as [string, ...string[]];
const MAX_HTML = 400_000;

const fields = {
  name: z.string().trim().min(1, "Give the template a name").max(120, "Use up to 120 characters for the name"),
  subject: z.string().trim().min(1, "Add a subject line").max(200, "Use up to 200 characters for the subject"),
  preheader: z.string().trim().max(200, "Use up to 200 characters for the preview text"),
  html: z.string().min(1, "Write the email first").max(MAX_HTML, "The template is too large (400 KB max)"),
  text: z.string().max(MAX_HTML),
  category: z.enum(EMAIL_TEMPLATE_CATEGORIES, { message: "Pick a category from the list" }),
  tags: z.array(z.string().trim().min(1).max(40)).max(20),
  status: z.enum(EMAIL_TEMPLATE_STATUSES),
  thumbnail: z.string().trim().max(2000),
};

const CreateSchema = z
  .object({
    ...fields,
    preheader: fields.preheader.optional(),
    text: fields.text.optional(),
    category: fields.category.default("general"),
    tags: fields.tags.optional(),
    status: fields.status.default("active"),
    thumbnail: fields.thumbnail.optional(),
  })
  .strip();

const UpdateSchema = z.object(fields).partial().strip();

export type TEmailTemplateCreate = z.infer<typeof CreateSchema>;
export type TEmailTemplateUpdate = z.infer<typeof UpdateSchema>;

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const details = result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
  throw HttpError.badRequest(details[0]?.message || "Check the template and try again", details, "EMAIL_TEMPLATE_INVALID");
}

export const parseEmailTemplateCreate = (body: unknown) => parse(CreateSchema, body);

export const parseEmailTemplateUpdate = (body: unknown) => {
  const data = parse(UpdateSchema, body);
  if (!Object.keys(data).length) throw HttpError.badRequest("Nothing to save", [], "EMAIL_TEMPLATE_INVALID");
  return data;
};
