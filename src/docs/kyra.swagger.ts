// OpenAPI paths for the areas rebuilt in the redesign: incoming webhooks + API tokens, sign-in,
// company details, configuration (statuses), automations, data and WhatsApp campaigns. Served with the rest at /api/docs.
// Keep in step with the routes (src/routes/*, src/modules/webhook/routes) when they change.

const envelope = (result: Record<string, unknown> = { type: "object" }, status = 200) => ({
  type: "object",
  properties: {
    success: { type: "boolean", example: true },
    responseStatusCode: { type: "integer", example: status },
    responseMessage: { type: "string" },
    result,
  },
});

const json = (schema: Record<string, unknown>, example?: unknown) => ({
  "application/json": { schema, ...(example === undefined ? {} : { example }) },
});

const ok = (description: string, result?: Record<string, unknown>, status = 200) => ({
  description,
  content: json(envelope(result, status)),
});

const error = (description: string, code?: string) => ({
  description,
  content: json(
    {
      type: "object",
      properties: {
        success: { type: "boolean", example: false },
        responseStatusCode: { type: "integer" },
        responseMessage: { type: "string" },
        code: { type: "string", ...(code ? { example: code } : {}) },
      },
    },
    undefined,
  ),
});

const path = (name: string, description?: string) => ({ name, in: "path", required: true, schema: { type: "string" }, ...(description ? { description } : {}) });
const accountId = path("accountId", "Workspace id");
const doc = (ref: string) => ({ type: "object", properties: { doc: { $ref: `#/components/schemas/${ref}` } } });
const user = [{ bearerAuth: [] }];

export const kyraSwaggerTags = [
  {
    name: "Incoming webhook",
    description:
      "Send leads from your website, forms or other tools. Create an API token in **Settings › Developer space › Webhooks** and send it as `Authorization: Bearer <token>`. One token per website or tool: each can be paused, resumed or deleted without affecting the others.",
  },
  { name: "Webhook tokens", description: "Manage API tokens (signed-in users with webhooks.view / webhooks.edit)." },
  { name: "Sign-in", description: "Register, password and email-code sign-in, password recovery." },
  { name: "Company", description: "Company details shared by every workspace of an organization." },
  { name: "Configuration", description: "Lead and conversation statuses of a workspace." },
  { name: "Automations", description: "When something happens, check conditions, then run actions." },
  { name: "Data", description: "Activity log and storage of a workspace (recycle bin: see Account Recycle Bin)." },
  {
    name: "WhatsApp campaigns",
    description:
      "Send an approved Marketing template to a chosen audience, follow delivery, reads and replies, retry failures and follow up on segments. Needs the WhatsApp messaging feature and whatsappMarketing.view / create / edit / delete / send.",
  },  {
    name: "Email templates",
    description:
      "Saved emails of a workspace to start campaigns and automations from, with how each one performed. Needs the Email marketing feature and emailMarketing.view / create / edit / delete.",
  },
];

