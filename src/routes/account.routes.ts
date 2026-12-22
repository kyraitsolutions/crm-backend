import { Router } from "express";
import { AuthMiddleware } from "../middleware/index.js";
import { mediaLibraryService } from "../services/media-library.service.js";
import { storageService } from "../services/storage.service.js";
import httpResponse from "../utils/http.response.js";
import { ChatBotController } from "../controllers/chat-bot.controller.js";
import { FormController } from "../controllers/form.controller.js";
import { LeadController } from "../controllers/lead.controller.js";
import AnalyticsController from "../controllers/analytics.controller.js";
import { checkSubscriptionStatus } from "../middleware/subscription.middleware.js";
import { EmailController } from "../controllers/email.controller.js";
import { AIController } from "../controllers/ai.controller.js";
import { BroadcastController } from "../controllers/broadcasting.controller.js";
import { requirePermission } from "../middleware/authorization.middleware.js";
import { accountGuard } from "../modules/integrations/middleware/account-guard.js";
import { AccountController } from "../controllers/account.controller.js";
import { InboxController } from "../controllers/inbox.controller.js";
import { FollowUpController } from "../controllers/follow-up.controller.js";
import { RecyclebinController } from "../controllers/recyclebin.controller.js";
import { createContactImportRouter } from "../modules/contacts/import/http/contact-import.routes.js";
import { getContactImportHttpService } from "../modules/contacts/import/runtime/http-runtime.js";

/**
 * Account-scoped API routes.
 * OpenAPI docs: /api/docs  |  spec: src/docs/account.swagger.ts
 */
export class AccountRouter {
  public router: Router;
  private accountController: AccountController;
  private chatBotController: ChatBotController;
  private formController: FormController;
  private leadController: LeadController;
  private analyticsController: AnalyticsController;
  private emailController: EmailController;
  private aiController: AIController;
  private broadcastController: BroadcastController;
  private recyclebinController: RecyclebinController;

  // constructor
  constructor() {
    // INITIALIZATION
    this.router = Router();
    this.accountController = new AccountController();
    this.chatBotController = new ChatBotController();
    this.formController = new FormController();
    this.leadController = new LeadController();
    this.analyticsController = new AnalyticsController();
    this.emailController = new EmailController();
    this.aiController = new AIController();
    this.broadcastController = new BroadcastController();
    this.recyclebinController = new RecyclebinController();
    this.initializeRoutes();
  }

