import { Document, model, Schema } from "mongoose";

export interface LeadNote {
  activitySource: "phone_call" | "message" | "note" | "email" | "whatsapp";
  attachment: string;
  message: string;
  createdBy?: Schema.Types.ObjectId | string;
  createdAt: Date;
}

export interface Lead extends Document {
  userId?: Schema.Types.ObjectId | string;
  accountId: Schema.Types.ObjectId | string;
  name: string;
  email: string;
  phone: string;
  mobile: string;
  message: string;
  description: string;
  company: string;
  title: string;
  website: string;
  customFields: Record<string, any>;

  stage: string;
  status: "active" | "inactive" | "pending";

  source: {
    name: {
      type: String;
      enum: [
        "chatbot",
        "website",
        "google_ads",
        "whatsapp",
        "facebook",
        "instagram",
        "webform",
        "manual",
        "webhook",
        "import",
      ];
    };
    url?: string;
    formId?: string;
    chatbotId?: string;
    pageId?: string;
    leadgenId?: string;
    adId?: string;
    adgroupId?: string;
    campaignId?: string;
    createdTime?: Date | null;
    /** Incoming webhook: the API token that sent it (Settings › Webhooks). */
    webhookId?: string;
  };

  assignedTo?: string;
  tags?: string[];
  notes: LeadNote[];
  attachments: string[];

  meta: {
    ip: string;
    userAgent: string;
    location: {
      address: string;
      country: string;
      city: string;
      region?: string;
      regionCode?: string;
      countryCode?: string;
      postalCode?: string;
      timezone?: string;
      isp?: string;
      /** cdn | ipapi: how the place was found. */
      source?: string;
      coordinates: {
        lat: number | null;
        lng: number | null;
      };
    };
    // Where an outside lead came from (lead form, chat widget, webhook): utils/lead-tracking.util.ts.
    device?: { type?: string; browser?: string; browserVersion?: string; os?: string; osVersion?: string; brand?: string; model?: string; inApp?: string };
    page?: { url?: string; title?: string; host?: string; path?: string; referrer?: string; landingPage?: string };
    attribution?: {
      channel?: string;
      source?: string;
      medium?: string;
      campaign?: string;
      term?: string;
      content?: string;
      gclid?: string;
      fbclid?: string;
      msclkid?: string;
      ttclid?: string;
      firstTouch?: { source?: string; medium?: string; campaign?: string; landingPage?: string; referrer?: string; at?: Date | null };
    };
    visitor?: { firstVisitAt?: Date | null; visits?: number; pagesViewed?: number; language?: string; timezone?: string; screen?: string };
  };

  score?: number;
  scoreLevel?: string;
  scoreFactors?: string[];
  scoreUpdatedAt?: Date;
  convertedAt?: Date;
  conversionSource?: string;

  isDeleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Schema.Types.ObjectId | string;

  createdAt: Date;
  updatedAt: Date;
}

