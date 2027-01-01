import { InvitationRouter } from "./invitation.routes.js";
import { AccountRouter } from "./account.routes.js";
import { PublicFormRouter } from "./public-form.routes.js";
import { PublicPlansRouter } from "./public-plans.routes.js";
import { ChatBotRouter } from "./chat-bot.routes.js";
import { UserRouter } from "./user.routes.js";
import { Router } from "express";
import { UserProfileRouter } from "./userprofile.routes.js";
import { EmailRouter } from "./email.routes.js";
import { EmailMarketingRouter } from "./email-marketing.routes.js";
import { TeamRouter } from "./team.routes.js";
import { SubscriptionRouter } from "./subscription.routes.js";
import { MediaRouter } from "./media.routes.js";
import { PaymentRouter } from "./payment.route.js";
import { OrganizationRouter } from "./organization.route.js";
import { RBACRouter } from "./rbac.routes.js";
import { VisitorRouter } from "./visitor.route.js";
import { ConversationRouter } from "./conversations.route.js";
import { MessageRouter } from "./message.route.js";
import { NotificationRouter } from "./notification.routes.js";
import { ContactRouter } from "./contact.routes.js";
import { ChatFlowRouter } from "./chatflow.route.js";
import { ConfigurationRouter } from "./configuration.routes.js";
import { AutomationRouter } from "./automation.routes.js";
import { ActivityLogRouter } from "./activityLog.route.js";
import { WebhookRouter } from "../modules/webhook/routes/webhook.route.js";
import { HealthRouter } from "./health.routes.js";
import { GeoRouter } from "./geo.routes.js";
import { WhatsappRouter } from "../modules/whatsapp/routes/whatsapp.route.js";
import { AiAgentRouter } from "../modules/ai-agent/routes/ai-agent.route.js";
// import { TwilioRouter } from "../modules/salesAgent/routes/twilio.route.js";
import { IntegrationsRouter } from "../modules/integrations/routes/index.js";
import { MetaRouter } from "../modules/meta/routes/meta.route.js";
import { CareersRouter, PublicCareersRouter } from "../modules/careers/careers.routes.js";
import { GoogleRouter, PublicGoogleRouter } from "../modules/google/google.routes.js";
// Kyra admin dashboard API (Kyra team only): src/admin/
import { adminRouter } from "../admin/admin.router.js";

export class AppRoutes {
  private organizationRouter: OrganizationRouter;
  private accountRouter: AccountRouter;
  private chatBotRouter: ChatBotRouter;
  private chatFlowRouter: ChatFlowRouter;
  private userRouter: UserRouter;
  private userProfileRouter: UserProfileRouter;

  private emailRouter: EmailRouter;
  private emailMarketingRouter: EmailMarketingRouter;
  private teamRouter: TeamRouter;
  private subscriptionRouter: SubscriptionRouter;
  private rbacRouter: RBACRouter;
  private mediaRouter: MediaRouter;
  private visitorRouter: VisitorRouter;
  private conversationRouter: ConversationRouter;
  private messageRouter: MessageRouter;
  private paymentRouter: PaymentRouter;
  private notificationRouter: NotificationRouter;
  private contactRouter: ContactRouter;
  // private whatsappRouter: WhatsappRouter;
  private configurationRouter: ConfigurationRouter;
  private automationRouter: AutomationRouter;
  private activityLogRouter: ActivityLogRouter;
  private integrationRouter: IntegrationsRouter;
  private metaRouter: MetaRouter;
  private whatsappRouter: WhatsappRouter;
  private aiAgentRouter: AiAgentRouter;
  private webhookRouter: WebhookRouter;
  // private twilioRouter:TwilioRouter;
  private healthRouter: HealthRouter;
  private geoRouter: GeoRouter;

  private router: Router;

