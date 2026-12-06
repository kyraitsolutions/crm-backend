import { Schema, model } from "mongoose";

// Unfinished onboarding (steps 1–3), one per user, so setup survives logout or another device.
// Deleted in the same transaction that creates the workspace.
const onboardingDraftSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    step: { type: Number, min: 0, max: 2, default: 0 },
    // Shape validated by dtos/onboarding-draft.dto.ts before it gets here.
    personal: { type: Schema.Types.Mixed, default: {} },
    company: { type: Schema.Types.Mixed, default: {} },
    goals: { type: [String], default: [] },
  },
  { timestamps: true, versionKey: false, minimize: false },
);

export const OnboardingDraftModel = model("OnboardingDraft", onboardingDraftSchema);
