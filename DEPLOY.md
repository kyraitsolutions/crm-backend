# Deploying Kyra CRM (backend)

Read this **before every production deploy** and go through every open item in section 2.

Frontend steps: `crm-frontend/DEPLOY.md`. **Always deploy the backend first**, then the frontend:
the new frontend needs the new API, and the old frontend keeps working against the new API.

---

## 1. Every deploy (routine)

1. **Branch:** deploy the latest `fix/<area>` branch. Branches are stacked (each is cut from the
   previous one), so the newest one contains all earlier work. Never push straight to `main`.
2. **Checks** on the branch you deploy:
   ```bash
   npm ci --legacy-peer-deps     # @langchain/community has a zod peer conflict; plain npm ci stops
   npm run build                 # tsc, must finish with no errors
   npm run test:docs             # API docs are valid
   ```
   Plus the `npm run test:<area>` checks of the areas in this release (listed in `README.md`).
3. **Env:** compare the server's env with `.env.example`. On the EC2 server (`/var/www/crm-backend`,
   PM2 apps `crm-backend` and `crm-worker`) both apps run with `NODE_ENV=production`, so they read
   `.env.production` **first** and `.env` only for keys it lacks. Run one-off scripts as
   `NODE_ENV=production npm run …` so they use the same values. The server has 0.9 GB RAM plus 4 GB
   swap: the build takes several minutes. New keys for this release are listed in
   section 2. The full list with where to get each key: `design/KyraCRM-Work-Tracker.xlsx` › "Env keys"
   and `design/KyraCRM-ENV-Setup-Guide.md`.
4. **Migrations:** run the one-off scripts in section 2 **against the production database**
   (with the production `DATABASE_URL` in the env of the shell you run them from). Each one has a
   dry run; read its output before running it with `--apply`.
5. **Deploy the API and the worker together.** The worker (`src/workers/index.ts`: email,
   WhatsApp, follow-up reminders, subscriptions) runs the same code; an old worker with a new API
   (or the reverse) sends emails and campaigns with old logic.
6. **After deploy, check:** `GET /api/health/check` answers 200 with mongodb and redis "up"; sign in (email + password, and Google);
   open Leads, Inbox and Settings; send yourself a sign-in code (proves the email worker runs).
   Indexes added in code build by themselves on boot (`autoIndex`, in the background).
7. **Tick off** what you did in section 2 (move it to section 3 with the date), and add a
   "Release" row with the commit ids to `design/KyraCRM-Work-Tracker.xlsx`.

---

## 2. Pending for the next production deploy

Everything below is on the `fix/*` branches and **not yet done on production** (production runs
`main`). Do them in this order.

### 2.1 Env keys to set on the server (backend)

