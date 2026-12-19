import { z } from "zod";
import { HttpError } from "../utils/http.error.js";

/**
 * Chatbot create / update validation. Create fills defaults through CreateChatBotDto; update only
 * changes the fields sent (a status switch or a flow attach used to reset every setting to defaults).
 */

const objectId = z.string().trim().regex(/^[a-f0-9]{24}$/i, "Invalid id");
const hex = z.string().trim().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i, "Use a colour like #E11D48");
const text = (max: number) => z.string().trim().max(max);

const ThemeSchema = z
  .object({
    brandColor: hex,
    contrastColor: hex,
    backgroundColor: hex,
    messageColor: hex,
    userMessageColor: hex,
    typeface: text(60).min(1),
    fontSize: z.number().int().min(10).max(30),
    fontWeight: z.enum(["thin", "light", "normal", "medium", "semibold", "bold"]),
    avatarStyle: z.enum(["bubble", "square", "round", "rounded"]),
    avatarUrl: z.union([z.literal(""), z.url({ protocol: /^https?$/ }).max(2000)]),
    showAvatar: z.boolean(),
    roundedCorners: z.boolean(),
    borderWidth: z.number().min(0).max(10),
    borderColor: hex,
    widgetPosition: z.enum(["bottom-right", "bottom-left", "top-right", "top-left"]),
    showLauncher: z.boolean(),
    launcherLabel: text(120),
    launcherSize: z.number().int().min(24).max(200),
    messageAlignment: z.enum(["left", "center", "right"]),
    showTimestamps: z.boolean(),
    animationStyle: z.enum(["slide", "fade", "none"]),
    shadowIntensity: z.number().min(0).max(100),
    opacity: z.number().min(0).max(100),
    customCSS: z.string().max(5000),
  })
  .partial()
  .strip();

const ConfigSchema = z
  .object({
    enableWidgetMessage: z.boolean(),
    language: z.enum(["english", "hindi"]),
    enableRantingAndFeedback: z.boolean(),
    ratingAndFeedback: z.object({ rating: z.number().int().min(1).max(5), feedback: text(500) }).partial().strip(),
    chat_transcript: z.boolean(),
    enableVoiceNote: z.boolean(),
    responseInterval: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    initiateChatbot: z.enum(["immediate", "action"]),
    showBranding: z.boolean(),
    autoOpenAfterSeconds: z.number().int().min(0).max(3600).nullable(),
    // Only well-formed ids: the widget loads Google's tag for them on the customer's website.
    trackEvents: z.boolean(),
    gtmId: z.union([z.literal(""), z.string().trim().toUpperCase().regex(/^GTM-[A-Z0-9]{4,12}$/, "Use a GTM-XXXXXXX container id")]),
    ga4MeasurementId: z.union([z.literal(""), z.string().trim().toUpperCase().regex(/^G-[A-Z0-9]{4,15}$/, "Use a G-XXXXXXXXXX measurement id")]),
    brandLabelText: text(80),
    enableBrandLabel: z.boolean(),
    showTypingIndicator: z.boolean(),
  })
  .partial()
  .strip();

const ConversationSchema = z
  .object({
    showWelcomeMessage: z.boolean(),
    welcomeMessage: text(500),
    fallbackMessage: text(500),
    thankyouMessage: text(500),
    waitingMessage: text(500),
  })
  .partial()
  .strip();

const BaseSchema = z
  .object({
    name: text(80).min(1, "Give the chatbot a name"),
    description: text(500),
    status: z.boolean(),
    flowId: z.union([objectId, z.literal(""), z.null()]),
    theme: ThemeSchema,
    config: ConfigSchema,
    conversation: ConversationSchema,
  })
  .strip();

const CreateSchema = BaseSchema.partial().required({ name: true });
const UpdateSchema = BaseSchema.partial();

export type TChatbotInput = z.infer<typeof CreateSchema>;

function fail(error: z.ZodError, fallback: string): never {
  const first = error.issues[0];
  const where = first?.path?.join(".");
  throw HttpError.badRequest(first ? `${where ? `${where}: ` : ""}${first.message}` : fallback, z.flattenError(error), "CHATBOT_INVALID");
}

/** Create: validated fields (defaults are added by CreateChatBotDto). */
export function parseChatbotCreate(body: unknown): TChatbotInput & { flowId?: string } {
  const parsed = CreateSchema.safeParse(body ?? {});
  if (!parsed.success) fail(parsed.error, "Check the chatbot details");
  const { flowId, ...rest } = parsed.data;
  return { ...rest, description: rest.description ?? "", ...(flowId ? { flowId } : {}) };
}

/**
 * Update: a Mongo update that sets only what was sent, e.g. { status: false } or
 * { "theme.brandColor": "#E11D48" }. An empty or null flowId detaches the flow.
 */
export function parseChatbotUpdate(body: unknown): { $set: Record<string, unknown>; $unset?: Record<string, ""> } {
  const parsed = UpdateSchema.safeParse(body ?? {});
  if (!parsed.success) fail(parsed.error, "Check the chatbot details");
  const data = parsed.data;
  const $set: Record<string, unknown> = {};
  const $unset: Record<string, ""> = {};

  const flatten = (value: unknown, prefix: string) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, inner] of Object.entries(value)) if (inner !== undefined) flatten(inner, `${prefix}.${key}`);
    } else $set[prefix] = value;
  };

  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (key === "flowId") {
      if (value) $set.flowId = value;
      else $unset.flowId = "";
    } else if (key === "theme" || key === "config" || key === "conversation") flatten(value, key);
    else $set[key] = value;
  }

  if (!Object.keys($set).length && !Object.keys($unset).length) throw HttpError.badRequest("Nothing to change", undefined, "CHATBOT_INVALID");
  return Object.keys($unset).length ? { $set, $unset } : { $set };
}

export const isObjectId = (value: unknown) => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);

/** Search text for a regex: escaped and capped. */
export const chatbotSearch = (value: unknown) => {
  const raw = String(value ?? "").trim().slice(0, 80);
  return raw ? raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "";
};
