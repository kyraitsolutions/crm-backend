import { Schema, model, type Document } from "mongoose";

// Feature catalog: everything a plan can include, shown on plan cards (website, CRM pricing page)
// and switched on per plan in the admin. The key is what plans store in `featureMap` and what the
// CRM checks (`SubscriptionService.checkFeature`). A feature can be listed and sold before its
// integration ships ("coming soon"); the CRM starts enforcing it once code checks its key.

export const FEATURE_GROUPS = [
  { key: "core", label: "Core CRM" },
  { key: "messaging", label: "Messaging" },
  { key: "marketing", label: "Marketing" },
  { key: "ai", label: "AI" },
  { key: "google", label: "Google" },
  { key: "meta", label: "Meta" },
  { key: "telephony", label: "Calling & telephony" },
  { key: "integrations", label: "Integrations & API" },
] as const;
export type FeatureGroup = (typeof FEATURE_GROUPS)[number]["key"];

export const FEATURE_STATUS = ["live", "coming_soon", "retired"] as const;
export type FeatureStatus = (typeof FEATURE_STATUS)[number];

export interface PlanFeatureDocument extends Document {
  /** UPPER_SNAKE, never changes once created (plans and subscriptions store it). */
  key: string;
  label: string;
  description: string;
  group: FeatureGroup;
  /** live: sold and working; coming_soon: listed as "Coming soon"; retired: hidden, kept for old plans. */
  status: FeatureStatus;
  /** Listed on plan cards (website and CRM pricing page). */
  showOnPricing: boolean;
  sortOrder: number;
  /** Built in: the CRM relies on it, so it can't be deleted or retired. */
  isSystem: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const planFeatureSchema = new Schema<PlanFeatureDocument>(
  {
    key: { type: String, required: true, unique: true, uppercase: true, trim: true },
    label: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    group: { type: String, enum: FEATURE_GROUPS.map((g) => g.key), default: "core" },
    status: { type: String, enum: FEATURE_STATUS, default: "live" },
    showOnPricing: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 100 },
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export const PlanFeature = model<PlanFeatureDocument>("PlanFeature", planFeatureSchema, "planfeatures");
