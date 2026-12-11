import { emailQueue } from "../queue/queue.js";
import logger from "../utils/logger.js";
import { EmailUtils, requireSent } from "../utils/email.utils.js";
import { QUEUE_JOBS } from "../constants/queue-jobs.constant.js";
import { EmailRepository } from "../repositories/email.repository.js";
import { SEND_EMAIL_JOB } from "../services/email-compose.service.js";
import { deliverComposeEmail } from "../services/email-delivery.service.js";

const emailUtils = new EmailUtils();
const emailRepository = new EmailRepository();

export async function startWorker() {
  try {
    registerProcessors();
  } catch (error) {
    console.error("Worker startup failed", error);
    process.exit(1);
  }
}
async function registerProcessors() {

  emailQueue.process("welcome-email", async (job) => {
    const { email, url } = job.data;
    logger.info(`Processing welcome email for ${email}`);
    requireSent(await emailUtils.sendWelcomeEmail(email, url), "Welcome email");
  });

  emailQueue.process("team-invite-email", async (job) => {
    // Never log job.data: it holds the invitation link.
    const { email, inviterName, workspaceName, url } = job.data;
    logger.info(`Processing team invite email for ${email}`);
    requireSent(await emailUtils.sendTeamInviteEmail(email, { inviterName, workspaceName, url }), "Team invitation email");
  });

  emailQueue.process("otp-email", async (job) => {
    // Never log job.data: it holds the code and the reset link.
    const { email, otp, resetUrl, purpose } = job.data;
    logger.info(`Processing otp email for ${email}`);
    requireSent(await emailUtils.sendOTPEmail(email, otp, resetUrl, purpose), "Code email");
  });

  emailQueue.process("account-creation-email", async (job) => {
    const { accountEmail, accountName } = job.data;
    logger.info(`Processing account creation email for ${accountEmail}`);
    requireSent(await emailUtils.sendAccountCreationEmail(accountEmail, accountName), "Account creation email");
  });

  emailQueue.process("campaign-email", async (job) => {
    const { to, name, subject, html, fromEmail } = job.data;

    const personalizedHtml = html.replace("{{name}}", name || "there");

    await emailUtils.sendEmail(
      to,
      subject,
      personalizedHtml,
      undefined,
      fromEmail,
    );
  });

  emailQueue.process(SEND_EMAIL_JOB, async (job) => {
    const { emailActivityId } = job.data as { emailActivityId: string; v?: number };
    const final = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

    // v2 (compose window): the activity holds recipients, body and attachments.
    if (job.data?.v === 2) {
      await deliverComposeEmail(String(emailActivityId), { final });
      return;
    }

    // v1 jobs already in the queue (one recipient each).
    const { to, name, subject, html, fromEmail } = job.data;
    try {
      const personalizedHtml = String(html).replace(/\{\{\s*name\s*\}\}/gi, name || "there");
      const result = await emailUtils.sendEmail(to, subject, personalizedHtml, undefined, fromEmail);
      // sendEmail reports failure instead of throwing: it was recorded as "sent" before.
      if (!result.status) throw new Error("SES rejected the email");
      await emailRepository.updateEmailStatus(emailActivityId, "sent", result.messageId ?? "", null);
    } catch (error) {
      // "faild" was not a valid status, so failures were never saved.
      if (final) await emailRepository.updateEmailStatus(emailActivityId, "failed", "", error);
      throw error;
    }
  });

  emailQueue.process(QUEUE_JOBS.LEAD_NOTIFICATION_EMAIL, async (job) => {
    const { email, lead } = job.data;

    logger.info(`Processing lead notification email for ${email}`);
    await emailUtils.sendLeadNotificationEmail(email, lead);
  });


  emailQueue.process(QUEUE_JOBS.LEAD_ACKNOWLEDGEMENT_EMAIL, async (job) => {
    const { email, lead } = job.data;

    logger.info(`Processing lead acknowledgement email for ${email}`);
    await emailUtils.sendLeadAcknowledgementEmail(email, lead);
  });

  emailQueue.process(QUEUE_JOBS.SEND_ONBOARDING_EMAIL, async (job) => {
    const {
      organizationName,
      firstName,
      lastName,
      email,
      dashboardUrl,
      supportEmail,
      createdAt,
      year,
    } = job.data;
    await emailUtils.sendOnboardingSuccessEmail({
      organizationName,
      firstName,
      lastName,
      email,
      dashboardUrl,
      supportEmail,
      createdAt,
      year,
    });
  });

  emailQueue.process(QUEUE_JOBS.SEND_TASK_ASSIGNED_EMAIL, async (job) => {
    const { email, task } = job.data;
    await emailUtils.sendTaskAssignedEmail(email, task);
    // await emailUtils.sendEmail(
    //   email,
    //   `New Task Assigned: ${task?.taskTitle}`,
    //   `New Task Assigned: ${task?.taskTitle}`,
    // );
  });

  emailQueue.process(QUEUE_JOBS.SEND_LEAD_ASSIGNED_EMAIL, async (job) => {
    const { email, lead } = job.data;
    await emailUtils.sendLeadAssignedEmail(email, lead);
  });

  emailQueue.process(QUEUE_JOBS.WHATSAPP_ESCALATION_EMAIL, async (job) => {
    const { email, data } = job.data;
    logger.info(`Processing WhatsApp escalation email for ${email}`);
    await emailUtils.sendWhatsAppEscalationEmail(email, data);
  });

  emailQueue.process(QUEUE_JOBS.EMAIL_CAMPAIGN_PREPARE, 1, async (job) => {
    const { campaignId } = job.data;
    logger.info("Preparing email campaign", { campaignId, jobId: job.id });
    const { emailMarketingService } = await import(
      "../services/email-marketing.service.js"
    );
    await emailMarketingService.prepareAndSend(campaignId);
  });

  emailQueue.process(QUEUE_JOBS.EMAIL_CAMPAIGN_SEND_BATCH, 1, async (job) => {
    const { campaignId, recipientIds } = job.data;
    const { emailMarketingService } = await import(
      "../services/email-marketing.service.js"
    );
    await emailMarketingService.sendBatch(campaignId, recipientIds);
  });

  // Email automations: runs a person's next steps (a Wait step queues the next run later).
  emailQueue.process("email-automation-step", 2, async (job) => {
    const [{ emailAutomationService }, { emailMarketingService }] = await Promise.all([
      import("../services/email-automation.service.js"),
      import("../services/email-marketing.service.js"),
    ]);
    await emailAutomationService.process(String(job.data.runId), (campaignId, ids) => emailMarketingService.sendBatch(campaignId, ids));
  });

  emailQueue.process(QUEUE_JOBS.WHATSAPP_CAMPAIGN_PREPARE, 1, async (job) => {
    const { campaignId } = job.data;
    logger.info("Preparing WhatsApp campaign", { campaignId, jobId: job.id });
    const { whatsappBroadcastService } = await import(
      "../modules/whatsapp/broadcast/services/whatsapp-broadcast.service.js"
    );
    await whatsappBroadcastService.prepareAndSend(campaignId);
  });

  emailQueue.process(QUEUE_JOBS.WHATSAPP_CAMPAIGN_SEND_BATCH, 1, async (job) => {
    const { campaignId, recipientIds } = job.data;
    const { whatsappBroadcastService } = await import(
      "../modules/whatsapp/broadcast/services/whatsapp-broadcast.service.js"
    );
    await whatsappBroadcastService.sendBatch(campaignId, recipientIds);
  });

  emailQueue.process(QUEUE_JOBS.NOTIFICATION_EMAIL, 5, async (job) => {
    const { notificationEmailService } = await import(
      "../modules/notifications/services/notification-email.service.js"
    );
    logger.info("Processing notification email", {
      deliveryId: job.data?.deliveryId,
      eventKey: job.data?.eventKey,
    });
    await notificationEmailService.sendInstant(job.data);
  });

  emailQueue.process(QUEUE_JOBS.NOTIFICATION_EMAIL_DIGEST, 1, async () => {
    const { notificationEmailService } = await import(
      "../modules/notifications/services/notification-email.service.js"
    );
    await notificationEmailService.flushDigests();
  });

  // Register hourly digest repeater (idempotent).
  try {
    const { notificationEmailService } = await import(
      "../modules/notifications/services/notification-email.service.js"
    );
    await notificationEmailService.ensureDigestScheduler();
  } catch (error) {
    logger.warn("Notification digest scheduler setup skipped", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}