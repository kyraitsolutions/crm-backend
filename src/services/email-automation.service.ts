import { randomUUID } from "crypto";
import { Types } from "mongoose";

import { EMAIL_CAMPAIGN_STATUS, EMAIL_RECIPIENT_STATUS } from "../constants/email-marketing.constant.js";
import { ENV } from "../constants/env.constants.js";
import {
  AUTOMATION_CONDITION,
  AUTOMATION_STEP,
  AUTOMATION_TRIGGER,
  EmailAutomationModel,
  EmailAutomationRunModel,
  type AutomationStep,
  type EmailAutomation,
} from "../models/email-automation.model.js";
import { EmailCampaignModel } from "../models/email-campaign.model.js";
import { EmailCampaignRecipientModel } from "../models/email-campaign-recipient.model.js";
import { EmailGroupModel } from "../models/email-group.model.js";
import { EmailSuppressionModel } from "../models/email-suppression.model.js";
import { emailQueue } from "../queue/queue.js";
import { cleanDesignedEmailHtml } from "../utils/html-sanitize.js";
import { HttpError } from "../utils/http.error.js";
import logger from "../utils/logger.js";

/**
 * Email automations: Trigger → Wait / Condition / Send steps (Figma N8 "Email automation builder").
 *
 * Each Send step has a hidden campaign, so automation emails get the same tracking, unsubscribe
 * link, suppression and bounce handling as campaigns. Conditions read the previous send's
 * open / click.
 */

export const AUTOMATION_STEP_JOB = "email-automation-step";
const ERR = "AUTOMATION_INVALID";
const MAX_STEPS = 20;
const UNIT_MS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 } as const;

type Ctx = { organizationId: string; accountId: string; userId?: string };
type Person = { email: string; name?: string; leadId?: string; contactId?: string };

/** Checks and tidies steps. `publish` adds the rules needed to go live. */
export function cleanSteps(raw: unknown, publish = false): AutomationStep[] {
  if (!Array.isArray(raw)) throw HttpError.badRequest("Steps are missing.", undefined, ERR);
  if (raw.length > MAX_STEPS) throw HttpError.badRequest(`Up to ${MAX_STEPS} steps.`, undefined, ERR);
  const steps = raw.map((value, i): AutomationStep => {
    const s = (value ?? {}) as Record<string, unknown>;
    const id = typeof s.id === "string" && s.id.length <= 40 ? s.id : randomUUID();
    const where = `Step ${i + 1}`;
    if (s.type === AUTOMATION_STEP.WAIT) {
      const amount = Number(s.amount);
      const unit = String(s.unit) as keyof typeof UNIT_MS;
      if (!(unit in UNIT_MS)) throw HttpError.badRequest(`${where}: choose minutes, hours or days.`, undefined, ERR);
      if (!Number.isInteger(amount) || amount < 1 || amount * UNIT_MS[unit] > 90 * UNIT_MS.days) {
        throw HttpError.badRequest(`${where}: wait between 1 minute and 90 days.`, undefined, ERR);
      }
      return { id, type: "wait", amount, unit };
    }
    if (s.type === AUTOMATION_STEP.CONDITION) {
      const condition = String(s.condition) as AutomationStep["condition"];
      if (!Object.values(AUTOMATION_CONDITION).includes(condition as never)) throw HttpError.badRequest(`${where}: pick a condition.`, undefined, ERR);
      return { id, type: "condition", condition };
    }
    if (s.type === AUTOMATION_STEP.SEND) {
      const subject = String(s.subject ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 250);
      const html = cleanDesignedEmailHtml(String(s.html ?? "")).slice(0, 400_000);
      if (publish && (!subject || !html.replace(/<[^>]*>/g, "").trim())) {
        throw HttpError.badRequest(`${where}: add a subject and a message.`, undefined, ERR);
      }
      return { id, type: "send", subject, html, templateId: typeof s.templateId === "string" ? s.templateId : undefined };
    }
    throw HttpError.badRequest(`${where}: unknown step.`, undefined, ERR);
  });
  if (publish) {
    if (!steps.some((s) => s.type === "send")) throw HttpError.badRequest("Add at least one Send email step.", undefined, ERR);
    steps.forEach((s, i) => {
      if (s.type === "condition" && !steps.slice(0, i).some((p) => p.type === "send")) {
        throw HttpError.badRequest(`Step ${i + 1}: a condition needs a Send email step before it.`, undefined, ERR);
      }
    });
  }
  return steps;
}

