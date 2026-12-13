import { Types, type Model } from "mongoose";

// Settings › Data › Storage: what a workspace keeps, per module (record count and an
// approximate size). The size is the collection's average document size × the workspace's
// count (MongoDB keeps no per-workspace sizes). Counts use the accountId indexes; results are
// cached briefly because the page can be opened often and messages can be large collections.
// Media files: photos, videos, voice notes and documents sent or received in WhatsApp chats or
// uploaded to the media library, and email attachments, with the sizes saved on each (files are in S3 under per-user keys,
// so the database is the only per-workspace record of them).

export type TStorageModule = { key: string; label: string; group: string; count: number; approxBytes: number };
export type TMediaKind = { key: string; label: string; count: number; bytes: number; withSize: number };
export type TStorageSummary = {
  modules: TStorageModule[];
  totals: { records: number; approxBytes: number };
  media: { kinds: TMediaKind[]; totals: { files: number; bytes: number } };
  recycleBin: number;
  updatedAt: string;
};

type TModuleDef = { key: string; label: string; group: string; model: () => Promise<Model<any>> };

const m = <T,>(load: () => Promise<T>, pick: (mod: T) => Model<any>) => async () => pick(await load());

// Loaded on first use (the check script runs without Mongo).
export const STORAGE_MODULES: TModuleDef[] = [
  { key: "leads", label: "Leads", group: "CRM", model: m(() => import("../models/lead.model.js"), (x) => x.LeadModel as Model<any>) },
  { key: "contacts", label: "Contacts", group: "CRM", model: m(() => import("../models/contact.model.js"), (x) => x.ContactModel as Model<any>) },
  { key: "tasks", label: "Tasks", group: "CRM", model: m(() => import("../models/tasks.model.js"), (x) => x.Task as Model<any>) },
  { key: "forms", label: "Lead forms", group: "CRM", model: m(() => import("../models/form.model.js"), (x) => x.FormModel as Model<any>) },
  { key: "conversations", label: "Conversations", group: "Inbox", model: m(() => import("../models/conversations.model.js"), (x) => x.ConversationModel as Model<any>) },
  { key: "messages", label: "Messages", group: "Inbox", model: m(() => import("../models/messages.model.js"), (x) => x.MessageModel as Model<any>) },
  { key: "notes", label: "Conversation notes", group: "Inbox", model: m(() => import("../models/conversation-note.model.js"), (x) => x.ConversationNoteModel as Model<any>) },
  { key: "chatbots", label: "Chatbots", group: "Automation", model: m(() => import("../models/chatbot.model.js"), (x) => x.ChatbotModel as Model<any>) },
  { key: "chatflows", label: "Chatflows", group: "Automation", model: m(() => import("../models/chatflow.model.js"), (x) => x.ChatFlow as Model<any>) },
  { key: "automations", label: "Automations", group: "Automation", model: m(() => import("../models/automation.model.js"), (x) => x.AutomationModel as Model<any>) },
  { key: "emailTemplates", label: "Email templates", group: "Email", model: m(() => import("../models/emailTemplate.js"), (x) => x.EmailTemplateModel as Model<any>) },
  { key: "emailCampaigns", label: "Email campaigns", group: "Email", model: m(() => import("../models/email-campaign.model.js"), (x) => x.EmailCampaignModel as Model<any>) },
  { key: "emailGroups", label: "Email groups", group: "Email", model: m(() => import("../models/email-group.model.js"), (x) => x.EmailGroupModel as Model<any>) },
  { key: "activity", label: "Activity log", group: "System", model: m(() => import("../models/activityLog.model.js"), (x) => x.ActivityLog as Model<any>) },
  { key: "recycleBin", label: "Recycle bin", group: "System", model: m(() => import("../models/recyclebin.model.js"), (x) => x.RecyclebinModel as Model<any>) },
];

export const MEDIA_KINDS = [
  { key: "image", label: "Photos" },
  { key: "video", label: "Videos" },
  { key: "audio", label: "Voice notes & audio" },
  { key: "document", label: "Documents" },
  { key: "emailAttachment", label: "Email attachments" },
] as const;

type TMediaRow = { key: string; count: number; bytes: number; withSize: number };

type Deps = {
  count(model: Model<any>, accountId: string): Promise<number>;
  /** Files per kind (MEDIA_KINDS keys) with the summed size of those that recorded one. */
  media(accountId: string): Promise<TMediaRow[]>;
  avgSize(model: Model<any>): Promise<number>;
  now(): number;
};

