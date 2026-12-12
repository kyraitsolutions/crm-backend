import { z } from "zod";
import { HttpError } from "../utils/http.error.js";
import { WORKSPACE_GOALS } from "./onboarding.dto.js";

// PUT /organization/onboarding/draft. A draft is unfinished by nature: every field is
// optional and only bounded (length, known keys). Real validation runs at onboarding.
const text = (max: number) => z.string().max(max).optional().catch(undefined);

const OnboardingDraftSchema = z.object({
  step: z.number().int().min(0).max(2).catch(0),
  personal: z
    .object({
      firstName: text(60),
      lastName: text(60),
      phone: text(30),
      jobTitle: text(60),
      profilePicture: text(500),
    })
    .default({}),
  company: z
    .object({
      name: text(120),
      industry: text(80),
      companySize: text(20),
      website: text(300),
      taxId: text(30),
      currency: text(3),
      line1: text(200),
      line2: text(200),
      city: text(100),
      state: text(100),
      pincode: text(12),
      country: text(100),
      privacyPolicy: text(300),
      terms: text(300),
      countryChosen: z.boolean().optional().catch(undefined),
    })
    .default({}),
  goals: z
    .array(z.string())
    .max(WORKSPACE_GOALS.length)
    .transform((goals) => [...new Set(goals.filter((g) => (WORKSPACE_GOALS as readonly string[]).includes(g)))])
    .default([])
    .catch([]),
});

export type OnboardingDraftInput = z.infer<typeof OnboardingDraftSchema>;

export function parseOnboardingDraft(input: unknown): OnboardingDraftInput {
  const parsed = OnboardingDraftSchema.safeParse(input ?? {});
  if (parsed.success) return parsed.data;
  throw HttpError.badRequest("Invalid onboarding draft", z.flattenError(parsed.error), "ONBOARDING_DRAFT_INVALID");
}