export function cleanTrigger(raw: unknown) {
  const t = (raw ?? {}) as Record<string, unknown>;
  const type = String(t.type ?? "");
  if (!Object.values(AUTOMATION_TRIGGER).includes(type as never)) throw HttpError.badRequest("Pick a trigger.", undefined, ERR);
  if (type === AUTOMATION_TRIGGER.GROUP_JOINED) {
    if (!Types.ObjectId.isValid(String(t.groupId ?? ""))) throw HttpError.badRequest("Pick the group that starts this automation.", undefined, ERR);
    return { type, groupId: new Types.ObjectId(String(t.groupId)) };
  }
  return { type };
}

export const delayOf = (step: AutomationStep) => (step.amount ?? 0) * (UNIT_MS[step.unit ?? "days"] ?? UNIT_MS.days);

export class EmailAutomationService {
  async list(ctx: Ctx) {
    const docs = await EmailAutomationModel.find({ accountId: ctx.accountId, organizationId: ctx.organizationId }).sort({ updatedAt: -1 }).limit(200);
    return docs.map((d) => d.toJSON());
  }

  async get(ctx: Ctx, id: string) {
    if (!Types.ObjectId.isValid(id)) throw HttpError.notFound("Automation not found", undefined, "AUTOMATION_NOT_FOUND");
    const doc = await EmailAutomationModel.findOne({ _id: id, accountId: ctx.accountId, organizationId: ctx.organizationId });
    if (!doc) throw HttpError.notFound("Automation not found", undefined, "AUTOMATION_NOT_FOUND");
    return doc;
  }

  private async assertGroup(ctx: Ctx, trigger: { type: string; groupId?: Types.ObjectId }) {
    if (trigger.groupId && !(await EmailGroupModel.exists({ _id: trigger.groupId, accountId: ctx.accountId }))) {
      throw HttpError.badRequest("That group isn't in this workspace.", undefined, ERR);
    }
  }

  private cleanName(name: unknown) {
    const value = String(name ?? "").replace(/\s+/g, " ").trim();
    if (value.length < 2 || value.length > 80) throw HttpError.badRequest("Name must be 2–80 characters.", undefined, ERR);
    return value;
  }

  async create(ctx: Ctx, body: Record<string, unknown>) {
    const trigger = cleanTrigger(body.trigger);
    await this.assertGroup(ctx, trigger);
    const doc = await EmailAutomationModel.create({
      organizationId: ctx.organizationId,
      accountId: ctx.accountId,
      name: this.cleanName(body.name),
      trigger,
      steps: cleanSteps(body.steps ?? []),
      createdBy: ctx.userId && Types.ObjectId.isValid(ctx.userId) ? ctx.userId : undefined,
    });
    return doc.toJSON();
  }

  async update(ctx: Ctx, id: string, body: Record<string, unknown>) {
    const doc = await this.get(ctx, id);
    if (doc.status === "active" && (body.steps !== undefined || body.trigger !== undefined)) {
      throw HttpError.conflict("Pause the automation before changing its steps.", undefined, "AUTOMATION_ACTIVE");
    }
    if (body.name !== undefined) doc.name = this.cleanName(body.name);
    if (body.trigger !== undefined) {
      const trigger = cleanTrigger(body.trigger);
      await this.assertGroup(ctx, trigger);
      doc.trigger = trigger;
    }
    if (body.steps !== undefined) doc.steps = cleanSteps(body.steps);
    await doc.save();
    return doc.toJSON();
  }

