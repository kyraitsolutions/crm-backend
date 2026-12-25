import { Schema, model, Types } from "mongoose";

export type TMessageDirection = "inbound" | "outbound";

export type TMessageStatus =
  | "pending"
  | "queued"
  | "sent"
  | "delivered"
  | "read"
  | "failed";

export const MESSAGE_STATUS: TMessageStatus[] = [
  "pending",
  "queued",
  "sent",
  "delivered",
  "read",
  "failed",
];

type TMessageType =
  | "text"
  | "image"
  | "video"
  | "audio"
  | "document"
  | "sticker"
  | "reaction"
  | "location"
  | "contact"
  | "template"
  | "interactive"
  | "question"
  | "unsupported";

export const MESSAGE_TYPES: TMessageType[] = [
  "text",
  "image",
  "video",
  "audio",
  "document",
  "sticker",
  "reaction",
  "location",
  "contact",
  "template",
  "interactive",
  "question",
  "unsupported",
];

type TQuestionInputTypes =
  | "text"
  | "number"
  | "email"
  | "date"
  | "daterange"
  | "time";

export const QUESTION_INPUT_TYPE: TQuestionInputTypes[] = [
  "text",
  "number",
  "email",
  "date",
  "daterange",
  "time",
];

const MessageSchema = new Schema(
  {
    conversationId: {
      type: Types.ObjectId,
      ref: "Conversation",
      required: true,
      index: true,
    },

    chatbotId: {
      type: Types.ObjectId,
      ref: "Chatbot",
      index: true,
    },

    accountId: {
      type: Types.ObjectId,
      ref: "Account",
    },

    messageId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },

    from: {
      type: String,
      required: true,
      enum: ["user", "bot", "agent", "system"],
    },

    body: {
      text: String,
    },

    searchText: {
      type: String,
      default: "",
      index: true,
    },

    context: {
      messageId: String,
      message: String,
    },
    
    reactions: [
      {
        emoji: { type: String, required: true },
        from: { type: String, enum: ["user", "agent", "bot"], default: "user" },
        reactedAt: { type: Date, default: Date.now },
        _id: false,
      },
    ],

    media: {
      type: {
        type: String,
        enum: ["image", "video", "audio", "document", "sticker"],
      },
      /** Set when the file was deleted in Settings › Storage (recycle bin, or for good once link/id are gone); the message stays. */
      removedAt: Date,
      image: {
        id: String,
        link: String,
        caption: String,
        size: Number,
        mimetype: String,
      },
      video: {
        id: String,
        link: String,
        caption: String,
        size: Number,
        mimetype: String,
      },
      document: {
        id: String,
        link: String,
        size: Number,
        filename: String,
        caption: String,
        mimetype: String,
      },
      audio: {
        id: String,
        link: String,
        size: Number,
        filename: String,
        mimetype: String,
        voice: Boolean,
      },
      sticker: {
        id: String,
        link: String,
        mimetype: String,
        animated: Boolean,
      },
    },

    /** A shared location (type "location"); live locations keep their last position. */
    location: {
      latitude: Number,
      longitude: Number,
      name: String,
      address: String,
      url: String,
    },

    /** Shared contact cards (type "contact"), as WhatsApp sends them. */
    contacts: { type: [Schema.Types.Mixed], default: undefined },

    interactive: Schema.Types.Mixed,

    template: {
      name: String,
      language: String,
      category: {
        type: String,
        enum: ["marketing", "utility", "authentication"],
      },
      components: [Schema.Types.Mixed],
    },

    question: {
      inputType: {
        type: String,
        enum: QUESTION_INPUT_TYPE,
      },
      text: String,
    },

    platform: {
      type: String,
      enum: ["whatsapp", "instagram", "chatbot"],
      required: true,
      index: true,
    },

    type: {
      type: String,
      enum: MESSAGE_TYPES,
      required: true,
    },

    direction: {
      type: String,
      enum: ["inbound", "outbound"],
      required: true,
      index: true,
    },

    status: {
      type: String,
      enum: MESSAGE_STATUS,
      default: "pending",
      index: true,
    },

    pricing: {
      billable: {
        type: Boolean,
        default: false,
      },
      pricingModel: {
        type: String,
        enum: ["conversation", "template"],
      },
      category: {
        type: String,
        enum: ["marketing", "utility", "authentication", "service"],
      },
      price: Number,
      currency: {
        type: String,
        default: "INR",
      },
    },

    analytics: {
      sentAt: Date,
      deliveredAt: Date,
      readAt: Date,
      repliedAt: Date,
      clickedAt: Date,
      failedAt: Date,
      responseTimeMs: Number,
      //   retryCount: {
      //     type: Number,
      //     default: 0,
      //   },
    },

    error: {
      code: String,
      message: String,
      title: String,
      details: String,
      href: String,
      raw: Schema.Types.Mixed,
    },

    metadata: {
      source: String,
      campaignId: String,
      workflowId: String,
      nodeId: String,
    },
  },
  {
    timestamps: true,
  },
);

// Inbox: a chat's messages a page at a time, newest first.
MessageSchema.index({ conversationId: 1, createdAt: -1 });

// Dashboard: WhatsApp sent, busiest hours and reply times per account.
MessageSchema.index({ accountId: 1, createdAt: -1 });

MessageSchema.index({
  searchText: "text",
});

export const MessageModel = model("Message", MessageSchema);
