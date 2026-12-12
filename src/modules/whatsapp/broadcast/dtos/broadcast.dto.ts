import { z } from "zod";
import { HttpError } from "../../../../utils/http.error.js";
import { RETARGET_SEGMENTS, type TRetargetSegment } from "../constants/broadcast.constant.js";
import { VARIABLE_SOURCES, type TCampaignVariable } from "../utils/campaign-template.util.js";
import { parsePhoneInput } from "../../../../utils/phone.util.js";

const objectId = z.string().trim().regex(/^[a-f0-9]{24}$/i, "Invalid id");

const VariableSchema = z
  .object({
    key: z.string().trim().min(1).max(80),
    source: z.enum(VARIABLE_SOURCES),
    value: z.string().trim().max(2000).optional(),
    fallback: z.string().trim().max(200).optional(),
    filename: z.string().trim().max(120).optional(),
  })
  .strip();

const AudienceSchema = z
  .object({
    mode: z.enum(["all", "filters", "contacts", "retarget"]).default("all"),
    contactIds: z.array(objectId).max(100_000).optional(),
    filters: z
      .object({
        source: z.string().trim().max(40).optional(),
        sources: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
        tags: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
        /** Contacts page "select all matching": the contact list's status filter. */
        status: z.string().trim().max(40).optional(),
      })
      .strip()
      .optional(),
    retarget: z
      .object({
        campaignId: objectId,
        segment: z.enum(RETARGET_SEGMENTS),
      })
      .optional(),
  })
  .strip()
  .superRefine((audience, ctx) => {
    if (audience.mode === "retarget" && !audience.retarget) {
      ctx.addIssue({ code: "custom", message: "Pick the campaign and the people to send to again", path: ["retarget"] });
    }
    if (audience.mode === "contacts" && !audience.contactIds?.length) {
      ctx.addIssue({ code: "custom", message: "Pick at least one contact", path: ["contactIds"] });
    }
  });

const CampaignFields = {
  name: z.string().trim().min(1, "Enter a campaign name").max(120, "Keep the campaign name under 120 characters"),
  templateId: objectId,
  audience: AudienceSchema,
  excludeOptedOut: z.boolean(),
  timezone: z.string().trim().max(64),
  variables: z.array(VariableSchema).max(40),
};

const CreateSchema = z.object({
  ...CampaignFields,
  name: CampaignFields.name.optional(),
  templateId: z.string({ error: "Select an approved marketing template" }).trim().regex(/^[a-f0-9]{24}$/i, "Select an approved marketing template"),
  audience: AudienceSchema.default({ mode: "all" }),
  excludeOptedOut: CampaignFields.excludeOptedOut.default(true),
  timezone: CampaignFields.timezone.optional(),
  variables: CampaignFields.variables.default([]),
});

const UpdateSchema = z.object(CampaignFields).partial();

const fail = (error: z.ZodError, fallback: string): never => {
  throw HttpError.badRequest(error.issues[0]?.message || fallback, z.flattenError(error), "CAMPAIGN_INVALID");
};

export type TCampaignInput = z.infer<typeof CreateSchema>;
export type TCampaignUpdate = z.infer<typeof UpdateSchema>;

/** POST /campaigns. Unknown fields are dropped; a bad id or audience is a 400, not a 500. */
export class CreateWhatsAppCampaignDto {
  name?: string;
  templateId!: string;
  audience!: TCampaignInput["audience"];
  excludeOptedOut!: boolean;
  timezone?: string;
  variables!: TCampaignVariable[];

  constructor(data: unknown) {
    const parsed = CreateSchema.safeParse(data ?? {});
    if (!parsed.success) fail(parsed.error, "Check the campaign details");
    Object.assign(this, (parsed as { data: TCampaignInput }).data);
  }
}

/** PATCH /campaigns/:id: any subset of the create fields. */
export function parseCampaignUpdate(data: unknown): TCampaignUpdate {
  const parsed = UpdateSchema.safeParse(data ?? {});
  if (!parsed.success) fail(parsed.error, "Check the campaign details");
  return (parsed as { data: TCampaignUpdate }).data;
}

export function parseRetarget(data: unknown): { segment: TRetargetSegment } {
  const parsed = z.object({ segment: z.enum(RETARGET_SEGMENTS) }).safeParse(data ?? {});
  if (!parsed.success) throw HttpError.badRequest("Choose who to send to again", z.flattenError(parsed.error), "CAMPAIGN_INVALID");
  return parsed.data;
}

/** Search text for a regex: escaped and capped, so "+91 (98" can't break or slow the query. */
export const searchPattern = (value: unknown) => {
  const text = String(value ?? "").trim().slice(0, 80);
  return text ? text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "";
};

export class UpdateWhatsAppOptInDto {
  skipOptedOutCampaigns?: boolean;
  optOut?: { keywords?: string[]; autoReply?: boolean; message?: string };
  optIn?: { keywords?: string[]; autoReply?: boolean; message?: string };

  constructor(data: Record<string, any>) {
    this.skipOptedOutCampaigns = data.skipOptedOutCampaigns;
    this.optOut = data.optOut;
    this.optIn = data.optIn;
  }
}

export class TestWhatsAppCampaignDto {
  templateId?: string;
  campaignId?: string;
  phone: string;
  name?: string;
  countryCode?: string;
  variables?: TCampaignVariable[];

  constructor(data: Record<string, any>) {
    // Checked for its country (400 INVALID_PHONE); the sender strips the "+".
    this.phone = parsePhoneInput(data.phone || data.to, { label: "WhatsApp number", required: true }) as string;
    if (!data.templateId && !data.campaignId) {
      throw HttpError.badRequest("Template or campaign is required for a test send");
    }
    this.templateId = data.templateId;
    this.campaignId = data.campaignId;
    this.name = data.name;
    this.countryCode = data.countryCode;
    if (data.variables !== undefined) {
      const parsed = z.array(VariableSchema).max(40).safeParse(data.variables);
      if (!parsed.success) fail(parsed.error, "Check the template variables");
      this.variables = (parsed as { data: TCampaignVariable[] }).data;
    }
  }
}
