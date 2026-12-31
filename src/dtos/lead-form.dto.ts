import { Types } from "mongoose";
import { z } from "zod";

import { HttpError } from "../utils/http.error.js";
import { checkPhone } from "../utils/phone.util.js";

// Lead forms: what an owner may save (builder) and what a visitor may submit (public form).
// A form has the built-in fields (name, email, phone, company, message: each on or off) and up
// to 20 custom fields. A submission is checked against the form itself, so a visitor can only
// send the fields the form shows, in the shape it asks for.

export const FIELD_TYPES = ["text", "textarea", "email", "phone", "dropdown", "checkbox", "consent"] as const;
export type TFieldType = (typeof FIELD_TYPES)[number];

export const BUILT_IN_KEYS = ["name", "email", "phone", "company", "message"] as const;
const RESERVED = new Set<string>([...BUILT_IN_KEYS, "phoneNumber", "website", "_id", "id"]);
export const MAX_CUSTOM_FIELDS = 20;
// The app used "link"; the model calls it "open_website".
const CTA = ["phone", "whatsapp", "sms", "email", "open_website"] as const;

/** "Budget (INR)" → "budget_inr" */
export const fieldKey = (label: string) =>
  label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "field";

/** "Request a demo" → "request-a-demo" */
export const formSlug = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "lead-form";

const customFieldSchema = z
  .object({
    label: z.string().trim().min(1, "Give every field a label.").max(80, "Keep field labels under 80 characters."),
    key: z.string().trim().max(40).optional().nullable(),
    type: z.enum(FIELD_TYPES).catch("text").default("text"),
    required: z.boolean().optional().default(false),
    placeholder: z.string().trim().max(120).optional().nullable(),
    options: z.array(z.string().trim().min(1).max(80)).max(30, "Up to 30 choices.").optional().default([]),
  })
  .transform((field) => ({
    label: field.label,
    key: fieldKey(field.key || field.label),
    type: field.type,
    required: field.type === "consent" ? true : field.required,
    placeholder: field.placeholder || "",
    options: field.type === "dropdown" ? [...new Set(field.options)] : [],
  }))
  .superRefine((field, ctx) => {
    if (field.type === "dropdown" && !field.options.length) ctx.addIssue({ code: "custom", message: `Add at least one choice to “${field.label}”.` });
  });

const headerImage = z
  .string()
  .trim()
  .max(500)
  .refine((value) => !value || /^https:\/\/\S+$/i.test(value), "Use an https:// image link.");

const formSchema = z.object({
  formTitle: z.string().trim().min(1, "Give the form a title.").max(120, "Keep the title under 120 characters."),
  formDescription: z.string().trim().max(500).optional().default(""),
  headerImage: headerImage.optional().default(""),
  formName: z.string().trim().max(60).optional().nullable(),
  status: z.boolean().optional(),
  formFields: z
    .object({
      name: z.boolean().optional().default(true),
      email: z.boolean().optional().default(true),
      phoneNumber: z.boolean().optional().default(true),
      company: z.boolean().optional().default(false),
      message: z.boolean().optional().default(false),
      customFields: z.array(customFieldSchema).max(MAX_CUSTOM_FIELDS, `Up to ${MAX_CUSTOM_FIELDS} extra fields.`).optional().default([]),
    })
    .superRefine((fields, ctx) => {
      if (!fields.email && !fields.phoneNumber) ctx.addIssue({ code: "custom", message: "Keep email or phone on, so you can reach the lead." });
      const seen = new Set<string>();
      for (const field of fields.customFields) {
        if (RESERVED.has(field.key)) ctx.addIssue({ code: "custom", message: `“${field.label}” clashes with a built-in field. Rename it.` });
        if (seen.has(field.key)) ctx.addIssue({ code: "custom", message: `Two fields are both called “${field.label}”.` });
        seen.add(field.key);
      }
    }),
  successMessage: z.string().trim().max(500).optional().default("Thanks! We'll be in touch soon."),
  successCTA: z.preprocess((value) => (value === "link" ? "open_website" : value || undefined), z.enum(CTA).optional()),
  successCTADestination: z.string().trim().max(300).optional().default(""),
  redirectUrl: z
    .string()
    .trim()
    .max(500, "Keep the thank-you page link under 500 characters.")
    .refine((value) => !value || /^https?:\/\/[^\s/]+\.[^\s]+$/i.test(value), "Use a full link to your thank-you page, starting with https://")
    .optional()
    .default(""),
  buttonText: z.string().trim().max(40).optional().default("Submit"),
  ownerId: z
    .string()
    .trim()
    .refine((value) => !value || Types.ObjectId.isValid(value), "Choose a team member.")
    .optional()
    .nullable()
    .transform((value) => value || null),
});

export type TLeadFormInput = z.infer<typeof formSchema>;

const fail = (error: z.ZodError, code: string) => {
  const issue = error.issues[0];
  return HttpError.badRequest(issue?.message || "The form is not valid.", { field: issue?.path?.join(".") }, code);
};

/** Builder → saved form. New forms get a name from the title. */
export const parseLeadFormCreate = (raw: unknown): TLeadFormInput & { formName: string } => {
  const parsed = formSchema.safeParse(raw ?? {});
  if (!parsed.success) throw fail(parsed.error, "INVALID_LEAD_FORM");
  return { ...parsed.data, formName: formSlug(parsed.data.formName || parsed.data.formTitle) };
};

