import { Schema, model } from "mongoose";

/**
 * Inbox timeline entries that are not channel messages: internal notes written by the
 * team (never sent to the customer) and events such as "Conversation assigned to Aanya".
 * Kept apart from messages so WhatsApp sending, counts and the dashboard are unaffected.
 */
const conversationNoteSchema = new Schema(
  {
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    conversationId: { type: Schema.Types.ObjectId, ref: "Conversation", required: true },
    kind: { type: String, enum: ["note", "event"], default: "note" },
    text: { type: String, required: true, maxlength: 2000 },
    authorId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    authorName: { type: String, default: "" },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform(_, ret) {
        const row = ret as { id?: unknown; _id?: unknown };
        row.id = row._id;
        delete row._id;
        return row;
      },
    },
  },
);

// A conversation's timeline, newest first.
conversationNoteSchema.index({ conversationId: 1, createdAt: -1 });

export const ConversationNoteModel = model("ConversationNote", conversationNoteSchema);