const leadNoteSchema = new Schema(
  {
    activitySource: {
      type: String,
      enum: ["phone_call", "message", "note", "email", "whatsapp"],
      default: "note",
    },
    attachment: String,
    message: {
      type: String,
      required: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    _id: true,
    id: false,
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

const leadSchema = new Schema<Lead>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User" },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },

    // ✅ All string fields default to "" so they always exist in DB
    name: { type: String, default: "" },
    email: { type: String, lowercase: true, trim: true, default: "" },
    phone: { type: String, trim: true, default: "" },
    mobile: { type: String, trim: true, default: "" },
    message: { type: String, default: "" },
    description: { type: String, default: "" },
    company: { type: String, default: "" },
    title: { type: String, default: "" },
    website: { type: String, default: "" },
    customFields: {
      type: Map,
      of: Schema.Types.Mixed,
      default: {},
    },
    stage: {
      type: String,
      default: "new",
    },
    status: {
      type: String,
      enum: ["active", "inactive", "pending"],
      default: "active",
      set: (v: string) => v?.toLowerCase(),
    },
    source: {
      // ✅ required removed — handled by DTO default ("manual")
      // ✅ enum expanded to match all sources used across the app
      name: {
        type: String,
        enum: [
          "website",
          "google_ads",
          "facebook",
          "webform",
          "manual",
          "webhook",
          "import",
          "whatsapp",
          "instagram",
          "chatbot",
        ],
        default: "manual",
        set: (v: string) => v?.toLowerCase(),
      },
      url: { type: String, default: "" },
      formId: { type: String, default: "" },
      chatbotId: { type: String, default: "" },
      pageId: { type: String, default: "" },
      leadgenId: { type: String, default: "" },
      adId: { type: String, default: "" },
      adgroupId: { type: String, default: "" },
      campaignId: { type: String, default: "" },
      createdTime: { type: Date, default: null },
      webhookId: { type: String },
    },
    assignedTo: { type: Schema.Types.ObjectId, ref: "User" },
    tags: [{ type: String }],
    notes: [leadNoteSchema],
    score: { type: Number, default: 0, min: 0, max: 100 },
    scoreLevel: { type: String, default: "LOW" },
    scoreFactors: { type: [String], default: [] },
    scoreUpdatedAt: { type: Date, default: null },
    convertedAt: { type: Date, default: null },
    conversionSource: { type: String, default: "" },
    meta: {
      ip: { type: String, default: "" },
      userAgent: { type: String, default: "" },
      location: {
        address: { type: String, default: "" },
        country: { type: String, default: "" },
        city: { type: String, default: "" },
        // No defaults from here on: only leads that came from outside carry these, and
        // empty values aren't stored (see compactMeta in utils/lead-tracking.util.ts).
        region: String,
        regionCode: String,
        countryCode: String,
        postalCode: String,
        timezone: String,
        isp: String,
        source: String,
        coordinates: {
          // ✅ null is valid — use Mixed instead of Number
          lat: { type: Schema.Types.Mixed, default: null },
          lng: { type: Schema.Types.Mixed, default: null },
        },
      },
      device: {
        type: { type: String },
        browser: String,
        browserVersion: String,
        os: String,
        osVersion: String,
        brand: String,
        model: String,
        inApp: String,
      },
      page: {
        url: String,
        title: String,
        host: String,
        path: String,
        referrer: String,
        landingPage: String,
      },
      attribution: {
        channel: String,
        source: String,
        medium: String,
        campaign: String,
        term: String,
        content: String,
        gclid: String,
        fbclid: String,
        msclkid: String,
        ttclid: String,
        firstTouch: {
          source: String,
          medium: String,
          campaign: String,
          landingPage: String,
          referrer: String,
          at: Date,
        },
      },
      visitor: {
        firstVisitAt: Date,
        visits: Number,
        pagesViewed: Number,
        language: String,
        timezone: String,
        screen: String,
      },
    },
    isDeleted: {
      type: Boolean,
      default: false,
    },

    deletedAt: {
      type: Date,
      default: null,
    },

    deletedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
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

leadSchema.index({ accountId: 1 });
// Leads Centre list: one account, newest / recently active / best score first.
leadSchema.index({ accountId: 1, createdAt: -1, _id: -1 });
leadSchema.index({ accountId: 1, updatedAt: -1 });
leadSchema.index({ accountId: 1, score: -1 });
leadSchema.index({ accountId: 1, assignedTo: 1, createdAt: -1 });
leadSchema.index({ userId: 1 });
leadSchema.index({ accountId: 1, stage: 1, status: 1 });
leadSchema.index({ email: 1 });
leadSchema.index({ phone: 1 });
leadSchema.index({ name: 1 });
leadSchema.index({ stage: 1 });
leadSchema.index({ status: 1 });
leadSchema.index({ "source.name": 1 });
leadSchema.index({ "source.formId": 1 });
leadSchema.index({ "source.chatbotId": 1 });
leadSchema.index({ "source.pageId": 1 });
leadSchema.index(
  { "source.leadgenId": 1 },
  {
    unique: true,
    partialFilterExpression: {
      "source.leadgenId": { $exists: true, $gt: "" },
    },
  },
);
leadSchema.index({ assignedTo: 1 });
leadSchema.index({ tags: 1 });
leadSchema.index({ company: 1 });
leadSchema.index({ createdAt: -1 });
leadSchema.index({ updatedAt: -1 });
leadSchema.index({
  name: "text",
  email: "text",
  phone: "text",
  company: "text",
});

// ── Dashboard cache: any lead write marks the workspace's dashboard as stale ──
// Loaded on first write, so scripts that import the model don't open a Redis connection.
const dashboardCache = () => import("../services/dashboard-cache.js");

function invalidate(ids: string[]) {
  if (!ids.length) return;
  void dashboardCache()
    .then(({ invalidateDashboardCache }) => invalidateDashboardCache(ids))
    .catch(() => undefined);
}

type LeadQuery = {
  getFilter(): Record<string, unknown>;
  getUpdate?(): Record<string, unknown> | null;
  model: { distinct(field: string, filter: Record<string, unknown>): Promise<unknown[]> };
  _dashboardAccountIds?: string[];
};

/** Workspaces a query touches, read from its filter or update (no database call). */
async function idsFromQuery(query: LeadQuery): Promise<string[]> {
  const { accountIdsFrom } = await dashboardCache();
  const update = query.getUpdate?.() ?? {};
  const set = (update.$set ?? {}) as Record<string, unknown>;
  const insert = (update.$setOnInsert ?? {}) as Record<string, unknown>;
  return [
    ...accountIdsFrom(query.getFilter()?.accountId),
    ...accountIdsFrom(update.accountId),
    ...accountIdsFrom(set.accountId),
    ...accountIdsFrom(insert.accountId),
  ];
}

/** Falls back to looking the workspaces up when the filter has no accountId (e.g. by _id). */
async function resolveQueryIds(query: LeadQuery): Promise<string[]> {
  const ids = await idsFromQuery(query);
  if (ids.length) return ids;
  const { accountIdsFrom } = await dashboardCache();
  return accountIdsFrom(await query.model.distinct("accountId", query.getFilter()));
}

leadSchema.post("save", function (doc) {
  invalidate([String(doc.accountId ?? "")].filter(Boolean));
});

leadSchema.post("insertMany", function (docs: Array<{ accountId?: unknown }>) {
  invalidate((Array.isArray(docs) ? docs : []).map((d) => String(d?.accountId ?? "")).filter(Boolean));
});

// findOneAnd* hand back the document, which carries its accountId.
leadSchema.post(
  ["findOneAndUpdate", "findOneAndReplace", "findOneAndDelete"],
  function (this: LeadQuery, doc: { accountId?: unknown } | null) {
    const fromDoc = doc?.accountId ? [String(doc.accountId)] : [];
    void idsFromQuery(this)
      .then((ids) => invalidate([...fromDoc, ...ids]))
      .catch(() => undefined);
  },
);

// Updates: the leads still exist afterwards, so the lookup can run after the write.
leadSchema.post(
  ["updateOne", "updateMany", "replaceOne"],
  { document: false, query: true },
  function (this: LeadQuery) {
    void resolveQueryIds(this).then(invalidate).catch(() => undefined);
  },
);

// Hard deletes: find the workspaces before the leads are gone, clear after the write.
leadSchema.pre(["deleteOne", "deleteMany"], { document: false, query: true }, async function (this: LeadQuery) {
  try {
    this._dashboardAccountIds = await resolveQueryIds(this);
  } catch {
    this._dashboardAccountIds = [];
  }
});
leadSchema.post(["deleteOne", "deleteMany"], { document: false, query: true }, function (this: LeadQuery) {
  invalidate(this._dashboardAccountIds ?? []);
});
leadSchema.post("deleteOne", { document: true, query: false }, function (doc: { accountId?: unknown }) {
  invalidate([String(doc?.accountId ?? "")].filter(Boolean));
});

export const LeadModel = model<Lead>("Lead", leadSchema);