/** Builder edits: only what was sent (the list's on/off switch sends just `status`). */
export const parseLeadFormUpdate = (raw: unknown): Partial<TLeadFormInput> => {
  const body = (raw ?? {}) as Record<string, unknown>;
  const parsed = formSchema.partial().safeParse(body);
  if (!parsed.success) throw fail(parsed.error, "INVALID_LEAD_FORM");
  // .partial() keeps defaults for keys that were not sent; drop them.
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(parsed.data)) if (key in body) out[key] = (parsed.data as Record<string, unknown>)[key];
  if (typeof out.formName === "string") out.formName = formSlug(out.formName);
  if (!Object.keys(out).length) throw HttpError.badRequest("Nothing to change.", undefined, "INVALID_LEAD_FORM");
  return out as Partial<TLeadFormInput>;
};

// ---------- public form ----------

export type TPublicField = { key: string; label: string; type: TFieldType; required: boolean; placeholder: string; options: string[] };

type TStoredForm = {
  formFields?: {
    name?: boolean;
    email?: boolean;
    phoneNumber?: boolean;
    company?: boolean;
    message?: boolean;
    customFields?: { label?: string; key?: string; type?: string; required?: boolean; placeholder?: string; options?: string[] }[];
  };
};

/** The fields a visitor sees, in order. Old forms (no `type`) read as short text. */
export const publicFields = (form: TStoredForm): TPublicField[] => {
  const f = form.formFields ?? {};
  const out: TPublicField[] = [];
  const field = (key: string, label: string, type: TFieldType, required: boolean, placeholder = "") => out.push({ key, label, type, required, placeholder, options: [] });
  if (f.name !== false) field("name", "Full name", "text", true, "Your name");
  if (f.email !== false) field("email", "Work email", "email", false, "name@example.com");
  if (f.phoneNumber !== false) field("phone", "Phone", "phone", false);
  if (f.company) field("company", "Company", "text", false, "Company name");
  for (const custom of f.customFields ?? []) {
    if (!custom?.label) continue;
    const type = (FIELD_TYPES as readonly string[]).includes(custom.type || "") ? (custom.type as TFieldType) : "text";
    out.push({
      key: fieldKey(custom.key || custom.label),
      label: custom.label,
      type,
      required: type === "consent" || !!custom.required,
      placeholder: custom.placeholder || "",
      options: type === "dropdown" ? (custom.options ?? []).filter(Boolean) : [],
    });
  }
  if (f.message) field("message", "Message", "textarea", false, "How can we help?");
  return out;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export type TSubmission = {
  name: string;
  email: string;
  phone: string;
  company: string;
  message: string;
  customFields: Record<string, string | boolean>;
};

/**
 * A visitor's answers → lead fields. Collects every problem, so the form can mark all of them:
 * throws 400 INVALID_SUBMISSION with `details.fields = { key: message }`.
 */
export const parseSubmission = (fields: TPublicField[], raw: unknown): TSubmission => {
  const values = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const errors: Record<string, string> = {};
  const out: TSubmission = { name: "", email: "", phone: "", company: "", message: "", customFields: {} };

  for (const field of fields) {
    const value = values[field.key];
    if (field.type === "checkbox" || field.type === "consent") {
      const checked = value === true || value === "true" || value === "on";
      if (field.required && !checked) errors[field.key] = field.type === "consent" ? "Please tick this box to continue." : `Tick “${field.label}”.`;
      out.customFields[field.key] = checked;
      continue;
    }
    const text = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
    const max = field.type === "textarea" ? 5000 : 300;
    if (!text) {
      if (field.required) errors[field.key] = `Enter ${field.label.toLowerCase()}.`;
      continue;
    }
    if (text.length > max) {
      errors[field.key] = `Keep this under ${max} characters.`;
      continue;
    }
    let clean = text;
    if (field.type === "email") {
      if (!EMAIL.test(text)) {
        errors[field.key] = "Enter a valid email address.";
        continue;
      }
      clean = text.toLowerCase();
    } else if (field.type === "phone") {
      const checked = checkPhone(text);
      if (!checked.ok) {
        errors[field.key] = checked.message;
        continue;
      }
      clean = checked.e164;
    } else if (field.type === "dropdown" && !field.options.includes(text)) {
      errors[field.key] = "Pick one of the choices.";
      continue;
    }
    if ((BUILT_IN_KEYS as readonly string[]).includes(field.key)) out[field.key as keyof Omit<TSubmission, "customFields">] = clean;
    else out.customFields[field.key] = clean;
  }

  const askedEmail = fields.some((f) => f.key === "email");
  const askedPhone = fields.some((f) => f.key === "phone");
  if ((askedEmail || askedPhone) && !out.email && !out.phone && !errors.email && !errors.phone) {
    const message = askedEmail && askedPhone ? "Enter an email or a phone number." : askedEmail ? "Enter your email." : "Enter your phone number.";
    if (askedEmail) errors.email = message;
    if (askedPhone) errors.phone = message;
  }

  if (Object.keys(errors).length) {
    throw HttpError.badRequest(Object.values(errors)[0], { fields: errors }, "INVALID_SUBMISSION");
  }
  return out;
};