| Key | Needed? | What for | Since |
| --- | --- | --- | --- |
| `NODE_ENV=production` | **Required** | Production mode (defaults to development) | `fix/login` |
| `TRUST_PROXY_HOPS=1` | **Required on Render** | Rate limits see the real client IP | `fix/login` |
| `CORS_ORIGINS` | **Required** | Comma-separated frontend URLs allowed to call the API | `fix/login` |
| `FRONTEND_URL`, `BACKEND_URL` | **Required** | Links in emails, reset links, Google return | `fix/login` |
| `FRONT_END_CALLBACK_URL` | **Required** | `https://<frontend>/auth/callback` (Google sign-in) | `fix/login` |
| `WEBHOOK_TOKEN_SECRET` | Strongly recommended | Long random value; keeps webhook API tokens showable. **Set once, never change** (changing it hides older tokens; they keep working) | `fix/webhooks` |
| `WEBHOOK_REVEAL_MINUTES` | Optional (default 10) | How long tokens stay visible after the email code | `fix/webhooks` |
| `GOOGLE_MAPS_API_KEY` | Optional | PIN / ZIP check outside India (Geocoding API) | `fix/onboarding` |
| `GOOGLE_INTEGRATION_CLIENT_ID`, `GOOGLE_INTEGRATION_CLIENT_SECRET` | **Required for Channels › Google sign-in** | The "Kyra AI CRM" web OAuth client (falls back to `GOOGLE_CLIENT_ID` / `_SECRET`). Google Ads lead forms work without it | `fix/google-integration` |
| `GOOGLE_INTEGRATION_REDIRECT_URI` | Optional (default `<BACKEND_URL>/api/public/google/callback`) | Google's return after sign-in; must be in the client's Authorised redirect URIs | `fix/google-integration` |
| `GOOGLE_ADS_DEVELOPER_TOKEN` | Later phase | Google Ads API reports (not used yet) | `fix/google-integration` |
| `GEOIP_TEST_IP` | **Do not set on the server** | Local testing only: gives leads sent from a developer's computer a place. Ignored when `NODE_ENV=production` | `fix/lead-tracking-privacy` |
| `GEOIP_IPAPI_KEY` | Optional (recommended past ~1,000 outside leads a day) | ipapi.co key for the visitor's city / state / country on leads. Free without a key up to 1,000 new IPs a day (each IP is cached 7 days); past that, leads still arrive, just without a place | `fix/lead-source-tracking` |
| `GEOIP_LOOKUP`, `GEOIP_TIMEOUT_MS` | Optional (`on`, 1500) | `off` stops the outside lookup (CDN location headers still work); the most a lookup may add to a lead's creation | `fix/lead-source-tracking` |
| `SES_CONFIGURATION_SET`, `EMAIL_TRACKING_BASE_URL`, `EMAIL_TRACKING_SECRET` | Optional | Email open / click tracking | `fix/email` |
| `META_CONFIG_ID`, `META_WEBHOOK_VERIFY_TOKEN_WA`, `META_WEBHOOK_VERIFY_TOKEN_FB` | Required for WhatsApp / Facebook | WhatsApp connect and incoming messages | `fix/whatsapp-settings` |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Required to sell plans | Upgrade / payment screens | earlier |
| `WHATSAPP_MARKETING_RATE`, `WHATSAPP_RATE_CURRENCY` | Optional (default 0.78, INR) | Cost estimate on WhatsApp campaigns (Meta's marketing price per delivered message); update when Meta changes prices | `fix/whatsapp-campaigns` |
| `ADMIN_JWT_SECRET` | **Required for the admin dashboard** | Long random value (e.g. `openssl rand -hex 48`) that signs Kyra admin sessions. **Different from `JWT_SECRET`.** Changing it signs every admin out. Without it, admin sign-in answers 503 in production | `fix/admin-dashboard` |
| `ADMIN_FRONTEND_URL` | **Required for the admin dashboard** | Where the admin dashboard runs, e.g. `https://admin.kyraitsolutions.com`; invite emails link there. Add it to `CORS_ORIGINS` too | `fix/admin-dashboard` |
| `GOOGLE_CLIENT_ID` (already set for the CRM) | **Required for the admin dashboard** | Admins sign in with Google (same OAuth client as the CRM: no new key) or with email + password. Without it, the Google button is off (passwords still work) | `fix/admin-dashboard` |
| `ADMIN_REMEMBER_DAYS` | Optional (default 30) | How long an admin stays signed in when they tick "Remember me" (otherwise `ADMIN_JWT_EXPIRES_IN`, 12h) | `fix/admin-dashboard` |
| `ADMIN_CLIENT_RETENTION_DAYS` | Optional (default 30; `0` = never) | Days a client deleted in the admin stays restorable; after that the **worker** (`npm run worker`) erases it for good (invoices and payments are kept). "Delete permanently" in the admin erases at once | `fix/admin-dashboard` |
| `ADMIN_ALLOWED_EMAIL_DOMAINS` | Optional (default `kyraitsolutions.com`) | Only these email domains can be invited as admins (comma-separated) | `fix/admin-dashboard` |
| `ADMIN_JWT_EXPIRES_IN`, `ADMIN_LOGIN_WINDOW_SECONDS`, `ADMIN_LOGIN_MAX_FAILURES`, `ADMIN_INVITE_TTL_HOURS`, `ADMIN_RESET_TTL_MINUTES` | Optional (12h, 900, 5, 168, 30) | Admin session length, failed sign-in window and wrong passwords allowed in it, hours an invited person has for their first sign-in, minutes a password-reset link works | `fix/admin-dashboard` |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | Optional (needed to share jobs on LinkedIn) | Kyra's LinkedIn app (products "Sign In with LinkedIn using OpenID Connect" + "Share on LinkedIn"). Without them, Careers works and the LinkedIn card says it isn't set up | `fix/careers-hiring` |
| `LINKEDIN_ORG_POSTING` | Optional (default false) | `true` only after LinkedIn approves the **Community Management API** for the app: then clients can post as their company Page, not only their profile | `fix/careers-hiring` |
| `LINKEDIN_REDIRECT_URI`, `LINKEDIN_API_VERSION` | Optional | Default `<BACKEND_URL>/api/public/careers/linkedin/callback`; API version found automatically (set `YYYYMM` to pin one) | `fix/careers-hiring` |
| `META_ADS_BUDGET_CHECK_MINUTES` | Optional (default 60; 5–720) | How often the **worker** checks Meta ad budgets and spending limits for the "budget running low" alert | `fix/meta-ads` |
| `BILLING_GSTIN`, `BILLING_PAN` | **Set before sending real invoices** | Printed on every invoice. Empty = the invoice prints without them | `fix/admin-dashboard` |
| `BILLING_LEGAL_NAME`, `BILLING_ADDRESS`, `BILLING_STATE`, `BILLING_STATE_CODE`, `BILLING_EMAIL`, `BILLING_PHONE`, `BILLING_WEBSITE`, `BILLING_SAC_CODE`, `BILLING_INVOICE_PREFIX`, `BILLING_DUE_DAYS`, `BILLING_INVOICE_FOOTER` | Optional (Kyra's details; state Uttar Pradesh / 09; SAC 998314; prefix KYRA; 7 days) | Seller block and numbering on invoices. `BILLING_STATE` decides CGST+SGST (same state) vs IGST. Confirm the SAC code with your CA. Don't change the prefix mid-year | `fix/admin-dashboard` |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` (or `FIREBASE_SERVICE_ACCOUNT_PATH`) | Required for app push notifications | Push to the Kyra mobile app (FCM). Values from the Firebase service account key; private key in double quotes on one line with `\n`. Unset = no pushes, server still starts | `sarthak` (push notifications) |

Old keys you can remove: `API_KEY`, `WEBHOOK_VERIFY_TOKEN`, `SMTP_*` (mail goes through SES).
Rename `AWS_SECRET_KEY` → `AWS_SECRET_ACCESS_KEY` (the old name still works).

### 2.2 One-off scripts on the production database

Run from this repo with the **production** `DATABASE_URL` in the env. Dry run first, then `--apply`.

- [x] **Lead form names per workspace** (`fix/lead-forms`). Drops the old global `formName_1`
  index; until then a second workspace can't reuse a form name like "contact".
  ```bash
  npm run migrate:lead-form-indexes            # dry run: lists duplicate names inside a workspace, if any
  npm run migrate:lead-form-indexes -- --apply
  ```
  If the dry run reports duplicates inside one workspace, rename those forms first, then apply.
- [x] **Grant new permissions to existing roles** (`fix/settings-data`: `storage.edit` for the
  Media files upload / delete). The server adds new permission keys on boot but does **not**
  give them to existing ADMIN roles; owners are not affected.
  ```bash
  npm run migrate:sync-permissions             # dry run: shows missing links per role
  npm run migrate:sync-permissions -- --apply
  ```
- [x] **Meta Ads permission** (`fix/meta-ads`): new `metaAds.view` / `.create` / `.edit` / `.send`.
  Give them to existing Admin roles: `npm run migrate:sync-permissions -- --apply` (dry run first).
  Account Managers get view / create / edit but not `metaAds.send` (publishing ads and changing
  budgets spends money); owners have everything.
- [ ] **Careers** (`fix/careers`). No env keys: Careers is off for every workspace until Kyra
  switches it on for one (stored in the database, `careerssettings`; later from the admin dashboard).
  1. Give Admins the new `careers.view` / `careers.edit` permissions: `npm run migrate:sync-permissions -- --apply`
     (owners already have them; Account Managers don't, on purpose, as applicants' details are personal).
  2. Switch Careers on for Kyra's own workspace (`6a7c854242116e6531df0bcb`, Kyra IT Solutions):
     ```bash
     npm run careers:enable -- --account 6a7c854242116e6531df0bcb            # dry run
     npm run careers:enable -- --account 6a7c854242116e6531df0bcb --apply
     ```
     Do the same for a client workspace when Kyra approves it (`--off --apply` switches it off again;
     jobs and applications are kept).
  3. Jobs: the 20 website jobs were already copied into Kyra's workspace on 21 Dec 2026. For another
     workspace: `npm run seed:careers-jobs -- --account <id>` (dry run), then add `--apply`.
  4. Applications are emailed to the addresses in the dashboard's **Careers › Settings**, or to the
     workspace's own email when none are set. SES must be allowed to send to them (any address once
     SES is out of the sandbox).

- [ ] **Careers from the admin** (`fix/careers-hiring`): no script needed any more. Switch Careers on
  per workspace in the admin dashboard (client page › **Careers & hiring**, or the **Hiring** page);
  `npm run careers:enable` still works. Existing workspaces keep their state; new fields default to
  "careers page on the website: on" and "LinkedIn allowed: yes".

- [x] **First Kyra admin** (`fix/admin-dashboard`). Creates `support@kyraitsolutions.com` as an
  active super admin. Sign in with **Sign in with Google** using that account (kyraitsolutions.com
  is on Google Workspace; the first sign-in ties the admin to it), or with email + password if you
  add `--set-password` (it prints a generated password once, or uses `ADMIN_BOOTSTRAP_PASSWORD`).
  ```bash
  npm run admin:bootstrap                                  # dry run: shows the database and what it would do
  npm run admin:bootstrap -- --apply                       # create it (Google sign-in)
  npm run admin:bootstrap -- --set-password --apply        # create it, or give the existing admin a password
  ```
  Everyone else is then added from the dashboard's **Kyra team** page, joins with Google, and can
  add a password from Profile. New collections
  (`adminusers`, `adminauditlogs`, `invoices`, `invoicecounters`, `billingaddons`,
  `billingcoupons`) and their indexes are created on first use; existing data isn't changed.

- [x] **Shorten stored visitor IPs** (`fix/lead-tracking-privacy`). New leads and job applications
  store only the network part of the visitor's IP (`49.36.12.0`), no postal code, and coordinates
  rounded to ~10 km. This cleans up what was saved before. Safe to run twice; nothing else changes.
  ```bash
  npm run migrate:shorten-visitor-ips            # dry run: counts and examples
  npm run migrate:shorten-visitor-ips -- --apply
  ```
  The place-lookup cache moves to new Redis keys (`geoip:v2:<network>`); the old `geoip:v1:<ip>`
  keys expire on their own within 7 days (or delete them: `redis-cli --scan --pattern 'geoip:v1:*' | xargs redis-cli del`).

- [ ] **Do not run `npm run seed:plans` on production** unless the trial plan is missing (sign-up
  then fails with "Trial plan is not configured"). It **overwrites** every plan's price and limits
  with the values in `seedPlan.ts`. It is for fresh / dev databases.

- [x] **Google permission** (`fix/google-integration`): new `google.view` / `google.edit` (Channels ›
  Google). Give them to existing roles: `npm run migrate:sync-permissions` (dry run), then `-- --apply`.

### 2.3 Outside the code (DNS, consoles)

- [ ] **Email deliverability:** turn on SES Easy DKIM for `kyraitsolutions.com` and add the SPF
  record `v=spf1 include:_spf.google.com include:amazonses.com ~all`. Without it, sign-in and
  reset codes can land in Spam.
- [ ] **Google Cloud › OAuth client:** the Authorised redirect URIs must include
  `https://<backend>/api/auth/google/callback` (and `http://localhost:3000/api/auth/google/callback`
  for local work).
- [ ] **Razorpay Dashboard › Webhooks** (`fix/admin-dashboard`): on the existing webhook
  (`https://<backend>/api/subscription/razorpay/webhook`), also tick **payment_link.paid**,
  **payment_link.cancelled** and **payment_link.expired**. Invoices sent from the admin dashboard
  are paid through Payment Links; without `payment_link.paid` they stay "issued" until someone
  presses **Check payment** on the invoice.
- [ ] **Google Cloud › OAuth client › Authorised JavaScript origins** (`fix/admin-dashboard`): add
  the live admin URL (e.g. `https://admin.kyraitsolutions.com`), and for local work
  `http://localhost:5174` and `http://localhost`. Without it, the "Sign in with Google" button on
  the admin dashboard shows "Error 400: origin_mismatch". It's the CRM's existing client
  (`GOOGLE_CLIENT_ID`); keep its current origins and redirect URIs.

- [ ] **Admin dashboard hosting** (`fix/admin-dashboard`): deploy `kyra-admin-frontend` (e.g.
  `admin.kyraitsolutions.com`) with `VITE_API_URL=https://<backend>`; add that address to
  `CORS_ORIGINS` and `ADMIN_FRONTEND_URL`.
- [ ] **LinkedIn app** (`fix/careers-hiring`, only to share jobs on LinkedIn): create an app at
  linkedin.com/developers tied to Kyra's LinkedIn company Page; add the products **Sign In with
  LinkedIn using OpenID Connect** and **Share on LinkedIn**; in **Auth** add the redirect URL
  `https://<backend>/api/public/careers/linkedin/callback` (and `http://localhost:3000/...` for local);
  copy Client ID / Secret into `LINKEDIN_CLIENT_ID` / `LINKEDIN_CLIENT_SECRET`. For posting as a
  company Page, also request **Community Management API** (LinkedIn reviews it), then set
  `LINKEDIN_ORG_POSTING=true`. Real LinkedIn **Jobs** listings need LinkedIn's Talent Solutions partner
  programme; until then jobs are shared as posts linking to the job page.
- [ ] **Meta app: ads permissions** (`fix/meta-ads`, Channels › Facebook › Ads). In the Meta app
  (`META_APP_ID`): 1) App Review › request **Advanced Access** for `ads_management`, `ads_read`,
  `business_management` and `pages_manage_ads` (Marketing API use case; until approved, only people
  with a role on the app can use Ads); 2) add those four to the **Facebook Login for Business
  configuration** used as `META_CONFIG_ID` (permissions only ticked in App Dashboard are not granted).
  Clients connected before this must **reconnect Facebook once** (Page & connection › Reconnect);
  until then the Ads screens show a "Reconnect to allow ads" card. Pages and Lead Ads keep working.