  async remove(ctx: Ctx, id: string) {
    const doc = await this.get(ctx, id);
    await EmailAutomationRunModel.updateMany({ automationId: doc._id, status: "running" }, { $set: { status: "stopped" } });
    await EmailCampaignModel.updateMany({ automationId: doc._id }, { $set: { status: EMAIL_CAMPAIGN_STATUS.CANCELED } });
    await doc.deleteOne();
    return { id };
  }

  /** Go live: checks the steps and makes sure every Send step has its campaign. */
  async publish(ctx: Ctx, id: string, sender: { fromEmail?: string; fromName: string; replyTo?: string }) {
    const doc = await this.get(ctx, id);
    doc.steps = cleanSteps(doc.steps, true);
    await this.assertGroup(ctx, doc.trigger);
    for (const step of doc.steps.filter((s) => s.type === "send")) {
      await EmailCampaignModel.updateOne(
        { automationId: doc._id, automationStepId: step.id },
        {
          $set: {
            name: `${doc.name} · step ${doc.steps.indexOf(step) + 1}`,
            subject: step.subject,
            html: step.html,
            fromName: sender.fromName,
            fromEmail: (sender.fromEmail || ENV.SMTP.FROM_EMAIL || "").toLowerCase(),
            replyTo: sender.replyTo,
            status: EMAIL_CAMPAIGN_STATUS.SENDING,
          },
          $setOnInsert: { organizationId: doc.organizationId, accountId: doc.accountId, automationId: doc._id, automationStepId: step.id, audience: { mode: "contacts" } },
        },
        { upsert: true },
      );
    }
    doc.status = "active";
    doc.publishedAt = new Date();
    doc.markModified("steps");
    await doc.save();
    return doc.toJSON();
  }

  async pause(ctx: Ctx, id: string) {
    const doc = await this.get(ctx, id);
    doc.status = "paused";
    await doc.save();
    return doc.toJSON();
  }

  async runs(ctx: Ctx, id: string) {
    const doc = await this.get(ctx, id);
    const runs = await EmailAutomationRunModel.find({ automationId: doc._id }).sort({ createdAt: -1 }).limit(50);
    return runs.map((r) => r.toJSON());
  }

  /** Someone met a trigger: start every live automation for it (once per person). */
  async enroll(accountId: string, trigger: { type: string; groupId?: string }, people: Person[]) {
    if (!people.length) return 0;
    const filter: Record<string, unknown> = { accountId, status: "active", "trigger.type": trigger.type };
    if (trigger.groupId) filter["trigger.groupId"] = trigger.groupId;
    const automations = await EmailAutomationModel.find(filter);
    let started = 0;
    for (const automation of automations) {
      for (const person of people) {
        const email = String(person.email ?? "").trim().toLowerCase();
        if (!email) continue;
        try {
          const run = await EmailAutomationRunModel.create({
            automationId: automation._id,
            accountId: automation.accountId,
            organizationId: automation.organizationId,
            email,
            name: person.name,
            leadId: person.leadId && Types.ObjectId.isValid(person.leadId) ? person.leadId : undefined,
            contactId: person.contactId && Types.ObjectId.isValid(person.contactId) ? person.contactId : undefined,
          });
          await EmailAutomationModel.updateOne({ _id: automation._id }, { $inc: { "stats.enrolled": 1 } });
          await emailQueue.add(AUTOMATION_STEP_JOB, { runId: String(run._id) }, { attempts: 3, backoff: { type: "exponential", delay: 5000 }, removeOnComplete: true });
          started++;
        } catch (error) {
          if ((error as { code?: number }).code !== 11000) logger.warn("AUTOMATION_ENROLL_FAILED", { error: (error as Error).message });
        }
      }
    }
    return started;
  }

