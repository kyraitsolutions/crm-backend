import { z } from "zod";
import { HttpError } from "../utils/http.error.js";
import { countryIsoOf, postalCodeProblem } from "../utils/address.util.js";
import { phoneSchema } from "../utils/phone.util.js";

// POST /api/organization/onboarding — one request, one transaction.
// Accepts both the old flat payload (company fields only) and the new one
// (company + profile + goals). Unknown fields are dropped instead of failing with a 500.

export const COMPANY_SIZES = ["1-10", "11-50", "51-200", "201-500", "500+"] as const;
export const WORKSPACE_GOALS = [
  "sales_leads",
  "customer_support",
  "whatsapp_marketing",
  "email_marketing",
  "chatbots",
] as const;

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => value || undefined)
    .optional();

const isUrl = (value: string) => {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname.includes(".");
  } catch {
    return false;
  }
};

/** Empty string → undefined; otherwise a valid http(s) URL (scheme added when missing). */
const url = z
  .string()
  .trim()
  .max(300)
  .transform((value) => (value && !/^https?:\/\//i.test(value) ? `https://${value}` : value))
  .refine((value) => !value || isUrl(value), "Enter a valid website, like https://company.com")
  .transform((value) => value || undefined)
  .optional();

const OnboardingSchema = z.object({
  // Company
  name: z.string().trim().min(1, "Company name is required").max(120),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .refine((value) => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), "Enter a valid company email")
    .transform((value) => value || undefined)
    .optional(),
  industry: text(80),
  companySize: z.enum(COMPANY_SIZES).optional().catch(undefined),
  website: url,
  phone: phoneSchema("company phone number"), // E.164; older clients' "9876543210" still read as India
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter code, like INR")
    .optional()
    .or(z.literal("").transform(() => undefined)),
  taxId: text(30),
  address: z
    .object({
      line1: text(200),
      line2: text(200),
      city: text(100),
      state: text(100),
      country: text(100),
      pincode: text(12),
    })
    .partial()
    // PIN / ZIP checked for the country ("Enter a valid PIN code for India.").
    .superRefine((address, ctx) => {
      const message = postalCodeProblem(address.pincode, countryIsoOf(address.country));
      if (message) ctx.addIssue({ code: "custom", message, path: ["pincode"] });
    })
    .optional(),
  privacyPolicy: url,
  terms: url,

  // Person setting up the workspace (all optional: older clients don't send them)
  firstName: text(60),
  lastName: text(60),
  jobTitle: text(60),
  profilePicture: url,
  profilePhone: phoneSchema("phone number"),

  // Workspace goals
  goals: z
    .array(z.enum(WORKSPACE_GOALS))
    .max(WORKSPACE_GOALS.length)
    .transform((goals) => [...new Set(goals)])
    .optional()
    .catch(undefined),
});

export type OnboardingInput = z.infer<typeof OnboardingSchema>;

export function parseOnboardingRequest(input: unknown): OnboardingInput {
  const parsed = OnboardingSchema.safeParse(input ?? {});
  if (parsed.success) return parsed.data;
  const first = parsed.error.issues[0];
  throw HttpError.badRequest(first?.message || "Invalid onboarding details", z.flattenError(parsed.error), "ONBOARDING_INVALID");
}

// POST /api/organization/:organizationId (Settings › Company details).
// Only the company's own fields: createdBy, email and slug can't be changed here (the old DTO
// let any of them through). A field sent as "" is cleared; a field not sent is left as it is.
const COMPANY_FIELDS = {
  name: true,
  industry: true,
  companySize: true,
  website: true,
  phone: true,
  currency: true,
  taxId: true,
  address: true,
  privacyPolicy: true,
  terms: true,
} as const;

const OrganizationUpdateSchema = OnboardingSchema.pick(COMPANY_FIELDS)
  .partial()
  .extend({
    // Uploaded through the media service, so always an https file URL.
    logoUrl: z
      .string()
      .trim()
      .max(1000)
      .refine((value) => !value || (isUrl(value) && value.startsWith("https://")), "The logo must be an uploaded image")
      .optional(),
  })
  // Was refused unknown fields with a 500 ("Unknown fields: logoUrl"): now they are dropped.
  .strip();

export type OrganizationUpdateInput = Partial<Record<keyof z.infer<typeof OrganizationUpdateSchema>, unknown>>;

export function parseOrganizationUpdate(input: unknown): OrganizationUpdateInput {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  // An empty size was dropped by `.catch` and an unknown one would be too: refuse it instead.
  if (typeof body.companySize === "string" && body.companySize && !(COMPANY_SIZES as readonly string[]).includes(body.companySize)) {
    throw HttpError.badRequest("Choose a company size from the list", { field: "companySize" }, "ORGANIZATION_INVALID");
  }
  const parsed = OrganizationUpdateSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw HttpError.badRequest(first?.message || "Invalid company details", z.flattenError(parsed.error), "ORGANIZATION_INVALID");
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(OrganizationUpdateSchema.shape)) {
    if (!(key in body)) continue;
    const value = (parsed.data as Record<string, unknown>)[key];
    // Sent but empty → clear it (the onboarding rules turn "" into undefined).
    out[key] = value === undefined ? "" : value;
  }
  if ("name" in out && !out.name) throw HttpError.badRequest("Company name is required", { field: "name" }, "ORGANIZATION_INVALID");
  return out as OrganizationUpdateInput;
}