- [ ] **Meta app › Webhooks:** the WhatsApp and Page verify tokens must equal
  `META_WEBHOOK_VERIFY_TOKEN_WA` / `_FB`.

- [ ] **Meta › Facebook Login for Business configuration `3168850996644844`**
  (`fix/facebook-page-review`): add **pages_read_user_content**, **pages_manage_engagement** and
  **read_insights** to the configuration (keep the existing Page and Lead Ads permissions). First add
  each one to the app in App Dashboard › Use cases › Pages › Customize: a permission the app doesn't
  have stops the login dialog for app admins with "Invalid Scopes" (seen 28 Dec for
  pages_manage_engagement, which Kyra now no longer names in the login request). Kyra
  asks for the others on connect; until they are in the configuration, Meta leaves them out silently and
  Settings › Facebook › Page & connection › Permissions shows them as "Not allowed". Each client
  then reconnects Facebook once. Meta only returns Page insights for Pages with 100+ likes: use
  such a Page for the App Review demo.

- [ ] **Google Cloud › OAuth client "Kyra AI CRM"** (`fix/google-integration`): under **Authorised
  redirect URIs** add `https://<backend>/api/public/google/callback` (and
  `http://localhost:3000/api/public/google/callback` for local); under **Authorised JavaScript origins**
  the CRM frontend. While the consent screen is in **Testing**, only the **Audience › Test users** can
  connect; Ads, Analytics, Search Console and Business Profile scopes need Google's app verification
  before going to **In production**. Business Profile APIs also need Google's separate access approval.
