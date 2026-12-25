// This MessageParser is used to parse WhatsApp incoming messages into a common format that can be matched with existing DB messages schema

import type { TWhatsAppWebhookMessage } from "../../webhooks/types/index.js";

/** Meta sends `mime_type`; the message schema stores `mimetype`. */
const mimeOf = (media?: { mime_type?: string } | null) => media?.mime_type;

class MessageParser {
  parse({
    message,
    from = "user",
    direction = "inbound",
  }: {
    message: TWhatsAppWebhookMessage;
    from?: "agent" | "user";
    direction?: "inbound" | "outbound";
  }) {
    const base = {
      messageId: message.id,
      from: from,
      direction: direction,
      platform: "whatsapp" as const,
      status: "sent",
      searchText: message.text?.body ?? "",
      ...(message.context?.id && {
        context: {
          messageId: message.context.id,
        },
      }),
    };

    switch (message.type) {
      case "text":
        return {
          ...base,
          type: "text",
          body: {
            text: message.text?.body ?? "",
          },
        };

      case "image":
        return {
          ...base,
          searchText: message.image?.caption || message.image?.id || "image",
          type: "image",
          media: {
            type: "image",
            image: {
              id: message.image?.id,
              link: message.image?.link,
              caption: message.image?.caption,
              mimetype: mimeOf(message.image),
            },
          },
        };

      case "video":
        return {
          ...base,
          searchText: (message.video as { caption?: string } | undefined)?.caption || message.video?.id || "video",
          type: "video",
          media: {
            type: "video",
            video: {
              id: message.video?.id,
              link: message.video?.link,
              caption: (message.video as { caption?: string } | undefined)?.caption,
              mimetype: mimeOf(message.video),
            },
          },
        };

      case "audio":
        return {
          ...base,
          type: "audio",
          media: {
            type: "audio",
            audio: {
              id: message.audio?.id,
              link: message.audio?.link,
              mimetype: mimeOf(message.audio),
              // true for a voice note recorded in WhatsApp, false for an audio file.
              voice: (message.audio as { voice?: boolean } | undefined)?.voice,
            },
          },
        };

      case "document":
        return {
          ...base,
          searchText: message.document?.filename || message.document?.id || "document",
          type: "document",
          media: {
            type: "document",
            document: {
              id: message.document?.id,
              link: message.document?.link,
              filename: (message.document as { filename?: string } | undefined)?.filename,
              caption: (message.document as { caption?: string } | undefined)?.caption,
              mimetype: mimeOf(message.document),
            },
          },
        };

      case "interactive": {
        const reply =
          message.interactive?.button_reply?.title ||
          message.interactive?.list_reply?.title ||
          message.interactive?.nfm_reply?.response_json ||
          "";
        return {
          ...base,
          type: "interactive",
          searchText: String(reply),
          body: { text: String(reply) },
          interactive: message.interactive,
        };
      }

      case "button": {
        const text = message.button?.text || message.button?.payload || "";
        return {
          ...base,
          type: "interactive",
          searchText: String(text),
          body: { text: String(text) },
          interactive: {
            type: "button_reply",
            button_reply: {
              id: message.button?.payload || "",
              title: message.button?.text || "",
            },
          },
        };
      }

      case "location": {
        const location = message.location;
        const label = [location?.name, location?.address].filter(Boolean).join(", ");
        const coords = [location?.latitude, location?.longitude].filter((value) => value != null).join(",");
        const text = label || coords || "location";
        return {
          ...base,
          type: "location",
          searchText: text,
          body: { text },
          location,
        };
      }

      case "sticker":
        return {
          ...base,
          searchText: "sticker",
          type: "sticker",
          media: {
            type: "sticker",
            sticker: {
              id: message.sticker?.id,
              link: message.sticker?.link,
              mimetype: mimeOf(message.sticker),
              animated: (message.sticker as { animated?: boolean } | undefined)?.animated,
            },
          },
        };

      case "contacts": {
        const contacts = ((message as { contacts?: unknown[] }).contacts ?? []).slice(0, 20) as {
          name?: { formatted_name?: string };
          phones?: { phone?: string }[];
        }[];
        const text = contacts
          .map((c) => [c.name?.formatted_name, c.phones?.[0]?.phone].filter(Boolean).join(" "))
          .filter(Boolean)
          .join(", ");
        return {
          ...base,
          type: "contact",
          searchText: text || "contact",
          body: { text: text || "Contact" },
          contacts,
        };
      }

      case "reaction":
        return {
          ...base,
          type: "reaction",
          searchText: "",
          body: { text: message.reaction?.emoji ?? "" },
          context: { messageId: message.reaction?.message_id },
        };

      default:
        // Polls, orders, deleted messages…: kept so the chat shows "can't be shown here".
        return {
          ...base,
          type: "unsupported",
          searchText: "",
          body: { text: String(message.type || "") },
        };
    }
  }
}

export const messageParser = new MessageParser();
