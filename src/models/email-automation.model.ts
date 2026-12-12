import { Document, Schema, Types, model } from "mongoose";

/**
 * Email automation (Figma N8 "Email automation builder"): Trigger → steps.
 * Steps run in order; a condition step stops the run when it isn't met.
 */

export const AUTOMATION_TRIGGER = {
  GROUP_JOINED: "group_joined",
  LEAD_CREATED: "lead_created",
  CONTACT_CREATED: "contact_created",
} as const;

export const AUTOMATION_STEP = {
  WAIT: "wait",
  CONDITION: "condition",
  SEND: "send",
} as const;

export const AUTOMATION_CONDITION = {
  OPENED_PREVIOUS: "opened_previous",
  NOT_OPENED_PREVIOUS: "not_opened_previous",
  CLICKED_PREVIOUS: "clicked_previous",
} as const;

export type AutomationStep = {
  id: string;
  type: (typeof AUTOMATION_STEP)[keyof typeof AUTOMATION_STEP];
  /** wait */
  amount?: number;
  unit?: "minutes" | "hours" | "days";
  /** condition */
  condition?: (typeof AUTOMATION_CONDITION)[keyof typeof AUTOMATION_CONDITION];
  /** send */
  subject?: string;
  html?: string;
  templateId?: string;
};

export interface EmailAutomation extends Document {
  organizationId: Types.ObjectId;
  accountId: Types.ObjectId;
  name: string;
  status: "draft" | "active" | "paused";
  trigger: { type: string; groupId?: Types.ObjectId };
  steps: AutomationStep[];
  stats: { enrolled: number; completed: number; sent: number; stopped: number };
  publishedAt?: Date;
  createdBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const toJSON = {
  transform(_: unknown, ret: Record<string, unknown>) {
    ret.id = ret._id;
    delete ret._id;
    return ret;
  },
};

const schema = new Schema<EmailAutomation>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    name: { type: String, required: true, trim: true },
    status: { type: String, enum: ["draft", "active", "paused"], default: "draft" },
    trigger: {
      type: { type: String, required: true },
      groupId: { type: Schema.Types.ObjectId, ref: "EmailGroup" },
    },
    steps: { type: Schema.Types.Mixed, default: [] },
    stats: {
      enrolled: { type: Number, default: 0 },
      completed: { type: Number, default: 0 },
      sent: { type: Number, default: 0 },
      stopped: { type: Number, default: 0 },
    },
    publishedAt: Date,
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true, versionKey: false, toJSON },
);
schema.index({ accountId: 1, status: 1, "trigger.type": 1 });

export const EmailAutomationModel = model<EmailAutomation>("EmailAutomation", schema);

/** One person going through an automation. */
export interface EmailAutomationRun extends Document {
  automationId: Types.ObjectId;
  accountId: Types.ObjectId;
  organizationId: Types.ObjectId;
  email: string;
  name?: string;
  leadId?: Types.ObjectId;
  contactId?: Types.ObjectId;
  stepIndex: number;
  status: "running" | "completed" | "stopped" | "failed";
  lastEmailActivityId?: Types.ObjectId;
  log: { stepId: string; at: Date; note: string }[];
  createdAt: Date;
  updatedAt: Date;
}

const runSchema = new Schema<EmailAutomationRun>(
  {
    automationId: { type: Schema.Types.ObjectId, ref: "EmailAutomation", required: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Account", required: true },
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    name: String,
    leadId: { type: Schema.Types.ObjectId, ref: "Lead" },
    contactId: { type: Schema.Types.ObjectId, ref: "Contact" },
    stepIndex: { type: Number, default: 0 },
    status: { type: String, default: "running" },
    lastEmailActivityId: { type: Schema.Types.ObjectId, ref: "EmailActivity" },
    log: { type: [{ stepId: String, at: Date, note: String, _id: false }], default: [] },
  },
  { timestamps: true, versionKey: false, toJSON },
);
// One run per person per automation.
runSchema.index({ automationId: 1, email: 1 }, { unique: true });

export const EmailAutomationRunModel = model<EmailAutomationRun>("EmailAutomationRun", runSchema);
