import type { ClientSession } from "mongoose";
import { OnboardingDraftModel } from "../models/onboarding-draft.model.js";
import type { OnboardingDraftInput } from "../dtos/onboarding-draft.dto.js";

export type OnboardingDraftDoc = OnboardingDraftInput & { updatedAt: string };

const toDoc = (row: { step?: number; personal?: unknown; company?: unknown; goals?: string[]; updatedAt?: Date } | null) =>
  row
    ? ({
        step: row.step ?? 0,
        personal: (row.personal ?? {}) as OnboardingDraftInput["personal"],
        company: (row.company ?? {}) as OnboardingDraftInput["company"],
        goals: row.goals ?? [],
        updatedAt: (row.updatedAt ?? new Date()).toISOString(),
      } satisfies OnboardingDraftDoc)
    : null;

export class OnboardingDraftService {
  async get(userId: string): Promise<OnboardingDraftDoc | null> {
    return toDoc(await OnboardingDraftModel.findOne({ userId }).lean());
  }

  /** Upsert: one draft per user (unique index), whole draft replaced each save. */
  async save(userId: string, draft: OnboardingDraftInput): Promise<OnboardingDraftDoc> {
    const row = await OnboardingDraftModel.findOneAndUpdate(
      { userId },
      { $set: { step: draft.step, personal: draft.personal, company: draft.company, goals: draft.goals } },
      { upsert: true, new: true, lean: true, setDefaultsOnInsert: true },
    );
    return toDoc(row)!;
  }

  async remove(userId: string, session?: ClientSession): Promise<void> {
    await OnboardingDraftModel.deleteOne({ userId }, { session });
  }
}