  /**
   * Runs a person's next steps until a wait (queued for later), a failed condition (stops) or the end.
   * `send` is the campaign batch sender (injected so this can be tested without SES).
   */
  async process(runId: string, send: (campaignId: string, recipientIds: string[]) => Promise<void>) {
    const run = await EmailAutomationRunModel.findById(runId);
    if (!run || run.status !== "running") return;
    const automation = await EmailAutomationModel.findById(run.automationId);
    const finish = async (status: "completed" | "stopped", note: string) => {
      run.status = status;
      run.log.push({ stepId: "end", at: new Date(), note });
      await run.save();
      if (automation) await EmailAutomationModel.updateOne({ _id: automation._id }, { $inc: { [`stats.${status}`]: 1 } });
    };
    if (!automation || automation.status !== "active") return finish("stopped", "Automation paused or deleted");

    while (run.stepIndex < automation.steps.length) {
      const step = automation.steps[run.stepIndex];
      if (step.type === "wait") {
        run.stepIndex += 1;
        run.log.push({ stepId: step.id, at: new Date(), note: `Waiting ${step.amount} ${step.unit}` });
        await run.save();
        await emailQueue.add(AUTOMATION_STEP_JOB, { runId: String(run._id) }, { delay: delayOf(step), attempts: 3, backoff: { type: "exponential", delay: 5000 }, removeOnComplete: true });
        return;
      }
      if (step.type === "condition") {
        const ok = await this.conditionMet(automation, run.stepIndex, run.email, step.condition);
        if (!ok) return finish("stopped", `Condition not met: ${step.condition}`);
        run.log.push({ stepId: step.id, at: new Date(), note: "Condition met" });
      }
      if (step.type === "send") {
        const sent = await this.sendStep(automation, step, run, send);
        run.log.push({ stepId: step.id, at: new Date(), note: sent });
      }
      run.stepIndex += 1;
      await run.save();
    }
    return finish("completed", "All steps done");
  }

  private async campaignFor(automation: EmailAutomation, stepId: string) {
    return EmailCampaignModel.findOne({ automationId: automation._id, automationStepId: stepId });
  }

  private async conditionMet(automation: EmailAutomation, index: number, email: string, condition?: string) {
    const previous = [...automation.steps.slice(0, index)].reverse().find((s) => s.type === "send");
    if (!previous) return false;
    const campaign = await this.campaignFor(automation, previous.id);
    const recipient = campaign ? await EmailCampaignRecipientModel.findOne({ campaignId: campaign._id, email }).lean() : null;
    if (condition === AUTOMATION_CONDITION.OPENED_PREVIOUS) return !!recipient?.openedAt;
    if (condition === AUTOMATION_CONDITION.NOT_OPENED_PREVIOUS) return !recipient?.openedAt;
    if (condition === AUTOMATION_CONDITION.CLICKED_PREVIOUS) return !!recipient?.clickedAt;
    return false;
  }

  private async sendStep(automation: EmailAutomation, step: AutomationStep, run: { email: string; name?: string; contactId?: Types.ObjectId; leadId?: Types.ObjectId }, send: (campaignId: string, ids: string[]) => Promise<void>) {
    const campaign = await this.campaignFor(automation, step.id);
    if (!campaign) return "Skipped: email step not published";
    if (await EmailSuppressionModel.exists({ organizationId: automation.organizationId, email: run.email })) return "Skipped: address unsubscribed or bounced";
    const recipient = await EmailCampaignRecipientModel.findOneAndUpdate(
      { campaignId: campaign._id, email: run.email },
      {
        $setOnInsert: {
          organizationId: automation.organizationId,
          accountId: automation.accountId,
          campaignId: campaign._id,
          contactId: run.contactId,
          leadId: run.leadId,
          email: run.email,
          name: run.name ?? "",
          status: EMAIL_RECIPIENT_STATUS.PENDING,
          idempotencyKey: `${campaign._id}:${run.email}`,
          queuedAt: new Date(),
        },
      },
      { upsert: true, new: true },
    );
    await EmailCampaignModel.updateOne({ _id: campaign._id }, { $inc: { totalRecipients: 1 } });
    await send(String(campaign._id), [String(recipient._id)]);
    await EmailAutomationModel.updateOne({ _id: automation._id }, { $inc: { "stats.sent": 1 } });
    return "Email sent";
  }
}

export const emailAutomationService = new EmailAutomationService();
