import type { Model } from "mongoose";

// Settings › Data › Storage: what a workspace keeps, per module (record count and an
// approximate size). The size is the collection's average document size × the workspace's
// count (MongoDB keeps no per-workspace sizes). Counts use the accountId indexes; results are
// cached briefly because the page can be opened often and messages can be large collections.

export type TStorageModule = { key: string; label: string; group: string; count: number; approxBytes: number };
export type TStorageSummary = {
  modules: TStorageModule[];
  totals: { records: number; approxBytes: number };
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

type Deps = {
  count(model: Model<any>, accountId: string): Promise<number>;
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

  async summary(accountId: string, { fresh = false } = {}): Promise<TStorageSummary> {
    const cached = this.summaries.get(accountId);
    if (!fresh && cached && this.deps.now() - cached.at < SUMMARY_TTL_MS) return cached.value;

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
    const value: TStorageSummary = {
      modules,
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