  constructor() {
    this.organizationRouter = new OrganizationRouter();
    this.accountRouter = new AccountRouter();
    this.chatBotRouter = new ChatBotRouter();
    this.chatFlowRouter = new ChatFlowRouter();
    this.userRouter = new UserRouter();

    this.userProfileRouter = new UserProfileRouter();
    this.visitorRouter = new VisitorRouter();
    this.conversationRouter = new ConversationRouter();
    this.messageRouter = new MessageRouter();
    this.emailRouter = new EmailRouter();
    this.emailMarketingRouter = new EmailMarketingRouter();
    this.teamRouter = new TeamRouter();
    this.subscriptionRouter = new SubscriptionRouter();
    this.rbacRouter = new RBACRouter();
    this.mediaRouter = new MediaRouter();
    this.paymentRouter = new PaymentRouter();

    this.notificationRouter = new NotificationRouter();
    this.contactRouter = new ContactRouter();
    this.whatsappRouter = new WhatsappRouter();
    this.aiAgentRouter = new AiAgentRouter();
    this.configurationRouter = new ConfigurationRouter();
    this.automationRouter = new AutomationRouter();
    this.activityLogRouter = new ActivityLogRouter();
    this.webhookRouter = new WebhookRouter();
    // this.twilioRouter=new TwilioRouter();
    this.integrationRouter = new IntegrationsRouter();
    this.metaRouter = new MetaRouter();
    this.healthRouter = new HealthRouter();
    this.geoRouter = new GeoRouter();

    this.router = Router();
    this.initializeRoutes();
  }
  private initializeRoutes(): void {
    // ── Kyra admin dashboard API (separate sign-in, Kyra team only): src/admin/ ──
    this.router.use("/admin", adminRouter());

    // ── Client CRM API (the product the customers use) ──
    this.router.use("/auth", this.userRouter.getRouter());
    this.router.use("/user/profile", this.userProfileRouter.getRouter());
    this.router.use("/organization", this.organizationRouter.getRouter());
    this.router.use("/account", this.accountRouter.getRouter());
    this.router.use("/visitor", this.visitorRouter.getRouter());
    this.router.use("/conversation", this.conversationRouter.getRouter());
    this.router.use("/message", this.messageRouter.getRouter());

    this.router.use("/chatbot", this.chatBotRouter.getRouter());
    this.router.use("/chatflow", this.chatFlowRouter.getRouter());
    this.router.use("/subscription", this.subscriptionRouter.getRouter());
    this.router.use("/team", this.teamRouter.getRouter());
    this.router.use("/email", this.emailMarketingRouter.getTrackingRouter());
    this.router.use("/email", this.emailRouter.getRouter());
    this.router.use("/email-marketing", this.emailMarketingRouter.getRouter());
    this.router.use("/roles", this.rbacRouter.getRouter());
    this.router.use("/media", this.mediaRouter.getRouter());
    this.router.use("/payment", this.paymentRouter.getRouter());

    this.router.use("/notifications", this.notificationRouter.getRouter());
    this.router.use("/contacts", this.contactRouter.getRouter());
    this.router.use("/configuration", this.configurationRouter.getRouter());
    this.router.use("/notification", this.notificationRouter.getRouter());
    this.router.use("/contact", this.contactRouter.getRouter());
    this.router.use("/automation", this.automationRouter.getRouter());
    this.router.use("/activity-logs", this.activityLogRouter.getRouter());
    this.router.use("/integration", this.integrationRouter.getRouter());
    this.router.use("/meta", this.metaRouter.getRouter());
    this.router.use("/whatsapp", this.whatsappRouter.getRouter());
    this.router.use(
      "/ai-agent/account/:accountId",
      this.aiAgentRouter.getRouter(),
    );
    this.router.use("/webhook", this.webhookRouter.getRouter());
    // this.router.use("/twilio",this.twilioRouter.getRouter());
    this.router.use("/health", this.healthRouter.getRouter());
    this.router.use("/geo", this.geoRouter.getRouter());
    this.router.use("/public/forms", new PublicFormRouter().getRouter());
    this.router.use("/careers", new CareersRouter().getRouter());
    this.router.use("/public/careers", new PublicCareersRouter().getRouter());
    // Channels › Google: connection and Google Ads lead forms (modules/google).
    this.router.use("/google", new GoogleRouter().getRouter());
    this.router.use("/public/google", new PublicGoogleRouter().getRouter());
    this.router.use("/public/plans", new PublicPlansRouter().getRouter());
    this.router.use("/invitations", new InvitationRouter().getRouter());
  }

  public getRouter(): Router {
    return this.router;
  }
}