export const kyraSwaggerSchemas = {
  EmailTemplateInput: {
    type: "object",
    required: ["name", "subject", "html"],
    properties: {
      name: { type: "string", maxLength: 120, example: "Diwali offer" },
      subject: { type: "string", maxLength: 200, example: "20% off this Diwali" },
      preheader: { type: "string", maxLength: 200 },
      html: { type: "string", maxLength: 400000, description: "Cleaned on save (scripts and unsafe attributes removed)" },
      text: { type: "string" },
      category: {
        type: "string",
        enum: ["general", "promotion", "offer", "newsletter", "welcome", "follow-up", "event", "marketing", "transactional", "lead-response", "thank-you", "notification", "onboarding", "reminder"],
        default: "general",
      },
      tags: { type: "array", maxItems: 20, items: { type: "string", maxLength: 40 } },
      status: { type: "string", enum: ["draft", "active", "archived"], default: "active" },
    },
  },
  EmailTemplate: {
    type: "object",
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      subject: { type: "string" },
      preheader: { type: "string" },
      html: { type: "string" },
      category: { type: "string" },
      status: { type: "string" },
      version: { type: "integer" },
      lastUsedAt: { type: "string", format: "date-time", nullable: true },
      updatedAt: { type: "string", format: "date-time" },
      stats: {
        type: "object",
        description: "Combined results of the campaigns made from it. Rates are % of delivered (or sent) mail; null before any send.",
        properties: {
          campaigns: { type: "integer" },
          sent: { type: "integer" },
          delivered: { type: "integer" },
          opened: { type: "integer" },
          clicked: { type: "integer" },
          bounced: { type: "integer" },
          unsubscribed: { type: "integer" },
          openRate: { type: "number", nullable: true, example: 42.5 },
          clickRate: { type: "number", nullable: true, example: 6.1 },
        },
      },
      automations: {
        type: "array",
        description: "Automations with a send step that uses it",
        items: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, status: { type: "string" } } },
      },
    },
  },
  WebhookToken: {
    type: "object",
    properties: {
      id: { type: "string" },
      name: { type: "string", example: "Website contact form" },
      description: { type: "string" },
      tokenPrefix: { type: "string", example: "webhook_3fa9c01b2d", description: "First 18 characters; the full token is never listed." },
      isActive: { type: "boolean", description: "false = paused: requests with it get 403 WEBHOOK_TOKEN_PAUSED." },
      pausedAt: { type: "string", format: "date-time", nullable: true },
      lastUsedAt: { type: "string", format: "date-time", nullable: true },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  WebhookLead: {
    type: "object",
    description:
      "Any other text, number or yes/no field (up to 30, e.g. `checkIn`) is kept as a custom field. Aliases: phoneNumber / phone_number / mobile, email_address, full_name / fullName, first_name + last_name. " +
      "Where the lead came from is recorded too: the visitor's place from their IP address (city, state, country), their device, and the page and campaign. " +
      "From a browser this works on its own; send `tracking` (or the flat `utm_*`, `gclid`, `fbclid`, `page_url`, `referrer` fields) for the campaign and the page they first landed on. " +
      "Add the Kyra tracking script to every page and send `tracking: KyraTrack.get()`. From a server, forward the visitor's `ip_address` and `user_agent`, or the lead has no place or device.",
    properties: {
      name: { type: "string", example: "Priya Sharma" },
      email: { type: "string", format: "email", example: "priya@example.com" },
      phone: { type: "string", example: "+919876543210" },
      message: { type: "string", example: "Interested in your service" },
      company: { type: "string" },
      website: { type: "string" },
      city: { type: "string", description: "Typed by the visitor: shown instead of the place found from the IP." },
      state: { type: "string" },
      country: { type: "string" },
      customFields: { type: "object", additionalProperties: { type: "string" }, example: { service: "Home visit" } },
      tracking: { $ref: "#/components/schemas/LeadTracking" },
      utm_source: { type: "string", example: "google" },
      utm_medium: { type: "string", example: "cpc" },
      utm_campaign: { type: "string", example: "goa-winter" },
      utm_term: { type: "string" },
      utm_content: { type: "string" },
      gclid: { type: "string", description: "Google Ads click id" },
      fbclid: { type: "string", description: "Facebook / Instagram click id" },
      page_url: { type: "string", format: "uri", description: "The page the form was on" },
      referrer: { type: "string", format: "uri" },
      ip_address: { type: "string", description: "Server-to-server only: the visitor's IP address" },
      user_agent: { type: "string", description: "Server-to-server only: the visitor's browser User-Agent" },
    },
  },
  LeadTracking: {
    type: "object",
    description: "What `KyraTrack.get()` returns. All optional.",
    properties: {
      pageUrl: { type: "string", format: "uri" },
      pageTitle: { type: "string" },
      referrer: { type: "string", format: "uri", description: "The site that sent the visitor (first visit)" },
      landingPage: { type: "string", format: "uri", description: "The first page of their first visit" },
      utm: { type: "object", properties: { source: { type: "string" }, medium: { type: "string" }, campaign: { type: "string" }, term: { type: "string" }, content: { type: "string" } } },
      clickIds: { type: "object", properties: { gclid: { type: "string" }, fbclid: { type: "string" }, msclkid: { type: "string" }, ttclid: { type: "string" } } },
      firstTouch: { type: "object", properties: { source: { type: "string" }, medium: { type: "string" }, campaign: { type: "string" }, landingPage: { type: "string" }, referrer: { type: "string" }, at: { type: "string", format: "date-time" } } },
      firstVisitAt: { type: "string", format: "date-time" },
      visits: { type: "integer" },
      pagesViewed: { type: "integer" },
      language: { type: "string", example: "en-IN" },
      timezone: { type: "string", example: "Asia/Kolkata" },
      screen: { type: "string", example: "390x844" },
    },
  },
  Organization: {
    type: "object",
    properties: {
      id: { type: "string" },
      name: { type: "string", maxLength: 120 },
      logoUrl: { type: "string", format: "uri" },
      industry: { type: "string" },
      companySize: { type: "string", example: "11-50" },
      website: { type: "string" },
      phone: { type: "string", example: "+919876543210" },
      currency: { type: "string", example: "INR" },
      taxId: { type: "string", description: "GSTIN in India" },
      address: {
        type: "object",
        properties: { country: { type: "string" }, state: { type: "string" }, city: { type: "string" }, line1: { type: "string" }, line2: { type: "string" }, pincode: { type: "string" } },
      },
      privacyPolicy: { type: "string" },
      terms: { type: "string" },
      createdAt: { type: "string", format: "date-time" },
    },
  },
  ConfigItem: {
    type: "object",
    properties: {
      _id: { type: "string" },
      key: { type: "string", example: "follow_up", description: "Made by the server from the label; fixed after creation." },
      label: { type: "string", maxLength: 40, example: "Follow up" },
      color: { type: "string", pattern: "^#[0-9A-F]{6}$", example: "#8B5CF6" },
      order: { type: "integer" },
      system: { type: "boolean", description: "System statuses can be renamed and recoloured, not deleted." },
    },
  },
  Automation: {
    type: "object",
    properties: {
      id: { type: "string" },
      name: { type: "string", example: "Assign Facebook leads" },
      trigger: { type: "string", example: "lead_created" },
      conditions: { type: "array", items: { type: "object", properties: { field: { type: "string" }, operator: { type: "string" }, values: { type: "array", items: { type: "string" } } } } },
      actions: { type: "array", items: { type: "object", properties: { type: { type: "string", example: "assign_lead_to_user" }, config: { type: "object" } } } },
      status: { type: "string", enum: ["draft", "published"] },
      isActive: { type: "boolean", description: "Published automations can be paused (false)." },
    },
  },
  WaCampaignVariable: {
    type: "object",
    required: ["key", "source"],
    description:
      "What fills one template slot. Slot keys come from the template's `slots`: header:media, header:<name>, body:<name>, button:<index>. Name sources fall back to \"there\"; email, phone and attribute need a fallback; static needs a value; header media needs an https link.",
    properties: {
      key: { type: "string", example: "body:1" },
      source: { type: "string", enum: ["name", "first_name", "last_name", "phone", "email", "attribute", "static"] },
      value: { type: "string", description: "The text for static, the field name for attribute, the link for header media." },
      fallback: { type: "string", example: "there" },
      filename: { type: "string", description: "Document headers only" },
    },
  },
  WaAudience: {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["all", "filters", "contacts", "retarget"] },
      filters: {
        type: "object",
        properties: {
          sources: { type: "array", items: { type: "string" }, example: ["website"] },
          tags: { type: "array", items: { type: "string" } },
          status: { type: "string" },
        },
      },
      contactIds: { type: "array", items: { type: "string" } },
      retarget: { type: "object", properties: { campaignId: { type: "string" }, segment: { type: "string", enum: ["unread", "failed", "no_reply"] } } },
      excludeOptedOut: { type: "boolean", default: true },
    },
  },
  WaCampaign: {
    type: "object",
    properties: {
      id: { type: "string" },
      name: { type: "string", maxLength: 120 },
      status: { type: "string", enum: ["DRAFT", "SCHEDULED", "QUEUED", "SENDING", "PAUSED", "COMPLETED", "FAILED", "CANCELLED"] },
      templateName: { type: "string" },
      templateLanguage: { type: "string", example: "en" },
      audience: { $ref: "#/components/schemas/WaAudience" },
      variables: { type: "array", items: { $ref: "#/components/schemas/WaCampaignVariable" } },
      scheduledAt: { type: "string", format: "date-time", nullable: true },
      totalRecipients: { type: "integer" },
      sentCount: { type: "integer" },
      deliveredCount: { type: "integer" },
      readCount: { type: "integer" },
      repliedCount: { type: "integer" },
      failedCount: { type: "integer" },
      resendOf: { type: "string", nullable: true },
      startedAt: { type: "string", format: "date-time", nullable: true },
      completedAt: { type: "string", format: "date-time", nullable: true },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
};

export const kyraSwaggerPaths = {
  // ── Incoming webhook ──────────────────────────────────────────────────────
  "/webhook/{accountId}/lead": {
    post: {
      tags: ["Incoming webhook"],
      summary: "Add a lead",
      description:
        "Creates a lead in the workspace, with where it came from (place, device, page, campaign). The token must belong to this workspace and be active. The token can also be sent as an `X-Api-Key` header.",
      security: [{ webhookToken: [] }],
      parameters: [accountId],
      requestBody: { required: true, content: json({ $ref: "#/components/schemas/WebhookLead" }) },
      responses: {
        200: ok("Lead created"),
        400: error("Invalid lead (e.g. bad email or phone)"),
        401: error(
          "Token missing (WEBHOOK_TOKEN_MISSING), not a complete token (WEBHOOK_TOKEN_MALFORMED), unknown or deleted (WEBHOOK_TOKEN_INVALID), or made in another workspace (WEBHOOK_TOKEN_WRONG_WORKSPACE)",
          "WEBHOOK_TOKEN_INVALID",
        ),
        403: error("Token paused, or the plan's lead limit reached", "WEBHOOK_TOKEN_PAUSED"),
      },
    },
  },

  // ── Webhook tokens ────────────────────────────────────────────────────────
  "/webhook/{accountId}/tokens": {
    get: {
      tags: ["Webhook tokens"],
      summary: "List tokens and plan usage",
      security: user,
      parameters: [accountId],
      responses: {
        200: ok("Tokens", {
          type: "object",
          properties: {
            docs: { type: "array", items: { $ref: "#/components/schemas/WebhookToken" } },
            usage: { type: "object", nullable: true, properties: { used: { type: "integer" }, limit: { type: "integer", description: "-1 = unlimited" } } },
            revealUnlocked: { type: "boolean", description: "A code was confirmed in the last few minutes." },
          },
        }),
      },
    },
    post: {
      tags: ["Webhook tokens"],
      summary: "Create a token",
      description: "Returns the full token once. Other tokens are not affected. Limited by the plan (WEBHOOK_LIMIT_REACHED).",
      security: user,
      parameters: [accountId],
      requestBody: {
        required: true,
        content: json({ type: "object", required: ["name"], properties: { name: { type: "string", maxLength: 60 }, description: { type: "string", maxLength: 200 } } }, { name: "Website contact form" }),
      },
      responses: {
        201: ok("Created", { type: "object", properties: { doc: { $ref: "#/components/schemas/WebhookToken" }, token: { type: "string", example: "webhook_3fa9…" } } }, 201),
        400: error("Name missing or too long", "WEBHOOK_TOKEN_INVALID"),
        403: error("Plan limit reached", "WEBHOOK_LIMIT_REACHED"),
      },
    },
  },
  "/webhook/{accountId}/tokens/{tokenId}": {
    patch: {
      tags: ["Webhook tokens"],
      summary: "Rename, pause or resume a token",
      security: user,
      parameters: [accountId, path("tokenId")],
      requestBody: { required: true, content: json({ type: "object", properties: { name: { type: "string" }, description: { type: "string" }, isActive: { type: "boolean" } } }, { isActive: false }) },
      responses: { 200: ok("Updated", doc("WebhookToken")), 404: error("Token not found", "WEBHOOK_TOKEN_NOT_FOUND") },
    },
    delete: {
      tags: ["Webhook tokens"],
      summary: "Delete a token",
      security: user,
      parameters: [accountId, path("tokenId")],
      responses: { 200: ok("Deleted"), 404: error("Token not found", "WEBHOOK_TOKEN_NOT_FOUND") },
    },
  },
  "/webhook/{accountId}/tokens/reveal-code": {
    post: {
      tags: ["Webhook tokens"],
      summary: "Email a code to show tokens",
      security: user,
      parameters: [accountId],
      responses: {
        200: ok("Code sent", { type: "object", properties: { doc: { type: "object", properties: { sentTo: { type: "string", example: "pr•••@example.com" }, expiresInSeconds: { type: "integer" } } } } }),
        429: error("Too many codes", "OTP_RATE_LIMITED"),
      },
    },
  },
  "/webhook/{accountId}/tokens/{tokenId}/reveal": {
    post: {
      tags: ["Webhook tokens"],
      summary: "Show a token",
      description: "Needs the emailed code, unless one was confirmed in the last WEBHOOK_REVEAL_MINUTES (default 10).",
      security: user,
      parameters: [accountId, path("tokenId")],
      requestBody: { content: json({ type: "object", properties: { otp: { type: "string", example: "123456" } } }) },
      responses: {
        200: ok("The token", { type: "object", properties: { doc: { type: "object", properties: { token: { type: "string" }, unlockedForSeconds: { type: "integer" } } } } }),
        400: error("Wrong or expired code", "OTP_INVALID"),
        403: error("Code required", "REVEAL_CODE_REQUIRED"),
        409: error("Token made before tokens could be shown again", "WEBHOOK_TOKEN_NOT_REVEALABLE"),
      },
    },
  },

  // ── Sign-in ───────────────────────────────────────────────────────────────
  "/auth/register": {
    post: {
      tags: ["Sign-in"],
      summary: "Create an account",
      requestBody: {
        required: true,
        content: json({ type: "object", required: ["email", "password"], properties: { firstName: { type: "string" }, lastName: { type: "string" }, email: { type: "string" }, password: { type: "string" }, phone: { type: "string" } } }),
      },
      responses: { 201: ok("Account created; result has the user and token"), 400: error("Invalid details"), 409: error("Email already registered"), 429: error("Too many sign-ups") },
    },
  },
  "/auth/login": {
    post: {
      tags: ["Sign-in"],
      summary: "Sign in with email and password",
      requestBody: { required: true, content: json({ type: "object", required: ["email", "password"], properties: { email: { type: "string" }, password: { type: "string" } } }) },
      responses: { 200: ok("Signed in; result has the user and token"), 401: error("Wrong email or password"), 429: error("Too many failed attempts") },
    },
  },
  "/auth/login-otp/request": {
    post: {
      tags: ["Sign-in"],
      summary: "Email a sign-in code",
      description: "Always 200, whether or not the email is registered.",
      requestBody: { required: true, content: json({ type: "object", properties: { email: { type: "string" } } }) },
      responses: { 200: ok("Code sent if the account exists"), 429: error("Too many codes", "OTP_RATE_LIMITED") },
    },
  },
  "/auth/login-otp/verify": {
    post: {
      tags: ["Sign-in"],
      summary: "Sign in with the emailed code",
      requestBody: { required: true, content: json({ type: "object", properties: { email: { type: "string" }, otp: { type: "string" } } }) },
      responses: { 200: ok("Signed in"), 400: error("Code expired or too many attempts", "OTP_EXPIRED"), 401: error("Invalid code", "OTP_INVALID") },
    },
  },
  "/auth/forgot-password": {
    post: {
      tags: ["Sign-in"],
      summary: "Email a password-reset link and code",
      requestBody: { required: true, content: json({ type: "object", properties: { email: { type: "string" } } }) },
      responses: { 201: ok("Sent if the account exists", undefined, 201), 429: error("Too many requests", "OTP_RATE_LIMITED") },
    },
  },
  "/auth/verify-otp": {
    post: {
      tags: ["Sign-in"],
      summary: "Swap the reset code for a reset token",
      requestBody: { required: true, content: json({ type: "object", properties: { email: { type: "string" }, otp: { type: "string" } } }) },
      responses: { 200: ok("result.doc = resetToken"), 400: error("Expired or invalid code") },
    },
  },
  "/auth/reset-password/check": {
    post: {
      tags: ["Sign-in"],
      summary: "Check a reset link is still valid",
      requestBody: { required: true, content: json({ type: "object", properties: { resetToken: { type: "string" } } }) },
      responses: { 200: ok("Valid"), 400: error("Used or expired") },
    },
  },
  "/auth/reset-password": {
    post: {
      tags: ["Sign-in"],
      summary: "Set a new password",
      requestBody: { required: true, content: json({ type: "object", properties: { resetToken: { type: "string" }, newPassword: { type: "string" } } }) },
      responses: { 200: ok("Password changed"), 400: error("Weak password or expired link") },
    },
  },
  "/auth/me": {
    get: { tags: ["Sign-in"], summary: "The signed-in user", security: user, responses: { 200: ok("User"), 401: error("Not signed in") } },
  },

  // ── Company ───────────────────────────────────────────────────────────────
  "/organization/{organizationId}": {
    get: {
      tags: ["Company"],
      summary: "Company details",
      description: "Only the signed-in user's own organization (others: 404).",
      security: user,
      parameters: [path("organizationId")],
      responses: { 200: ok("Company", doc("Organization")), 404: error("Not your organization") },
    },
    put: {
      tags: ["Company"],
      summary: "Update company details",
      description: "Send only the fields to change; an empty string clears a field. Needs organization.edit.",
      security: user,
      parameters: [path("organizationId")],
      requestBody: { required: true, content: json({ $ref: "#/components/schemas/Organization" }, { name: "Aarohi Retail", website: "https://aarohi.in" }) },
      responses: { 200: ok("Company details saved", doc("Organization")), 400: error("Invalid field", "ORGANIZATION_INVALID"), 404: error("Not your organization") },
    },
  },

  // ── Configuration ─────────────────────────────────────────────────────────
  "/configuration": {
    get: {
      tags: ["Configuration"],
      summary: "Statuses of a module",
      security: user,
      parameters: [
        { name: "module", in: "query", required: true, schema: { type: "string", enum: ["lead", "conversation"] } },
        { name: "configType", in: "query", required: true, schema: { type: "string", example: "status" } },
      ],
      responses: { 200: ok("Config with values (sorted)", { type: "object", properties: { doc: { type: "object", properties: { id: { type: "string" }, values: { type: "array", items: { $ref: "#/components/schemas/ConfigItem" } } } } } }) },
    },
  },
  "/configuration/{configId}": {
    post: {
      tags: ["Configuration"],
      summary: "Add a status",
      description: "Up to 50 per list. The key is made from the label.",
      security: user,
      parameters: [path("configId")],
      requestBody: { required: true, content: json({ type: "object", required: ["label", "color"], properties: { label: { type: "string" }, color: { type: "string" } } }, { label: "Follow up", color: "#8B5CF6" }) },
      responses: { 201: ok("Added", undefined, 201), 400: error("Invalid label or colour", "CONFIG_ITEM_INVALID"), 409: error("Name already used") },
    },
  },
  "/configuration/{configId}/order": {
    patch: {
      tags: ["Configuration"],
      summary: "Save a new order",
      description: "Send every status id in the new order.",
      security: user,
      parameters: [path("configId")],
      requestBody: { required: true, content: json({ type: "object", properties: { items: { type: "array", items: { type: "object", properties: { _id: { type: "string" }, order: { type: "integer" } } } } } }) },
      responses: { 200: ok("Saved"), 400: error("Ids missing or changed", "CONFIG_ORDER_STALE") },
    },
  },
  "/configuration/{configId}/{itemId}": {
    put: {
      tags: ["Configuration"],
      summary: "Rename or recolour a status",
      security: user,
      parameters: [path("configId"), path("itemId")],
      requestBody: { required: true, content: json({ type: "object", properties: { label: { type: "string" }, color: { type: "string" } } }) },
      responses: { 200: ok("Saved"), 409: error("Name already used") },
    },
    delete: {
      tags: ["Configuration"],
      summary: "Delete a custom status",
      security: user,
      parameters: [path("configId"), path("itemId")],
      responses: { 200: ok("Deleted"), 403: error("System statuses can't be deleted") },
    },
  },

  // ── Data ──────────────────────────────────────────────────────────────────
  "/activity-logs/{accountId}": {
    get: {
      tags: ["Data"],
      summary: "Activity log",
      description: "Who did what, newest first. Needs activityLogs.view.",
      security: user,
      parameters: [
        accountId,
        { name: "page", in: "query", schema: { type: "integer", default: 1 } },
        { name: "limit", in: "query", schema: { type: "integer", default: 20 } },
        { name: "search", in: "query", schema: { type: "string" } },
        { name: "entityType", in: "query", schema: { type: "string", example: "lead" } },
        { name: "entityId", in: "query", schema: { type: "string" } },
        { name: "action", in: "query", schema: { type: "string", example: "lead.updated" } },
        { name: "actorType", in: "query", schema: { type: "string", enum: ["user", "system", "chatbot"] } },
        { name: "startDate", in: "query", schema: { type: "string", format: "date-time" } },
        { name: "endDate", in: "query", schema: { type: "string", format: "date-time" } },
      ],
      responses: { 200: ok("Logs with pagination") },
    },
  },
  "/account/{accountId}/storage/media": {
    get: {
      tags: ["Data"],
      summary: "Media files of one kind",
      description:
        "Newest first: WhatsApp chat files and uploads (kind image | video | audio | document) or email attachments (emailAttachment). S3 files come with a signed `url` (15 minutes); WhatsApp files kept by Meta with a `proxyPath`. Page with `before` = the last item's createdAt (`nextBefore`). Needs storage.view.",
      security: user,
      parameters: [
        accountId,
        { name: "kind", in: "query", required: true, schema: { type: "string", enum: ["image", "video", "audio", "document", "emailAttachment"] } },
        { name: "before", in: "query", schema: { type: "string", format: "date-time" } },
        { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 60, default: 24 } },
      ],
      responses: {
        200: ok("Files", {
          type: "object",
          properties: {
            docs: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string", description: "wa_<message> · up_<upload> · em_<email>_<key>" },
                  kind: { type: "string" },
                  source: { type: "string", enum: ["whatsapp", "upload", "email"] },
                  name: { type: "string" },
                  mimeType: { type: "string", nullable: true },
                  size: { type: "integer", nullable: true },
                  createdAt: { type: "string", format: "date-time" },
                  url: { type: "string" },
                  proxyPath: { type: "string" },
                  direction: { type: "string", enum: ["received", "sent"] },
                  conversationId: { type: "string" },
                  subject: { type: "string" },
                },
              },
            },
            nextBefore: { type: "string", nullable: true },
          },
        }),
        400: error("Unknown kind", "MEDIA_KIND_INVALID"),
      },
    },
    post: {
      tags: ["Data"],
      summary: "Record an uploaded file (verifies it)",
      description:
        "Step 2 of an upload. Checks the object in S3: it exists, its type is allowed, its size is within the type's limit and its first bytes match the type. A file that fails is deleted. Needs storage.edit.",
      security: user,
      parameters: [accountId],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["key"], properties: { key: { type: "string" }, name: { type: "string" } } } } } },
      responses: {
        201: ok("The recorded file", undefined, 201),
        400: error("Not uploaded, wrong type, too large, or content doesn't match the type", "MEDIA_VERIFY_FAILED"),
      },
    },
  },
  "/account/{accountId}/storage/media/upload-url": {
    post: {
      tags: ["Data"],
      summary: "Signed upload for a media file",
      description:
        "Step 1 of an upload. Photos (JPG, PNG, WebP) up to 5 MB, videos (MP4, 3GP, WebM, MOV) and documents (PDF, Word, Excel, PowerPoint, text) up to 100 MB, audio (MP3, M4A, AAC, OGG, AMR, WAV) up to 16 MB. PUT the file to `uploadUrl` with exactly `contentType`, then POST /storage/media with the key. Needs storage.edit.",
      security: user,
      parameters: [accountId],
      requestBody: {
        required: true,
        content: { "application/json": { schema: { type: "object", required: ["fileName", "mimeType", "fileSize"], properties: { fileName: { type: "string" }, mimeType: { type: "string" }, fileSize: { type: "integer" } } } } },
      },
      responses: {
        200: ok("Upload URL", { type: "object", properties: { doc: { type: "object", properties: { uploadUrl: { type: "string" }, key: { type: "string" }, contentType: { type: "string" }, kind: { type: "string" }, maxSize: { type: "integer" } } } } }),
        400: error("Type not allowed, empty or too large", "MEDIA_TYPE_NOT_ALLOWED"),
      },
    },
  },
  "/account/{accountId}/storage/media/{fileId}": {
    delete: {
      tags: ["Data"],
      summary: "Delete a media file",
      description:
        "Moves the file to the recycle bin (hidden from the list and totals, restorable for 30 days, then deleted for good). With ?permanent=1 it is deleted for good now: uploads and email attachments are deleted from storage; WhatsApp files are removed from Kyra (and our S3 copy) and the message stays, marked as removed. Attachments of emails not sent yet are kept (409). Needs storage.edit.",
      security: user,
      parameters: [accountId, path("fileId", "Id from the media list"), { name: "permanent", in: "query", schema: { type: "string", enum: ["1"] }, description: "Skip the recycle bin" }],
      responses: {
        200: ok("Deleted", { type: "object", properties: { doc: { type: "object", properties: { removed: { type: "integer" }, bytes: { type: "integer" }, permanent: { type: "boolean" } } } } }),
        404: error("No such file in this workspace", "MEDIA_NOT_FOUND"),
        409: error("The email hasn't been sent yet", "MEDIA_EMAIL_PENDING"),
      },
    },
  },
  "/account/{accountId}/storage": {
    get: {
      tags: ["Data"],
      summary: "Records per module",
      description: "Record count and approximate size per module (collection average × count), plus media files (chat photos, videos, audio, documents, email attachments). Cached 2 minutes; ?fresh=1 recounts. Needs storage.view.",
      security: user,
      parameters: [accountId, { name: "fresh", in: "query", schema: { type: "string", enum: ["1"] } }],
      responses: {
        200: ok("Storage", {
          type: "object",
          properties: {
            doc: {
              type: "object",
              properties: {
                modules: { type: "array", items: { type: "object", properties: { key: { type: "string" }, label: { type: "string" }, group: { type: "string" }, count: { type: "integer" }, approxBytes: { type: "integer" } } } },
                totals: { type: "object", properties: { records: { type: "integer" }, approxBytes: { type: "integer" } } },
                media: {
                  type: "object",
                  description: "Files in WhatsApp chats (image, video, audio, document) and email attachments. bytes sums the files that recorded a size (withSize of count).",
                  properties: {
                    kinds: {
                      type: "array",
                      items: { type: "object", properties: { key: { type: "string" }, label: { type: "string" }, count: { type: "integer" }, bytes: { type: "integer" }, withSize: { type: "integer" } } },
                    },
                    totals: { type: "object", properties: { files: { type: "integer" }, bytes: { type: "integer" } } },
                  },
                },
                recycleBin: { type: "integer" },
                updatedAt: { type: "string", format: "date-time" },
              },
            },
          },
        }),
        404: error("Workspace not in your organization"),
      },
    },
  },

  // ── Automations ───────────────────────────────────────────────────────────
  "/automation/{accountId}": {
    get: { tags: ["Automations"], summary: "List automations", security: user, parameters: [accountId], responses: { 200: ok("Automations", { type: "object", properties: { docs: { type: "array", items: { $ref: "#/components/schemas/Automation" } } } }) } },
    post: {
      tags: ["Automations"],
      summary: "Create an automation",
      security: user,
      parameters: [accountId],
      requestBody: { required: true, content: json({ $ref: "#/components/schemas/Automation" }) },
      responses: { 201: ok("Created", doc("Automation"), 201) },
    },
  },
  "/automation/{accountId}/{automationId}": {
    put: {
      tags: ["Automations"],
      summary: "Update, publish, pause or resume",
      description: "Editing doesn't change isActive unless it is sent.",
      security: user,
      parameters: [accountId, path("automationId")],
      requestBody: { required: true, content: json({ $ref: "#/components/schemas/Automation" }) },
      responses: { 200: ok("Saved") },
    },
    delete: { tags: ["Automations"], summary: "Delete an automation", security: user, parameters: [accountId, path("automationId")], responses: { 200: ok("Deleted"), 404: error("Not in this workspace") } },
  },
  // ── WhatsApp campaigns ────────────────────────────────────────────────────
  "/whatsapp/account/{accountId}/broadcast/insights": {
    get: {
      tags: ["WhatsApp campaigns"],
      summary: "Marketing overview for a period",
      description:
        "Totals, rates and change vs the previous period of the same length (sent growth %, rate changes in points), funnel, a row per day, reads and replies by hour and weekday (in `tz`), time to read / reply, failure reasons, top campaigns, template results, active campaigns and estimated cost (`WHATSAPP_MARKETING_RATE`).",
      security: user,
      parameters: [
        accountId,
        { name: "range", in: "query", required: false, schema: { type: "string", enum: ["7d", "30d", "90d"], default: "30d" } },
        { name: "tz", in: "query", required: false, description: "IANA time zone for days and hours; UTC when missing or unknown.", schema: { type: "string", example: "Asia/Kolkata" } },
      ],
      responses: { 200: ok("Overview (`doc`); an unknown range falls back to 30d") },
    },
  },
  "/whatsapp/account/{accountId}/broadcast/templates/performance": {
    get: {
      tags: ["WhatsApp campaigns"],
      summary: "Campaign results per template",
      description: "One row per template used by a non-draft campaign: campaigns, sent, delivered, read, replied, failed, last used, and the rates.",
      security: user,
      parameters: [accountId],
      responses: { 200: ok("Rows (`docs`)") },
    },
  },
  "/whatsapp/account/{accountId}/broadcast/templates": {
    get: {
      tags: ["WhatsApp campaigns"],
      summary: "Approved Marketing templates",
      description: "Each template comes with `slots`: what a campaign must fill (header media, header/body variables, dynamic link endings, coupon codes), with a label and Meta's example.",
      security: user,
      parameters: [accountId],
      responses: { 200: ok("Templates with slots") },
    },
  },
  "/whatsapp/account/{accountId}/broadcast/audiences/options": {
    get: {
      tags: ["WhatsApp campaigns"],
      summary: "Sources and tags to pick from",
      security: user,
      parameters: [accountId],
      responses: {
        200: ok("Options", {
          type: "object",
          properties: {
            doc: {
              type: "object",
              properties: {
                sources: { type: "array", items: { type: "object", properties: { value: { type: "string" }, count: { type: "integer" } } } },
                tags: { type: "array", items: { type: "object", properties: { value: { type: "string" }, count: { type: "integer" } } } },
                withPhone: { type: "integer" },
                optedOut: { type: "integer" },
              },
            },
          },
        }),
      },
    },
  },
  "/whatsapp/account/{accountId}/broadcast/audiences/preview": {
    post: {
      tags: ["WhatsApp campaigns"],
      summary: "Count an audience",
      description: "How many contacts would receive it, how many are left out (opted out, duplicate number) and the estimated cost (WHATSAPP_MARKETING_RATE per delivered message).",
      security: user,
      parameters: [accountId],
      requestBody: { required: true, content: json({ type: "object", properties: { audience: { $ref: "#/components/schemas/WaAudience" } } }) },
      responses: { 200: ok("Count and cost"), 400: error("Invalid audience", "CAMPAIGN_INVALID") },
    },
  },
  "/whatsapp/account/{accountId}/broadcast/campaigns": {
    get: {
      tags: ["WhatsApp campaigns"],
      summary: "List campaigns",
      description: "Newest first, with `counts` per status for the tabs.",
      security: user,
      parameters: [
        accountId,
        { name: "status", in: "query", schema: { type: "string" } },
        { name: "search", in: "query", schema: { type: "string", maxLength: 80 } },
        { name: "page", in: "query", schema: { type: "integer", default: 1 } },
        { name: "limit", in: "query", schema: { type: "integer", default: 20 } },
      ],
      responses: {
        200: ok("Campaigns", {
          type: "object",
          properties: {
            docs: { type: "array", items: { $ref: "#/components/schemas/WaCampaign" } },
            counts: { type: "object", additionalProperties: { type: "integer" }, example: { DRAFT: 2, COMPLETED: 5 } },
            pagination: { type: "object" },
          },
        }),
      },
    },
    post: {
      tags: ["WhatsApp campaigns"],
      summary: "Create a campaign (draft)",
      security: user,
      parameters: [accountId],
      requestBody: {
        required: true,
        content: json(
          { type: "object", required: ["name", "templateName"], properties: { name: { type: "string" }, templateName: { type: "string" }, templateLanguage: { type: "string" }, audience: { $ref: "#/components/schemas/WaAudience" }, variables: { type: "array", items: { $ref: "#/components/schemas/WaCampaignVariable" } } } },
          { name: "April offer", templateName: "april_offer", templateLanguage: "en", audience: { mode: "filters", filters: { sources: ["website"] } }, variables: [{ key: "body:1", source: "first_name", fallback: "there" }] },
        ),
      },
      responses: { 201: ok("Created", doc("WaCampaign"), 201), 400: error("Invalid field", "CAMPAIGN_INVALID") },
    },
  },
  "/whatsapp/account/{accountId}/broadcast/campaigns/{id}": {
    get: { tags: ["WhatsApp campaigns"], summary: "One campaign", security: user, parameters: [accountId, path("id")], responses: { 200: ok("Campaign", doc("WaCampaign")), 404: error("Not in this workspace") } },
    patch: {
      tags: ["WhatsApp campaigns"],
      summary: "Edit a draft or scheduled campaign",
      security: user,
      parameters: [accountId, path("id")],
      requestBody: { required: true, content: json({ $ref: "#/components/schemas/WaCampaign" }) },
      responses: { 200: ok("Saved", doc("WaCampaign")), 400: error("Invalid field or not editable", "CAMPAIGN_INVALID") },
    },
    delete: { tags: ["WhatsApp campaigns"], summary: "Delete a campaign", security: user, parameters: [accountId, path("id")], responses: { 200: ok("Deleted"), 404: error("Not in this workspace") } },
  },
  "/whatsapp/account/{accountId}/broadcast/campaigns/{id}/send": {
    post: {
      tags: ["WhatsApp campaigns"],
      summary: "Send now",
      description: "Fails with CAMPAIGN_VARIABLES_MISSING when a template slot isn't filled.",
      security: user,
      parameters: [accountId, path("id")],
      responses: { 200: ok("Queued"), 400: error("Slots not filled", "CAMPAIGN_VARIABLES_MISSING") },
    },
  },
  "/whatsapp/account/{accountId}/broadcast/campaigns/{id}/schedule": {
    post: {
      tags: ["WhatsApp campaigns"],
      summary: "Schedule",
      security: user,
      parameters: [accountId, path("id")],
      requestBody: { required: true, content: json({ type: "object", required: ["scheduledAt"], properties: { scheduledAt: { type: "string", format: "date-time" } } }) },
      responses: { 200: ok("Scheduled"), 400: error("Time in the past or slots not filled", "CAMPAIGN_VARIABLES_MISSING") },
    },
  },
  "/whatsapp/account/{accountId}/broadcast/campaigns/{id}/resend": {
    post: {
      tags: ["WhatsApp campaigns"],
      summary: "Retry failures",
      description: "Creates and queues a campaign to the failed recipients whose failure can be retried (not: number not on WhatsApp, opted out).",
      security: user,
      parameters: [accountId, path("id")],
      responses: { 200: ok("Retry campaign", doc("WaCampaign")), 400: error("No retryable failures", "NOTHING_TO_RETRY") },
    },
  },
  "/whatsapp/account/{accountId}/broadcast/campaigns/{id}/retarget": {
    post: {
      tags: ["WhatsApp campaigns"],
      summary: "Follow up on a segment",
      description: "Creates a draft aimed at one segment of this campaign: unread (sent or delivered, not read), failed (retryable) or no_reply (delivered or read, no reply).",
      security: user,
      parameters: [accountId, path("id")],
      requestBody: { required: true, content: json({ type: "object", required: ["segment"], properties: { segment: { type: "string", enum: ["unread", "failed", "no_reply"] }, templateName: { type: "string" }, templateLanguage: { type: "string" }, name: { type: "string" } } }) },
      responses: {
        201: ok("Draft", { type: "object", properties: { doc: { $ref: "#/components/schemas/WaCampaign" }, segmentCount: { type: "integer" } } }, 201),
        400: error("Nobody in that segment, or the template isn't approved", "SEGMENT_EMPTY"),
      },
    },
  },
  "/whatsapp/account/{accountId}/broadcast/campaigns/{id}/analytics": {
    get: {
      tags: ["WhatsApp campaigns"],
      summary: "Report",
      security: user,
      parameters: [accountId, path("id")],
      responses: {
        200: ok("Report", {
          type: "object",
          properties: {
            doc: {
              type: "object",
              properties: {
                campaign: { $ref: "#/components/schemas/WaCampaign" },
                funnel: { type: "object", properties: { sent: { type: "integer" }, delivered: { type: "integer" }, read: { type: "integer" }, replied: { type: "integer" } } },
                failureReasons: {
                  type: "array",
                  items: { type: "object", properties: { group: { type: "string", example: "invalid_number" }, label: { type: "string" }, hint: { type: "string" }, retryable: { type: "boolean" }, count: { type: "integer" } } },
                },
                segments: { type: "object", properties: { unread: { type: "integer" }, failed: { type: "integer" }, no_reply: { type: "integer" } } },
                cost: { type: "object", properties: { rate: { type: "number" }, currency: { type: "string" }, recipients: { type: "integer" }, total: { type: "number" } } },
              },
            },
          },
        }),
      },
    },
  },
  "/whatsapp/account/{accountId}/broadcast/campaigns/{id}/recipients": {
    get: {
      tags: ["WhatsApp campaigns"],
      summary: "Recipients",
      description: "Failed rows carry a plain-words `reason`.",
      security: user,
      parameters: [
        accountId,
        path("id"),
        { name: "status", in: "query", schema: { type: "string", enum: ["SENT", "DELIVERED", "READ", "FAILED"] } },
        { name: "search", in: "query", schema: { type: "string" }, description: "Name or number" },
        { name: "page", in: "query", schema: { type: "integer", default: 1 } },
      ],
      responses: { 200: ok("Recipients with pagination") },
    },
  },
  "/whatsapp/account/{accountId}/broadcast/test": {
    post: {
      tags: ["WhatsApp campaigns"],
      summary: "Send a test",
      security: user,
      parameters: [accountId],
      requestBody: {
        required: true,
        content: json({ type: "object", required: ["phone", "templateName"], properties: { phone: { type: "string", example: "+919876543210" }, templateName: { type: "string" }, templateLanguage: { type: "string" }, variables: { type: "array", items: { $ref: "#/components/schemas/WaCampaignVariable" } } } }),
      },
      responses: { 200: ok("Sent"), 400: error("Slots not filled or Meta refused", "CAMPAIGN_VARIABLES_MISSING") },
    },
  },
  "/email-marketing/{accountId}/templates": {
    get: {
      tags: ["Email templates"],
      summary: "List templates with results",
      description: "This workspace's templates, newest edit first. Each has `stats` (campaigns made from it and their sent / opened / clicked totals and rates), `automations` using it and `lastUsedAt`.",
      security: user,
      parameters: [accountId],
      responses: { 200: ok("Templates", { type: "object", properties: { docs: { type: "array", items: { $ref: "#/components/schemas/EmailTemplate" } } } }) },
    },
    post: {
      tags: ["Email templates"],
      summary: "Create a template",
      security: user,
      parameters: [accountId],
      requestBody: { required: true, content: json({ $ref: "#/components/schemas/EmailTemplateInput" }) },
      responses: { 200: ok("Created", doc("EmailTemplate")), 400: error("Missing name, subject or email; unknown category; too large", "EMAIL_TEMPLATE_INVALID") },
    },
  },
  "/email-marketing/{accountId}/templates/{templateId}": {
    patch: {
      tags: ["Email templates"],
      summary: "Update a template",
      description: "Send only the fields that change. Each save adds 1 to `version`.",
      security: user,
      parameters: [accountId, path("templateId", "Template id")],
      requestBody: { required: true, content: json({ $ref: "#/components/schemas/EmailTemplateInput" }) },
      responses: {
        200: ok("Updated", doc("EmailTemplate")),
        400: error("Invalid or empty update", "EMAIL_TEMPLATE_INVALID"),
        404: error("Not a template of this workspace", "EMAIL_TEMPLATE_NOT_FOUND"),
      },
    },
    delete: {
      tags: ["Email templates"],
      summary: "Delete a template",
      description: "Campaigns and automations made from it keep their own copy of the email.",
      security: user,
      parameters: [accountId, path("templateId", "Template id")],
      responses: { 200: ok("Deleted"), 404: error("Not a template of this workspace", "EMAIL_TEMPLATE_NOT_FOUND") },
    },
  },
  "/email-marketing/{accountId}/templates/{templateId}/duplicate": {
    post: {
      tags: ["Email templates"],
      summary: "Make a copy",
      security: user,
      parameters: [accountId, path("templateId", "Template id")],
      responses: { 200: ok("Copy created", doc("EmailTemplate")), 404: error("Not a template of this workspace", "EMAIL_TEMPLATE_NOT_FOUND") },
    },
  },
};