- [ ] **Google Ads lead forms** need nothing on Google Cloud: each client copies the webhook URL and key
  from Channels › Google › Lead forms into the lead form asset (Google Ads › Assets › Lead form ›
  Lead delivery options › Webhook integration).

- [x] **Bot blocking** (`fix/bot-protection`): the API refuses AI crawlers itself
  (`middleware/bot-block.middleware.ts`), serves `/robots.txt` as "Disallow: /", and `/api/docs` refuses every
  bot, script and curl. Nothing to change on the server. After deploy check
  `curl -A "GPTBot" -I https://api.v1.kyraitsolutions.com/api/health/check` answers 403 and
  `curl -I https://api.v1.kyraitsolutions.com/api/docs` answers 403.

### 2.4 Notes for this release

- Request / response shapes used by the live frontend are unchanged; the old frontend keeps
  working while the new one rolls out.
- **Lead source tracking** (`fix/lead-source-tracking`): leads from lead forms, the chat widget
  and webhooks now record where they came from: the visitor's place (city, state, country, time
  zone, internet provider) from their IP, their device (phone maker and model, system, browser, the
  app whose browser they used, e.g. Instagram), the page, landing page, referrer, campaign
  (`utm_*`, Google / Meta click ids) and a channel (Google Ads, Meta ads, organic search, social,
  AI assistant, referral, direct…). New optional lead fields under `meta` (`device`, `page`,
  `attribution`, `visitor`, more of `location`) and `source.webhookId`; nothing to migrate, older
  leads just show "not tracked". Lead forms: new `redirectUrl` (thank-you page). Dashboard home
  returns a new `leadOrigins` block (cache key `dashboard:v3`). Webhook 401s now say which mistake
  it is (`WEBHOOK_TOKEN_MISSING` / `_MALFORMED` / `_INVALID` / `_WRONG_WORKSPACE`), the token is
  also read from `X-Api-Key`, and quotes or a doubled "Bearer" are forgiven. Extra fields a
  website sends to the webhook are now kept as custom fields (they were dropped), a missing
  city / country no longer wipes the place, and `source.url` is the page (no more google.com).
  Hand-added leads no longer get the teammate's own IP place. Optional env keys in 2.1
  (`GEOIP_*`). For the most accurate place, check that `TRUST_PROXY_HOPS` matches the proxies in
  front of the API, or behind CloudFront add the `CloudFront-Viewer-*` location headers to the
  origin request policy (free, no outside call). Deploy before the frontend's and the chat
  widget's `fix/lead-source-tracking`. Check: `npm run test:lead-tracking`.