const defaultDeps: Deps = {
  count: (model, accountId) => model.countDocuments({ accountId }).exec(),
  avgSize: async (model) => {
    try {
      const [stats] = await model.collection.aggregate([{ $collStats: { storageStats: {} } }]).toArray();
      return Number(stats?.storageStats?.avgObjSize) || 0;
    } catch {
      return 0; // no permission for $collStats: counts still show
    }
  },
  media: async (accountId) => {
    if (!Types.ObjectId.isValid(accountId)) return [];
    const id = new Types.ObjectId(accountId);
    const sized = (path: string) => ({ $cond: [{ $gt: [{ $ifNull: [path, 0] }, 0] }, 1, 0] });
    const size = (path: string) => ({ $ifNull: [path, 0] });
    const [{ MessageModel }, { EmailActivity }, { MediaFileModel }] = await Promise.all([
      import("../models/messages.model.js"),
      import("../models/emailActivity.model.js"),
      import("../models/media-file.model.js"),
    ]);
    const [chat, email, uploads] = await Promise.all([
      MessageModel.aggregate<{ _id: string; count: number; bytes: number; withSize: number }>([
        { $match: { accountId: id, "media.type": { $in: ["image", "video", "audio", "document"] }, "media.removedAt": { $exists: false } } },
        {
          $project: {
            kind: "$media.type",
            size: { $add: [size("$media.image.size"), size("$media.video.size"), size("$media.audio.size"), size("$media.document.size")] },
          },
        },
        { $group: { _id: "$kind", count: { $sum: 1 }, bytes: { $sum: "$size" }, withSize: { $sum: sized("$size") } } },
      ]),
      EmailActivity.aggregate<{ count: number; bytes: number; withSize: number }>([
        { $match: { accountId: id, "attachments.0": { $exists: true } } },
        { $unwind: "$attachments" },
        { $match: { "attachments.deletedAt": { $exists: false } } },
        { $group: { _id: null, count: { $sum: 1 }, bytes: { $sum: size("$attachments.size") }, withSize: { $sum: sized("$attachments.size") } } },
      ]),
      MediaFileModel.aggregate<{ _id: string; count: number; bytes: number }>([
        { $match: { accountId: id, deletedAt: { $exists: false } } },
        { $group: { _id: "$kind", count: { $sum: 1 }, bytes: { $sum: "$size" } } },
      ]),
    ]);
    // Uploaded files add to their kind (they always have a size).
    const merged = new Map(chat.map((row) => [row._id, { ...row }]));
    for (const row of uploads) {
      const prev = merged.get(row._id) ?? { _id: row._id, count: 0, bytes: 0, withSize: 0 };
      merged.set(row._id, { _id: row._id, count: prev.count + row.count, bytes: prev.bytes + row.bytes, withSize: prev.withSize + row.count });
    }
    return [
      ...[...merged.values()].map((row) => ({ key: row._id, count: row.count, bytes: row.bytes, withSize: row.withSize })),
      ...email.map((row) => ({ key: "emailAttachment", count: row.count, bytes: row.bytes, withSize: row.withSize })),
    ];
  },
  now: () => Date.now(),
};

const SIZE_TTL_MS = 60 * 60 * 1000;
const SUMMARY_TTL_MS = 2 * 60 * 1000;

export class StorageService {
  private sizes = new Map<string, { value: number; at: number }>();
  private summaries = new Map<string, { value: TStorageSummary; at: number }>();

  constructor(
    private modules: TModuleDef[] = STORAGE_MODULES,
    private deps: Deps = defaultDeps,
  ) {}

  private async avgSize(key: string, model: Model<any>) {
    const cached = this.sizes.get(key);
    if (cached && this.deps.now() - cached.at < SIZE_TTL_MS) return cached.value;
    const value = await this.deps.avgSize(model);
    this.sizes.set(key, { value, at: this.deps.now() });
    return value;
  }

  /** Drops the cached summary (after a file is uploaded or deleted). */
  forget(accountId: string) {
    this.summaries.delete(accountId);
  }

  async summary(accountId: string, { fresh = false } = {}): Promise<TStorageSummary> {
    const cached = this.summaries.get(accountId);
    if (!fresh && cached && this.deps.now() - cached.at < SUMMARY_TTL_MS) return cached.value;

    const mediaRows = this.deps.media(accountId).catch(() => [] as TMediaRow[]);
    const modules = await Promise.all(
      this.modules.map(async (def) => {
        try {
          const model = await def.model();
          const [count, avg] = await Promise.all([this.deps.count(model, accountId), this.avgSize(def.key, model)]);
          return { key: def.key, label: def.label, group: def.group, count, approxBytes: Math.round(count * avg) };
        } catch {
          return { key: def.key, label: def.label, group: def.group, count: 0, approxBytes: 0 };
        }
      }),
    );
    const rows = await mediaRows;
    const kinds: TMediaKind[] = MEDIA_KINDS.map(({ key, label }) => {
      const row = rows.find((r) => r.key === key);
      return { key, label, count: row?.count ?? 0, bytes: row?.bytes ?? 0, withSize: row?.withSize ?? 0 };
    });
    const value: TStorageSummary = {
      modules,
      media: { kinds, totals: { files: kinds.reduce((sum, k) => sum + k.count, 0), bytes: kinds.reduce((sum, k) => sum + k.bytes, 0) } },
      totals: {
        records: modules.reduce((sum, mod) => sum + mod.count, 0),
        approxBytes: modules.reduce((sum, mod) => sum + mod.approxBytes, 0),
      },
      recycleBin: modules.find((mod) => mod.key === "recycleBin")?.count ?? 0,
      updatedAt: new Date(this.deps.now()).toISOString(),
    };
    this.summaries.set(accountId, { value, at: this.deps.now() });
    return value;
  }
}

export const storageService = new StorageService();
