import logger from "./logger.js";
// import { Transporter } from "../config/email.js";
import Handlebars from "handlebars";
import path from "path";
import fs from "fs";
import { EMAIL_TEMPLATES_PATH } from "../constants/path.js";
import { SendEmailCommand } from "@aws-sdk/client-ses";
import { sesClient } from "../config/email.js";
import { config } from "../config/index.js";

/** What a code is for, shown in its email (subject, heading, one sentence). */
export type TOtpPurpose = { subject: string; title: string; reason: string };

/**
 * `sendEmail` reports a failed send as `false` instead of throwing. A queue job must throw,
 * or Bull marks it completed: no retry, and the code or link silently never arrives.
 */
export function requireSent(sent: boolean, what: string): void {
  if (!sent) throw new Error(`${what} was not sent: SES refused it (reason in the "Failed to send email" log above)`);
}
// import { ENV } from "../constants/env.constants.js";

const RESET_LINK_MINUTES = config.auth.resetLinkTtlMinutes;

/** For values placed inside an HTML attribute (the reset URL). */
const escapeAttr = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export class EmailUtils {
  // private transporter: Transporter;

  constructor() {
    // this.transporter = new Transporter();
  }

  async sendOnboardingSuccessEmail({
    organizationName,
    firstName,
    lastName,
    email,
    dashboardUrl,
    supportEmail,
    createdAt,
    year,
  }: any): Promise<boolean> {
    try {
      const templatePath = path.join(
        process.cwd(),
        EMAIL_TEMPLATES_PATH.ONBOARDING_SUCCESS,
      );

      const source = fs.readFileSync(templatePath, "utf8");

      const template = Handlebars.compile(source);

      const html = template({
        organizationName,
        firstName,
        lastName,
        email,
        dashboardUrl,
        supportEmail,
        createdAt,
        year,
      });

      await this.sendEmail(email, "Onboarding Success", html);

      return true;
    } catch (error) {
      console.error("Lead acknowledgement email error:", error);
      return false;
    }
  }
  // async sendEmail(
  //   to: string,
  //   subject: string,
  //   html: string,
  //   text?: string,
  //   from?: string,
  // ): Promise<{ status: boolean; messageId: string | null }> {
  //   try {
  //     const mailOptions = {
  //       from: from || process.env.FROM_EMAIL,
  //       to,
  //       subject,
  //       html,
  //       text: text || html.replace(/<[^>]*>/g, ""), // Strip HTML tags for text version
  //     };

  //     // const result = await this.transporter.sendMail(mailOptions);
  //     const result={}
  //     logger.info(`Email sent successfully to ${to}:`, result.messageId);
  //     return { status: true, messageId: result.messageId };
  //   } catch (error) {
  //     logger.error(`Failed to send email to ${to}:`, error);
  //     return { status: false, messageId: null };
  //   }
  // }

  async sendEmail(
    to: string,
    subject: string,
    html: string,
    text?: string,
    from?: string,
  ): Promise<{ status: boolean; messageId: string | null }> {
    try {
      logger.info(`Email is aliged for send ${from} and ${to}`);
      const command = new SendEmailCommand({
        Source:"support@kyraitsolutions.com",
        // ReplyToAddresses: [String(from)],
        Destination: {
          ToAddresses: [to],
        },
        Message: {
          Subject: {
            Data: subject,
            Charset: "UTF-8",
          },
          Body: {
            Html: {
              Data: html,
              Charset: "UTF-8",
            },
            Text: {
              Data: text || html.replace(/<[^>]*>/g, ""),
              Charset: "UTF-8",
            },
          },
        },
      });

      const result = await sesClient.send(command);
      console.log("Result",result)

      logger.info(
        `Email sent successfully to ${to}: ${result?.MessageId}`,
      );

      return {
        status: true,
        messageId: result.MessageId ?? null,
      };
    } catch (error) {
      logger.error(`Failed to send email to ${to}:`, error);

      return {
        status: false,
        messageId: null,
      };
    }
  }

  /**
   * A 6-digit code. `purpose` names what it unlocks (e.g. showing a webhook token), so a code
   * for a sensitive action never looks like a plain sign-in code.
   */
  async sendOTPEmail(email: string, otp: string, resetUrl?: string, purpose?: TOtpPurpose): Promise<boolean> {
    const isReset = Boolean(resetUrl);
    const subject = isReset ? "Reset your Kyra CRM password" : purpose ? purpose.subject : "Your Kyra CRM verification code";
    const minutes = Math.round(config.auth.otpTtlSeconds / 60);
    const otpDigits = otp.split("");
    const safeUrl = resetUrl ? escapeAttr(resetUrl) : "";

    const html = `
    <div style="background-color: #f4f4f5; padding: 40px 16px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 440px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; border: 1px solid #e4e4e7;">
        <tr>
          <td style="padding: 32px 32px 24px 32px;">
            <p style="margin: 0 0 4px 0; font-size: 13px; font-weight: 600; letter-spacing: 0.02em; color: #6366f1; text-transform: uppercase;">
              Kyra CRM
            </p>
            <h1 style="margin: 0 0 8px 0; font-size: 20px; font-weight: 600; color: #18181b;">
              ${isReset ? "Reset your password" : purpose ? escapeAttr(purpose.title) : "Verification code"}
            </h1>
            <p style="margin: 0; font-size: 14px; line-height: 1.5; color: #71717a;">
              ${isReset
                ? `Click the button to choose a new password. The link works once and expires in ${RESET_LINK_MINUTES} minutes.`
                : purpose
                  ? `${escapeAttr(purpose.reason)} Enter this code in Kyra to continue. It expires in ${minutes} minutes.`
                  : `Use this code to continue. It expires in ${minutes} minutes.`}
            </p>
          </td>
        </tr>
        ${isReset ? `
        <tr>
          <td style="padding: 0 32px 24px 32px;">
            <a href="${safeUrl}" style="display: block; background-color: #d6336c; color: #ffffff; text-decoration: none; text-align: center; font-size: 14px; font-weight: 600; padding: 12px 16px; border-radius: 10px;">Reset password</a>
            <p style="margin: 16px 0 0 0; font-size: 13px; line-height: 1.5; color: #71717a;">
              Or enter this code on the reset page. It expires in ${minutes} minutes.
            </p>
          </td>
        </tr>` : ""}
        <tr>
          <td style="padding: 0 32px 32px 32px;">
            <table role="presentation" cellpadding="0" cellspacing="0" style="width: 100%;">
              <tr>
                <td style="background-color: #fafafa; border: 1px solid #e4e4e7; border-radius: 10px; padding: 20px; text-align: center;">
                  <span style="font-family: 'SF Mono', 'Courier New', monospace; font-size: 32px; font-weight: 700; letter-spacing: 10px; color: #18181b;">
                    ${otpDigits.join("")}
                  </span>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding: 0 32px 32px 32px; border-top: 1px solid #f4f4f5; padding-top: 20px;">
            <p style="margin: 0; font-size: 13px; line-height: 1.5; color: #a1a1aa;">
              ${purpose
                ? "Didn't ask for this? Someone may be signed in to your account. Change your password now and don't share this code."
                : "Didn't request this? You can safely ignore this email — your account is still secure."}
            </p>
          </td>
        </tr>
      </table>
      <p style="max-width: 440px; margin: 20px auto 0 auto; text-align: center; font-size: 12px; color: #a1a1aa;">
        Kyra CRM · sent to ${email}
      </p>
    </div>
  `;

    const result = await this.sendEmail(email, subject, html);
    return result.status;
  }
  async sendWelcomeEmail(email: string, url: string): Promise<boolean> {
    const subject = "Welcome to Kyra CRM";
    const html = `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                <h2 style="color: #333;">Welcome to Kyra CRM!</h2>
                <p>Hello ${email.split("@")[0]},</p>
                <p>Thank you for signing up with our Kyra CRM. You can now start creating chatbots and managing your leads.</p>
                <p>Here's what you can do next:</p>
                <a href="${url}">Click on this url</a>
                <ul>
                    <li>Onboard yourself to get a base account</li>
                    <li>Create your first chatbot</li>
                    <li>Set up chatbot configurations</li>
                    <li>Configure lead collection</li>
                    <li>Monitor real-time conversations</li>
                </ul>
                <p>If you have any questions, feel free to contact our support team.</p>
                <p>Best regards,<br>The Kyra CRM Team</p>
            </div>
        `;

    const result = await this.sendEmail(email, subject, html);
    return result.status;
  }

  /** Team invitation: who invited you, to which workspace, and the Accept link. */
  async sendTeamInviteEmail(email: string, data: { inviterName: string; workspaceName: string; url: string }): Promise<boolean> {
    const esc = (v: string) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
    const inviter = esc(data.inviterName || "Your team");
    const workspace = esc(data.workspaceName || "Kyra");
    const subject = `${data.inviterName || "Your team"} invited you to ${data.workspaceName || "Kyra"}`;
    const html = `
            <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #1f2937;">
                <h2 style="margin: 0 0 12px;">${inviter} invited you to ${workspace}</h2>
                <p style="margin: 0 0 20px; color: #4b5563;">Accept to join the ${workspace} workspace on Kyra CRM.</p>
                <p style="margin: 0 0 24px;"><a href="${esc(data.url)}" style="display: inline-block; background: #d6336c; color: #ffffff; padding: 12px 22px; border-radius: 10px; text-decoration: none; font-weight: 600;">View invitation</a></p>
                <p style="margin: 0; font-size: 13px; color: #6b7280;">The link works for 7 days. If you weren't expecting this, you can ignore this email.</p>
            </div>
        `;
    const result = await this.sendEmail(email, subject, html);
    return result.status;
  }

  async sendAccountCreationEmail(
    accountEmail: string,
    accountName: string,
  ): Promise<boolean> {
    const subject = `🎉Welcome Aboard — Your Account is Ready!`;

    const html = `
            <div style="font-family: Arial, Helvetica, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1); overflow: hidden;">
                <div style="background-color: #3b5d50; color: #ffffff; padding: 20px 30px;">
                    <h2 style="margin: 0; font-size: 22px;">Welcome to Kyra CRM 🎉</h2>
                </div>

                <div style="padding: 25px 30px; color: #333;">
                    <p style="font-size: 16px;">Hello <strong>${accountName}</strong>,</p>

                    <p style="font-size: 15px; line-height: 1.6;">
                        We’re thrilled to let you know that your new account has been successfully created using the email address:
                        <strong>${accountEmail}</strong>.
                    </p>

                    <div style="background-color: #f9f9f9; border: 1px solid #e5e5e5; border-radius: 6px; padding: 15px 20px; margin: 25px 0;">
                        <h3 style="margin-top: 0; color: #3b5d50;">Account Details</h3>
                        <p style="margin: 5px 0;"><strong>Account Name:</strong> ${accountName}</p>
                        <p style="margin: 5px 0;"><strong>Email ID:</strong> ${accountEmail}</p>
                        <p style="margin: 5px 0;"><strong>Created On:</strong> ${new Date().toLocaleString()}</p>
                    </div>

                    <p style="font-size: 15px; line-height: 1.6;">
                        You can now log in to your dashboard to manage your chatbots, view analytics, and connect with your leads.
                    </p>

                    <div style="text-align: center; margin-top: 30px;">
                        <a href="https://kyracrm.kyraitsolutions.com/dashboard" style="display: inline-block; background-color: #3b5d50; color: #fff; text-decoration: none; padding: 12px 20px; border-radius: 6px; font-weight: bold;">
                            Go to Dashboard
                        </a>
                    </div>

                    <p style="margin-top: 30px; font-size: 13px; color: #777;">
                        If you didn’t sign up for this account, please ignore this email or contact our support team.
                    </p>

                    <p style="font-size: 14px; color: #333; margin-top: 20px;">
                        Best regards,<br>
                        <strong>Kyra IT Solutions</strong>
                    </p>
                </div>
            </div>
        `;

    const result = await this.sendEmail(accountEmail, subject, html);
    return result.status;
  }

  async sendLeadAcknowledgementEmail(
    email: string,
    leadData: any,
  ): Promise<boolean> {
    try {
      const {
        accountName,
        name,
        phone,
        supportEmail,
        source: leadSource,
      } = leadData;
      const templatePath = path.join(
        process.cwd(),
        EMAIL_TEMPLATES_PATH.LEAD_ACKNOWLEDGEMENT,
      );

      const source = fs.readFileSync(templatePath, "utf8");

      const template = Handlebars.compile(source);

      const html = template({
        name: name,
        email: email,
        phone: phone,
        source: leadSource?.name,
        accountName: accountName,
        supportEmail: supportEmail,
        year: new Date().getFullYear(),
      });

      // await this.transporter.sendMail({
      //   // from: `<${process.env.SMTP_USER}>`,
      //   from: `sushilkc2611@gmail.com`,
      //   to: email,
      //   subject: "We received your enquiry",
      //   html,
      // });

      await this.sendEmail(email, "We received your enquiry", html);

      return true;
    } catch (error) {
      console.error("Lead acknowledgement email error:", error);
      return false;
    }
  }

  async sendTaskAssignedEmail(email: string, data: any): Promise<boolean> {
    console.log("iska matal to yaa par bhi aaya ahi");
    try {
      const templatePath = path.join(
        process.cwd(),
        EMAIL_TEMPLATES_PATH.TASK_ASSIGNED,
      );

      const source = fs.readFileSync(templatePath, "utf8");

      const template = Handlebars.compile(source);

      const html = template({
        assigneeName: data.assigneeName,
        taskTitle: data.taskTitle,
        taskDescription: data.taskDescription,
        priority: data.priority,
        dueDate: data.dueDate,
        leadName: data.leadName,
        dashboardUrl: data.dashboardUrl,
        year: new Date().getFullYear(),
      });

      await this.sendEmail(
        email,
        `New Task Assigned: ${data?.taskTitle}`,
        html,
      );

      return true;
    } catch (error) {
      logger.error("Task assignment email error", error);
      return false;
    }
  }

  async sendLeadAssignedEmail(
    email: string,
    data: {
      assigneeName: string;
      leadName: string;
      leadEmail?: string;
      leadPhone?: string;
      leadSource?: string;
      dashboardUrl: string;
    },
  ): Promise<boolean> {
    try {
      const templatePath = path.join(
        process.cwd(),
        EMAIL_TEMPLATES_PATH.LEAD_ASSIGNED,
      );

      const source = fs.readFileSync(templatePath, "utf8");

      const template = Handlebars.compile(source);

      const html = template({
        assigneeName: data.assigneeName,
        leadName: data.leadName,
        leadEmail: data.leadEmail,
        leadPhone: data.leadPhone,
        leadSource: data.leadSource,
        dashboardUrl: data.dashboardUrl,
        year: new Date().getFullYear(),
      });

      await this.sendEmail(email, `New Lead Assigned: ${data.leadName}`, html);

      return true;
    } catch (error) {
      logger.error("Lead assignment email error", error);
      return false;
    }
  }

  async sendLeadNotificationEmail(email: string, lead: any): Promise<boolean> {
    try {
      const sourceLabel = this.leadSourceLabel(lead);
      const isWhatsApp = /whatsapp/i.test(sourceLabel);
      const leadName = String(lead?.name || lead?.phone || lead?.mobile || "New contact");
      const leadPhone = lead?.phone || lead?.mobile || "";
      const leadEmail = lead?.email || "";
      const message = String(lead?.message || lead?.description || "").trim();
      const year = new Date().getFullYear();

      if (isWhatsApp) {
        const html = this.compileTemplate(EMAIL_TEMPLATES_PATH.WHATSAPP_NEW_LEAD, {
          accountName: lead?.accountName || "Kyra CRM",
          leadName,
          leadPhone,
          leadEmail,
          sourceLabel: "WhatsApp",
          message,
          receivedAt: lead?.receivedAt || new Date().toLocaleString(),
          inboxUrl: lead?.inboxUrl || "",
          leadUrl: lead?.leadUrl || "",
          year,
        });
        await this.sendEmail(email, `New WhatsApp lead: ${leadName}`, html);
        return true;
      }

      const html = this.compileTemplate(EMAIL_TEMPLATES_PATH.LEAD_NOTIFICATION, {
        headline: `New lead from ${sourceLabel}`,
        intro: `A new lead was received in Kyra CRM from ${sourceLabel}. Review the details below and follow up.`,
        leadName,
        leadPhone,
        leadEmail,
        sourceLabel,
        message,
        ctaUrl: lead?.leadUrl || lead?.inboxUrl || lead?.dashboardUrl || "",
        ctaLabel: lead?.leadUrl ? "View lead" : "Open dashboard",
        year,
      });
      await this.sendEmail(email, `New lead: ${leadName}`, html);
      return true;
    } catch (error) {
      logger.error("Lead notification email error", error);
      return false;
    }
  }

  async sendWhatsAppEscalationEmail(email: string, data: any): Promise<boolean> {
    try {
      const leadName = String(data?.leadName || data?.name || data?.phone || "WhatsApp customer");
      const html = this.compileTemplate(EMAIL_TEMPLATES_PATH.WHATSAPP_ESCALATION, {
        leadName,
        leadPhone: data?.leadPhone || data?.phone || "",
        leadEmail: data?.leadEmail || data?.email || "",
        reason: data?.reason || "The AI agent needs a teammate to take over.",
        scoreLabel: data?.scoreLabel || "",
        intent: data?.intent || "",
        message: data?.message || "",
        inboxUrl: data?.inboxUrl || "",
        leadUrl: data?.leadUrl || "",
        year: new Date().getFullYear(),
      });
      await this.sendEmail(email, `WhatsApp escalation: ${leadName}`, html);
      return true;
    } catch (error) {
      logger.error("WhatsApp escalation email error", error);
      return false;
    }
  }

  async sendSystemNotificationEmail(
    email: string,
    data: {
      title: string;
      body: string;
      recipientName?: string;
      moduleLabel?: string;
      deepLinkUrl?: string;
    },
  ): Promise<boolean> {
    try {
      const html = this.compileTemplate(EMAIL_TEMPLATES_PATH.SYSTEM_NOTIFICATION, {
        title: data.title,
        body: data.body,
        recipientName: data.recipientName || "there",
        moduleLabel: data.moduleLabel || "Notification",
        deepLinkUrl: data.deepLinkUrl || "",
        year: new Date().getFullYear(),
      });
      const result = await this.sendEmail(email, data.title, html);
      return Boolean(result.status);
    } catch (error) {
      logger.error("System notification email error", error);
      return false;
    }
  }

  async sendNotificationDigestEmail(
    email: string,
    data: {
      recipientName?: string;
      digestMode: "hourly" | "daily";
      items: Array<{
        title: string;
        body: string;
        moduleLabel?: string;
        deepLinkUrl?: string;
      }>;
      settingsUrl?: string;
    },
  ): Promise<boolean> {
    try {
      const count = data.items.length;
      const html = this.compileTemplate(EMAIL_TEMPLATES_PATH.NOTIFICATION_DIGEST, {
        recipientName: data.recipientName || "there",
        digestLabel: data.digestMode === "daily" ? "Daily" : "Hourly",
        count,
        single: count === 1,
        items: data.items,
        settingsUrl: data.settingsUrl || "",
        year: new Date().getFullYear(),
      });
      const subject = `Kyra ${data.digestMode === "daily" ? "daily" : "hourly"} digest · ${count} update${count === 1 ? "" : "s"}`;
      const result = await this.sendEmail(email, subject, html);
      return Boolean(result.status);
    } catch (error) {
      logger.error("Notification digest email error", error);
      return false;
    }
  }

  private compileTemplate(relativePath: string, data: Record<string, unknown>) {
    const source = fs.readFileSync(path.join(process.cwd(), relativePath), "utf8");
    return Handlebars.compile(source)(data);
  }

  private leadSourceLabel(lead: any) {
    const raw = lead?.sourceLabel || lead?.source?.name || lead?.source || "CRM";
    return String(raw);
  }

  // Template methods
  generateEmailTemplate(templateName: string, data: any): string {
    const templates: { [key: string]: (data: any) => string } = {
      welcome: (data) => `
                <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                    <h2 style="color: #333;">Welcome to CRM Chatbot Platform!</h2>
                    <p>Hello ${data.name},</p>
                    <p>Thank you for signing up with our CRM Chatbot platform.</p>
                    <p>Your profile ID is: <strong>${data.profileId}</strong></p>
                    <p>Best regards,<br>The CRM Chatbot Team</p>
                </div>
            `,
      "lead-notification": (data) => `
                <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                    <h2 style="color: #333;">New Lead Generated!</h2>
                    <p>A new lead has been generated from your chatbot: <strong>${data.chatbotName}</strong></p>
                    <div style="background-color: #f5f5f5; padding: 20px; border-radius: 5px; margin: 20px 0;">
                        <h3 style="color: #333; margin-top: 0;">Lead Information:</h3>
                        <p><strong>Name:</strong> ${data.leadData.contactInfo?.firstName || "N/A"}</p>
                        <p><strong>Email:</strong> ${data.leadData.contactInfo?.emails?.[0]?.address || "N/A"}</p>
                        <p><strong>Generated At:</strong> ${new Date().toLocaleString()}</p>
                    </div>
                    <p>Best regards,<br>The CRM Chatbot Team</p>
                </div>
            `,
    };

    return templates[templateName] ? templates[templateName](data) : "";
  }
}