- Facebook Page content (`fix/facebook-page-review`): new routes under
  `/integration/meta/:accountId`: `GET posts/:postId/comments`, `GET comments/:commentId/replies`,
  `GET permissions` (Facebook / Instagram view) and `POST comments/:commentId/reply`,
  `PUT comments/:commentId/hidden`, `DELETE comments/:commentId` (Facebook / Instagram edit).
  `GET insights?days=7|30|90` now uses Meta's current metrics and returns `series` and `range`
  next to the old `metrics` list, so the old frontend keeps working. The connect URL now asks for
  `pages_read_user_content`, `pages_manage_engagement`, `read_insights` (see 2.3). No migration, no
  new env keys. Deploy before the frontend's `fix/facebook-page-review`. Check:
  `npm run test:meta-page-content`.
- AI agent knowledge review (`fix/ai-agent-knowledge`): three new routes under
  `/ai-agent/account/:accountId/knowledge/:id/documents`. No migration and no new env keys: the
  new fields (`excludedPageKeys`, `pageKey`, `included`) default to "in use", and older pages get
  their key the first time they are turned off. Deploy before the frontend's `fix/ai-agent-knowledge`.
- Admin bulk client actions (`fix/admin-dashboard`): no migration (new fields are optional). New
  subscription status **`paused`** (set from the admin dashboard): the CRM refuses a paused client
  with `402 SUBSCRIPTION_PAUSED` ("Your Kyra account is on hold…"), like an expired one. Deleting
  a client in the admin is reversible: `organizations.deletedAt` is set and the subscription is
  paused; nothing is erased. New admin permissions `clients.message` (Super admin, Admin) and
  `clients.delete` (Super admin only). Bulk emails go through SES, so they need the DKIM item in 2.3.
