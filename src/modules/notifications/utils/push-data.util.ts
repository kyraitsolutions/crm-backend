/**
 * Extra fields a phone push carries so the Kyra app can draw it like a chat app
 * would (name + phone + source, Call / Reply buttons) and open the right screen.
 * All values are strings (FCM data rule); empty ones are left out.
 *
 *   category  lead | chat | followup | alert   (which channel / buttons the app uses)
 *   platform  whatsapp | instagram | chatbot …  (chat only)
 *   name, phone, preview, sourceLabel, unread
 */

export type PushCategory = "lead" | "chat" | "followup" | "alert";

const SOURCE_LABELS: Record<string, string> = {
  meta_ads: "Meta ads",
  google_ads: "Google ads",
  website_form: "Website form",
  chatbot: "Chatbot",
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  manual: "Added manually",
  import: "Import",
  api: "API",
};

export function pushCategoryOf(eventKey: string, entityType?: string | null): PushCategory {
  if (eventKey.startsWith("lead.followup")) return "followup";
  if (eventKey.startsWith("lead.")) return "lead";
  if (eventKey.startsWith("conversation.") || eventKey === "chatbot.handoff") {
    return entityType === "lead" ? "lead" : "chat";
  }
  return "alert";
}

function text(value: unknown): string {
  return value == null ? "" : String(value).trim();
}

export function buildPushData(input: {
  eventKey: string;
  entityType?: string | null;
  source?: string | null;
  payload?: Record<string, unknown>;
  unreadCount?: unknown;
}): Record<string, string> {
  const payload = input.payload || {};
  const category = pushCategoryOf(input.eventKey, input.entityType);
  const source = text(input.source);
  // Chat: unread messages in the conversation (matches the inbox badge), not
  // how many times the bell entry was bumped.
  const unread = Number(payload.unreadCount ?? input.unreadCount);

  const fields: Record<string, string> = {
    category,
    platform: category === "chat" ? text(payload.platform) || source : "",
    name: text(payload.name) || text(payload.contactName),
    phone: text(payload.phone).replace(/[^\d+]/g, ""),
    preview: text(payload.preview).slice(0, 200),
    sourceLabel: category === "lead" ? SOURCE_LABELS[source] || "" : "",
    unread: category === "chat" && unread > 0 ? String(unread) : "",
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value));
}
