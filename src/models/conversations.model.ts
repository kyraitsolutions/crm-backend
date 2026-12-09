import mongoose, { Schema } from "mongoose";

const conversationSchema = new Schema(
  {
    accountId: {
      type: Schema.Types.ObjectId,
      ref: "Account",
      required: true,
      index: true,
    },

    visitorId: {
      type: String,
      // required: true,
      index: true,
    },

    identifiers: {
      chatbotId: {
        type: Schema.Types.ObjectId,
        ref: "ChatBot",
        index: true,
      },

      chatFlowId: {
        type: Schema.Types.ObjectId,
        ref: "ChatFlow",
        index: true,
      },

      aiAgentId: {
        type: String,
        default: null,
      },

      whatsappUserId: {
        type: String,
      },

      instagramUserId: {
        type: String,
      },
    },

    contact: {
      name: String,
      phoneNumber: String,
      profilePicture: String,
    },

    platform: {
      type: String,
      enum: [
        "chatbot",
        "whatsapp",
        "instagram",
        "messenger",
        "telegram",
        "email",
      ] as string[],
      required: true,
      index: true,
    },

    status: {
      type: String,
      default: "open",
      index: true,
    },

    lastMessage: {
      messageId: {
        type: String,
        default: null,
      },

      text: {
        type: String,
        default: null,
      },

      type: {
        type: String,
        default: "text",
      },

      from: {
        type: String,
        enum: ["me", "bot", "user", "system"] as string[],
        default: "user",
      },

      createdAt: {
        type: Date,
        default: Date.now,
      },

      updatedAt: {
        type: Date,
        default: Date.now,
      },
    },

    customerLastMessageAt: {
      type: Date,
      default: null,
      index: true,
    },

    customerWindowExpiresAt: {
      type: Date,
      default: null,
      index: true,
    },

    unreadCount: {
      type: Number,
      default: 0,
    },

    tags: {
      type: [
        {
          _id: false,
          label: { type: String, required: true },
          color: { type: String, default: "#84cc16" },
        },
      ],
      default: [],
    },

    score: {
      type: Number,
      default: 0,
    },

    scoreLevel: {
      type: String,
      default: "",
    },

    inboundCount: {
      type: Number,
      default: 0,
    },

    outboundCount: {
      type: Number,
      default: 0,
    },

    followUps: {
      type: [
        {
          note: { type: String, default: "" },
          dueAt: { type: Date, default: null },
          completedAt: { type: Date, default: null },
          createdAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },

    totalMessages: {
      type: Number,
      default: 0,
    },

    isBlocked: {
      type: Boolean,
      default: false,
    },

    isDeleted: {
      type: Boolean,
      default: false,
      index: true,
    },

    metadata: {
      type: Object,
      default: {},
    },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform(_, ret) {
        const row = ret as { id?: unknown; _id?: unknown; __v?: unknown };
        row.id = row._id;
        delete row._id;
        delete row.__v;
        return row;
      },
    },
  },
);

conversationSchema.index({
  visitorId: 1,
  platform: 1,
});

conversationSchema.index({
  accountId: 1,
  updatedAt: -1,
});

// Inbox: a channel's chats, newest first.
conversationSchema.index({ accountId: 1, platform: 1, updatedAt: -1 });
// Reply-window tabs ("Expiring soon" sorts by time left) and the window-alert sweep.
conversationSchema.index({ accountId: 1, customerWindowExpiresAt: 1 });

// Dashboard: open / waiting chats per account.
conversationSchema.index({ accountId: 1, status: 1 });
// Dashboard: chats started in a period, per channel.
conversationSchema.index({ accountId: 1, createdAt: -1 });

export const ConversationModel = mongoose.model(
  "Conversation",
  conversationSchema,
);