- **Feature catalog and public plan cards** (`fix/admin-dashboard`): no migration. On start the
  server inserts the 7 built-in features into the new `planfeatures` collection (insert only, like
  the permission catalog; labels edited in the admin are kept). New open endpoint
  **`GET /api/public/plans`** (no sign-in, cached ~2 min) lists active, public, non-trial plans in
  the admin's sort order with their features and limits; the website reads it when
  `NEXT_PUBLIC_PRICING_FROM_DASHBOARD=true` (see `product-website`). The CRM pricing page now also
  uses the admin sort order. Plans, add-ons and custom terms only accept feature keys in the catalog.
- **Free plans: test and complimentary accounts** (`fix/admin-dashboard`): no migration
  (`organizationsubscriptions.complimentary` is optional). An admin with `subscriptions.edit` can put
  a client on any full plan for free, with no end date or until a date. Such a client is `active`, is
  never charged (no Razorpay subscription, price 0), and is left out of MRR and the "Active" count
  (its own "Free" count). Setting paid terms later clears the free grant. Remember-me sign-in for
  the admin dashboard: optional `ADMIN_REMEMBER_DAYS` (default 30).
- **Erasing clients** (`fix/admin-dashboard`): a deleted client is erased for good
  `ADMIN_CLIENT_RETENTION_DAYS` (30) days after the delete, by the worker's hourly job, or at once
  with "Delete permanently" (super admin). It removes the company, its workspaces and every record
  pointing at them (any collection with its `organizationId` / `accountId`), their S3 uploads, and
  members' logins when they're in no other company. Invoices, payment records and the admin audit
  log are kept. This can't be undone: take the usual database backup before the first deploy.