  private initializeRoutes(): void {
    //Account
    this.router.get(
      "/",
      AuthMiddleware.authenticate,
      requirePermission("accounts.view"),
      this.accountController.getAccounts.bind(this.accountController),
    );
    // Before "/:accountId", or "workspaces" would be read as an account id.
    this.router.get(
      "/workspaces/summary",
      AuthMiddleware.authenticate,
      requirePermission("accounts.view"),
      this.accountController.getWorkspaceSummaries.bind(this.accountController),
    );
    this.router.get(
      "/:accountId",
      AuthMiddleware.authenticate,
      requirePermission("accounts.view"),
      accountGuard("params"),
      this.accountController.getAccountById.bind(this.accountController),
    );
    this.router.get(
      "/:accountId/access",
      AuthMiddleware.authenticate,
      this.accountController.getAccountAccess.bind(this.accountController),
    );
    this.router.post(
      "/",
      AuthMiddleware.authenticate,
      checkSubscriptionStatus,
      requirePermission("accounts.create"),
      this.accountController.createAccount.bind(this.accountController),
    );
    // Rename / delete: the workspace must belong to the caller's organisation (owners pass
    // requirePermission for any id, so without the guard they could change another organisation's).
    this.router.put(
      "/:accountId",
      AuthMiddleware.authenticate,
      requirePermission("accounts.edit"),
      accountGuard("params"),
      this.accountController.updateAccount.bind(this.accountController),
    );
    this.router.delete(
      "/:accountId",
      AuthMiddleware.authenticate,
      requirePermission("accounts.delete"),
      accountGuard("params"),
      this.accountController.deleteAccount.bind(this.accountController),
    );

    //Chatbot
    this.router.get(
      "/:accountId/chatbots",
      AuthMiddleware.authenticate,
      requirePermission("chatbots.view"),
      this.chatBotController.getChatBots.bind(this.chatBotController),
    );

    // get particular chatbot data
    this.router.get(
      "/:accountId/chatbot/:chatbotId",
      AuthMiddleware.authenticate,
      requirePermission("chatbots.view"),
      this.chatBotController.getChatBotById.bind(this.chatBotController),
    );

    this.router.post(
      "/:accountId/chatbot",
      AuthMiddleware.authenticate,
      requirePermission("chatbots.create"),
      this.chatBotController.createChatBot.bind(this.chatBotController),
    );

    // update chatbot by chatbot id for this account
    this.router.put(
      "/:accountId/chatbot/:chatbotId",
      AuthMiddleware.authenticate,
      requirePermission("chatbots.edit"),
      this.chatBotController.updateChatBot.bind(this.chatBotController),
    );

    // delete chatbot by chatbot id for this account
    this.router.delete(
      "/:accountId/chatbot/:chatbotId",
      AuthMiddleware.authenticate,
      requirePermission("chatbots.delete"),
      this.chatBotController.deleteChatBot.bind(this.chatBotController),
    );

    //Forms
    this.router.get(
      "/:accountId/forms",
      AuthMiddleware.authenticate,
      requirePermission("leadForms.view"),
      this.formController.getForms.bind(this.formController),
    );
    this.router.get(
      "/:accountId/form/:formId",
      AuthMiddleware.authenticate,
      requirePermission("leadForms.view"),
      this.formController.getFormById.bind(this.formController),
    );
    this.router.post(
      "/:accountId/form",
      AuthMiddleware.authenticate,
      requirePermission("leadForms.create"),
      this.formController.createForm.bind(this.formController),
    );
    this.router.put(
      "/:accountId/form/:formId",
      AuthMiddleware.authenticate,
      requirePermission("leadForms.edit"),
      this.formController.updateFormById.bind(this.formController),
    );
    this.router.delete(
      "/:accountId/form/:formId",
      AuthMiddleware.authenticate,
      requirePermission("leadForms.delete"),
      this.formController.deleteFormId.bind(this.formController),
    );

    //TODO: Leads
    this.router.post(
      "/:accountId/leads",
      AuthMiddleware.authenticate,
      requirePermission("leads.view"),
      this.leadController.getLeads.bind(this.leadController),
    );
    this.router.post(
      "/:accountId/leads/report",
      AuthMiddleware.authenticate,
      requirePermission("leads.view"),
      this.leadController.leadReport.bind(this.leadController),
    );
    this.router.post(
      "/:accountId/leads/export",
      AuthMiddleware.authenticate,
      requirePermission("leads.export"),
      this.leadController.exportLeads.bind(this.leadController),
    );
    this.router.post(
      "/:accountId/leads/bulk-update",
      AuthMiddleware.authenticate,
      requirePermission("leads.edit"),
      this.leadController.bulkUpdateLeads.bind(this.leadController),
    );
    this.router.get(
      "/:accountId/lead/:leadId/details",
      AuthMiddleware.authenticate,
      requirePermission("leads.view"),
      this.leadController.getLead.bind(this.leadController),
    );
    this.router.put(
      "/:accountId/lead/:leadId/update",
      AuthMiddleware.authenticate,
      requirePermission("leads.edit"),
      this.leadController.updateLead.bind(this.leadController),
    );
    this.router.post(
      "/:accountId/lead",
      AuthMiddleware.authenticate,
      requirePermission("leads.create"),
      this.leadController.createLead.bind(this.leadController),
    );
    this.router.post(
      "/:accountId/lead/bulk-write",
      AuthMiddleware.authenticate,
      requirePermission("leads.create"),
      this.leadController.createBulkLead.bind(this.leadController),
    );

    this.router.get(
      "/:accountId/lead/:leadId/ai-summary",
      AuthMiddleware.authenticate,
      requirePermission("leads.view"),
      this.leadController.getLeadSummary.bind(this.leadController),
    );

    // Dashboard home. Any of these lets a teammate see it; requirePermission also checks
    // they belong to the account, and the service checks the account is in their organisation.
    this.router.get(
      "/:accountId/dashboard",
      AuthMiddleware.authenticate,
      requirePermission(["leads.view", "contacts.view", "liveChat.view", "whatsapp.view", "emailMarketing.view", "whatsappMarketing.view"]),
      this.analyticsController.getHome.bind(this.analyticsController),
    );

    this.router.get(
      "/:accountId/overview",
      AuthMiddleware.authenticate,
      requirePermission(["leads.view", "contacts.view", "liveChat.view", "whatsapp.view", "emailMarketing.view", "whatsappMarketing.view"]),
      this.analyticsController.getOverviewDashboard.bind(
        this.analyticsController,
      ),
    );

    // Inbox (Figma "N6"). requirePermission checks the user belongs to the account;
    // the service also checks the account is in their organisation.
    const inbox = new InboxController();
    const auth = AuthMiddleware.authenticate;
    this.router.get("/:accountId/inbox/conversations", auth, requirePermission("liveChat.view"), inbox.list);
    this.router.get("/:accountId/inbox/conversations/:conversationId", auth, requirePermission("liveChat.view"), inbox.getOne);
    this.router.get("/:accountId/inbox/conversations/:conversationId/messages", auth, requirePermission("liveChat.view"), inbox.messages);
    this.router.post("/:accountId/inbox/conversations/:conversationId/read", auth, requirePermission("liveChat.view"), inbox.markRead);
    this.router.post("/:accountId/inbox/conversations/:conversationId/notes", auth, requirePermission("liveChat.view"), inbox.addNote);
    this.router.patch("/:accountId/inbox/conversations/:conversationId", auth, requirePermission("liveChat.edit"), inbox.update);

    // Follow-ups (Tasks) on a chat or a lead; a lead and its chats share them (matched by phone/email).
    const followUps = new FollowUpController();
    this.router.get("/:accountId/inbox/conversations/:conversationId/lead", auth, requirePermission("liveChat.view"), followUps.leadOfConversation);
    this.router.get("/:accountId/inbox/conversations/:conversationId/follow-ups", auth, requirePermission("liveChat.view"), followUps.list);
    this.router.post("/:accountId/inbox/conversations/:conversationId/follow-ups", auth, requirePermission("liveChat.edit"), followUps.create);
    this.router.get("/:accountId/lead/:leadId/conversations", auth, requirePermission("leads.view"), followUps.conversationsOfLead);
    this.router.get("/:accountId/lead/:leadId/follow-ups", auth, requirePermission("leads.view"), followUps.list);
    this.router.post("/:accountId/lead/:leadId/follow-ups", auth, requirePermission("leads.edit"), followUps.create);
    this.router.patch("/:accountId/follow-ups/:taskId", auth, requirePermission(["leads.edit", "liveChat.edit"]), followUps.update);
    this.router.delete("/:accountId/follow-ups/:taskId", auth, requirePermission(["leads.edit", "liveChat.edit"]), followUps.remove);

    // TODO: Global Search

    this.router.get(
      "/:accountId/search",
      AuthMiddleware.authenticate,
      requirePermission(["leads.view", "contacts.view"]),
      this.analyticsController.getSearch.bind(this.analyticsController),
    );

    // TODO: =============================================================================================

    // TODO: Email Campaign
    this.router.get(
      "/:accountId/email/subscribers",
      AuthMiddleware.authenticate,
      this.emailController.getSubscribers.bind(this.emailController),
    );

    // TODO: =============================================================================================

    // TODO: Templates
    this.router.post(
      "/:accountId/template",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.create"),
      this.emailController.createTemplate.bind(this.emailController),
    );
    this.router.get(
      "/:accountId/templates",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.view"),
      this.emailController.getTemplates.bind(this.emailController),
    );

    // TODO: =============================================================================================

    // TODO: AI Operations

    this.router.post(
      "/:accountId/ai-template",
      AuthMiddleware.authenticate,
      accountGuard("params"),
      requirePermission("emailMarketing.create"),
      this.aiController.createTemplateContent.bind(this.aiController),
    );

    // TODO: =============================================================================================

    // TODO: Campaign and Broadcasting
    // 🚀 Start Email Campaign
    this.router.post(
      "/:accountId/campaigns/start",
      AuthMiddleware.authenticate,
      this.broadcastController.startEmailCampaign.bind(
        this.broadcastController,
      ),
    );

    // TODO: =============================================================================================

    // Storage › Media files: list one kind, upload (signed URL, then verified), delete.
    const media = (handler: (req: any) => Promise<{ status: number; message: string; data: unknown }>) => async (req: any, res: any, next: any) => {
      try {
        const out = await handler(req);
        httpResponse(req, res, out.status, out.message, out.data);
      } catch (error) {
        next(error);
      }
    };
    this.router.get(
      "/:accountId/storage/media",
      AuthMiddleware.authenticate,
      requirePermission("storage.view"),
      media(async (req) => ({
        status: 200,
        message: "Files fetched",
        data: await mediaLibraryService.list(String(req.params.accountId), String(req.query.kind ?? ""), {
          before: typeof req.query.before === "string" ? req.query.before : undefined,
          limit: Number(req.query.limit) || undefined,
        }),
      })),
    );
    this.router.post(
      "/:accountId/storage/media/upload-url",
      AuthMiddleware.authenticate,
      requirePermission("storage.edit"),
      media(async (req) => ({ status: 200, message: "Upload ready", data: { doc: await mediaLibraryService.uploadUrl(String(req.params.accountId), req.body ?? {}) } })),
    );
    this.router.post(
      "/:accountId/storage/media",
      AuthMiddleware.authenticate,
      requirePermission("storage.edit"),
      media(async (req) => {
        const accountId = String(req.params.accountId);
        const doc = await mediaLibraryService.confirm(accountId, req.user?.id ? String(req.user.id) : undefined, req.body ?? {});
        storageService.forget(accountId);
        return { status: 201, message: "File uploaded", data: { doc } };
      }),
    );
    this.router.delete(
      "/:accountId/storage/media/:fileId",
      AuthMiddleware.authenticate,
      requirePermission("storage.edit"),
      media(async (req) => {
        const accountId = String(req.params.accountId);
        // Default: to the recycle bin (30 days). ?permanent=1: deleted for good.
        const doc = await mediaLibraryService.remove(accountId, String(req.params.fileId), {
          userId: req.user?.id ? String(req.user.id) : undefined,
          permanent: req.query.permanent === "1",
        });
        storageService.forget(accountId);
        return { status: 200, message: "File deleted", data: { doc } };
      }),
    );

    // Storage: records per module for Settings › Data › Storage (?fresh=1 skips the 2-minute cache)
    this.router.get(
      "/:accountId/storage",
      AuthMiddleware.authenticate,
      requirePermission("storage.view"),
      async (req, res, next) => {
        try {
          const doc = await storageService.summary(String(req.params.accountId), { fresh: req.query.fresh === "1" });
          httpResponse(req, res, 200, "Storage fetched", { doc });
        } catch (error) {
          next(error);
        }
      },
    );

    // Recyclebin
    this.router.get(
      "/:accountId/recyclebin",
      AuthMiddleware.authenticate,
      requirePermission("recycleBin.view"),
      this.recyclebinController.list.bind(this.recyclebinController),
    );
    this.router.post(
      "/:accountId/recyclebin/restore",
      AuthMiddleware.authenticate,
      requirePermission("recycleBin.edit"),
      this.recyclebinController.restore.bind(this.recyclebinController),
    );
    this.router.post(
      "/:accountId/recyclebin/delete",
      AuthMiddleware.authenticate,
      requirePermission("recycleBin.edit"),
      this.recyclebinController.remove.bind(this.recyclebinController),
    );
    this.router.post(
      "/:accountId/recyclebin/empty",
      AuthMiddleware.authenticate,
      requirePermission("recycleBin.edit"),
      this.recyclebinController.empty.bind(this.recyclebinController),
    );

    this.router.use(
      "/:accountId/contacts/imports",
      createContactImportRouter(getContactImportHttpService()),
    );

    // TODO: =============================================================================================
  }
  public getRouter(): Router {
    return this.router;
  }
}

//beploy id AKfycbyZ7oQqM9UMLWhsNLbu7XtdzjWIuM8Qy4_BkHsry-ZAKxM8KSUD6BOEUk2bWHrJ0V07

// webapp url https://script.google.com/macros/s/AKfycbyZ7oQqM9UMLWhsNLbu7XtdzjWIuM8Qy4_BkHsry-ZAKxM8KSUD6BOEUk2bWHrJ0V07/exec