- Code emails that SES refuses now fail and retry (5 attempts) instead of silently "completing";
  look in the failed jobs list if a user says a code never arrived.
- WhatsApp campaigns (`fix/whatsapp-campaigns`): no migration (new fields are optional). Behaviour
  changes: "Retry failures" now resends only to failed recipients whose failure can be retried
  (it used to resend to the whole audience), and a send whose template has unfilled slots (header
  photo link, named variables, link endings) is refused with `CAMPAIGN_VARIABLES_MISSING` instead
  of failing at Meta for every recipient. Deploy the frontend soon after: the old campaign screen
  can't fill header photos or link endings. A new index on WhatsApp campaign recipients
  (`accountId` + `createdAt`, for the marketing Overview) builds by itself on first boot; on a
  large recipients collection, start the deploy at a quiet hour. A duplicate
  `providerMessageId` index declaration was removed from the code (the index itself stays).
- Chatbots (`fix/chatbot`): no migration. The old signed-in routes `GET/PUT/DELETE /api/chatbot/:id`
  and `POST /api/chatbot/:accountId` are **removed** (they had no workspace check and could read,
  reset or delete another company's chatbot). The Kyra app never used them; the website widget's
  public `GET /api/chatbot/:accountId/:chatbotId/flow` is unchanged. If any other tool called the
  removed routes, move it to `/api/account/:accountId/chatbot(s)`.
- Chatflows (`fix/chatbot`): no migration. The old `PUT/DELETE /api/chatflow/:chatflowId` now check
  the flow's own workspace (they matched any company's flow) and accept only name, description,
  status, nodes and edges. Deleting a flow now detaches it from chatbots and switches off WhatsApp
  auto-reply that used it. Deploy the frontend soon after: it moves to the
  `/chatflow/:accountId/flow/:chatflowId` addresses (the old ones keep working meanwhile).
- Chatbot tracking (`fix/chatbot-tracking`): no migration. Chatbot `config` gets three optional
  fields (`trackEvents`, `gtmId`, `ga4MeasurementId`; ids must look like `GTM-…` / `G-…`).
  **Deploy this before the frontend's `fix/chatbot-tracking`**: until then the dashboard's
  Tracking settings are dropped on save. The website widget is already live and works without it.
- Admin dashboard (`fix/admin-dashboard`): new `/api/admin/*` API with its own sign-in (no client
  route changes). Client-side changes, all backward compatible: `OrganizationSubscription` gets
  optional `customPrice`, `addonItems`, `limitOverrides`, `featureOverrides`, `managedBy`,
  `adminNote`; limit and feature checks include them only when Kyra sets them for a client.
  `Plan` gets `sortOrder` and `pricesIncludeTax` (default true = what checkout charges today).
  Buying a public plan at checkout clears a client's custom deal. The Razorpay webhook now also
  handles `payment_link.*` events for admin invoices; checkout payments are handled as before.
- **Checkout with GST, offers and invoices** (`fix/plans-checkout`): no migration, no env keys.
  Checkout now charges what the admin calculator says: unchanged for plans saved with "prices
  include GST" (all existing plans, the default); **plus GST** for a plan saved with "prices exclude
  GST". Offer codes from Billing › Offers can be used in the CRM. Every checkout payment now creates
  a **paid invoice** with the next invoice number and emails it, so set `BILLING_GSTIN` /
  `BILLING_PAN` (2.1) before this goes live. Add-ons get an optional `showOnPricing` (default off).
- **Inbox media** (`fix/inbox-media`): no migration. Messages get optional `location`, `contacts`,
  `media.sticker`, `media.video.caption`, `media.document.caption`, `media.audio.voice`; new message
  types `unsupported` (and stickers / contacts now save). Only messages arriving after the deploy
  have them.
- **Free-trial card on the website** (`fix/careers-hiring`): no migration. The trial plan can now be
  made Public in the admin (Billing › Plans › trial › Visibility); `GET /api/public/plans` then
  includes it with `trial: { days }` and the website shows a "Free for N days" card leading to
  sign-up. The CRM's own plan list and checkout still never offer the trial.
- **Careers & hiring** (`fix/careers-hiring`): no migration. New admin API `/api/admin/careers` and
  `/api/admin/clients/:id/careers` (permissions `clients.view` / `clients.edit`). `GET /careers/:id/enabled`
  now also returns `websiteEnabled` and `linkedinAllowed` (old frontend reads only `enabled`). A workspace
  that switches its careers page off gets 404 on its public careers API. New public route
  `GET /api/public/careers/linkedin/callback`. LinkedIn tokens are encrypted with the same key as
  webhook tokens (`WEBHOOK_TOKEN_SECRET`, else `JWT_SECRET`): changing it means clients reconnect LinkedIn.
- Never point a local `npm run dev:worker` / `dev:all` at production Redis: it would pick up live
  campaign and WhatsApp jobs.

---

## 3. Done on production (history)

Move items here with the date and the commit you deployed.

| Date | Item | Commit |
| --- | --- | --- |
| 2026-12-28 | Backend release to EC2 (all `fix/*` up to `fix/facebook-page-review`, merged with `main`'s push notifications): `migrate:lead-form-indexes --apply` (dropped `formName_1`), `migrate:sync-permissions --apply` (Admin +76, Account Manager +57 links), first admin already existed. New env keys in `.env`: `ADMIN_JWT_SECRET`, `ADMIN_FRONTEND_URL`, `FROM_EMAIL`, `META_ADS_BUDGET_CHECK_MINUTES`, `BILLING_*` (GSTIN / PAN still empty). Health 200, MongoDB and Redis up | `a39c584` |
| 2027-01-01 | Backend release to EC2 (`main` = `fix/bot-protection`: Channels › Google, Google Ads lead forms, bot blocking): `migrate:sync-permissions --apply` (google.view / google.edit), `migrate:shorten-visitor-ips --apply`. New env keys in `.env.production`: `GOOGLE_INTEGRATION_CLIENT_ID` / `_SECRET` / `_REDIRECT_URI`, `LINKEDIN_CLIENT_ID` / `_SECRET` / `_REDIRECT_URI` / `_ORG_POSTING`. Health 200, GPTBot 403, `/api/docs` 403 for curl, Google routes answer | `02f31ec` |

---

## For developers: keeping this file current

Whenever a branch adds something the deploy needs — a migration / one-off script, a new env key,
a new permission, a DNS or console change, a required deploy order — add it to **section 2** in
the same commit, with the branch name. If it isn't written here, it won't be done on production.
