# Deploying Kyra CRM (backend)

Read this **before every production deploy**. If you use Claude Code / an AI assistant, ask it
"what do I need to do before deploying?" — it is told (in `CLAUDE.md`) to read this file and
walk you through the open items.

Frontend steps: `crm-frontend/DEPLOY.md`. **Always deploy the backend first**, then the frontend:
the new frontend needs the new API, and the old frontend keeps working against the new API.

---

## 1. Every deploy (routine)

1. **Branch:** deploy the latest `fix/<area>` branch. Branches are stacked (each is cut from the
   previous one), so the newest one contains all earlier work. Never push straight to `main`.
2. **Checks** on the branch you deploy:
   ```bash
   npm ci
   npm run build                 # tsc, must finish with no errors
   npm run test:docs             # API docs are valid
   ```
   Plus the `npm run test:<area>` checks of the areas in this release (listed in `README.md`).
3. **Env:** compare the server's env with `.env.example`. New keys for this release are listed in
   section 2. The full list with where to get each key: `design/KyraCRM-Work-Tracker.xlsx` › "Env keys"
   and `design/KyraCRM-ENV-Setup-Guide.md`.
4. **Migrations:** run the one-off scripts in section 2 **against the production database**
   (with the production `DATABASE_URL` in the env of the shell you run them from). Each one has a
   dry run; read its output before running it with `--apply`.
5. **Deploy the API and the worker together.** The worker (`src/workers/index.ts`: email,
   WhatsApp, follow-up reminders, subscriptions) runs the same code; an old worker with a new API
   (or the reverse) sends emails and campaigns with old logic.
6. **After deploy, check:** `GET /api/health` answers; sign in (email + password, and Google);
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
| `SES_CONFIGURATION_SET`, `EMAIL_TRACKING_BASE_URL`, `EMAIL_TRACKING_SECRET` | Optional | Email open / click tracking | `fix/email` |
| `META_CONFIG_ID`, `META_WEBHOOK_VERIFY_TOKEN_WA`, `META_WEBHOOK_VERIFY_TOKEN_FB` | Required for WhatsApp / Facebook | WhatsApp connect and incoming messages | `fix/whatsapp-settings` |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Required to sell plans | Upgrade / payment screens | earlier |
| `WHATSAPP_MARKETING_RATE`, `WHATSAPP_RATE_CURRENCY` | Optional (default 0.78, INR) | Cost estimate on WhatsApp campaigns (Meta's marketing price per delivered message); update when Meta changes prices | `fix/whatsapp-campaigns` |
| `CAREERS_ACCOUNT_ID` | Required for Careers | The Kyra workspace id. Careers (jobs + applications) is switched on **only** for this workspace; unset = off for everyone | `fix/careers` |
| `CAREERS_HR_EMAIL` | Required for Careers | Where applications and resumes are emailed (comma-separated for several). Resumes are not stored anywhere else; without it the website form says "couldn't send, try again" | `fix/careers` |
| `CAREERS_WEBSITE_REVALIDATE_URL`, `CAREERS_WEBSITE_REVALIDATE_SECRET` | Optional | `https://<website>/api/careers/refresh` and the same secret as the website's `CAREERS_REVALIDATE_SECRET`. Job changes then show on the website at once (otherwise within 5 minutes) | `fix/careers` |

Old keys you can remove: `API_KEY`, `WEBHOOK_VERIFY_TOKEN`, `SMTP_*` (mail goes through SES).
Rename `AWS_SECRET_KEY` → `AWS_SECRET_ACCESS_KEY` (the old name still works).

### 2.2 One-off scripts on the production database

Run from this repo with the **production** `DATABASE_URL` in the env. Dry run first, then `--apply`.

- [ ] **Lead form names per workspace** (`fix/lead-forms`). Drops the old global `formName_1`
  index; until then a second workspace can't reuse a form name like "contact".
  ```bash
  npm run migrate:lead-form-indexes            # dry run: lists duplicate names inside a workspace, if any
  npm run migrate:lead-form-indexes -- --apply
  ```
  If the dry run reports duplicates inside one workspace, rename those forms first, then apply.
- [ ] **Grant new permissions to existing roles** (`fix/settings-data`: `storage.edit` for the
  Media files upload / delete). The server adds new permission keys on boot but does **not**
  give them to existing ADMIN roles; owners are not affected.
  ```bash
  npm run migrate:sync-permissions             # dry run: shows missing links per role
  npm run migrate:sync-permissions -- --apply
  ```
- [ ] **Careers** (`fix/careers`), after `CAREERS_ACCOUNT_ID` is set:
  1. Give Admins the new `careers.view` / `careers.edit` permissions: `npm run migrate:sync-permissions -- --apply`
     (owners already have them; Account Managers don't, on purpose, as applicants' details are personal).
  2. Copy the 20 jobs that were hard-coded on the website into the dashboard, as Open jobs:
     ```bash
     npm run seed:careers-jobs            # dry run: lists the jobs it would add
     npm run seed:careers-jobs -- --apply
     ```
     Safe to run twice (existing job addresses are skipped). Do this **before** the website starts
     reading jobs from the API, or its careers page shows no openings.
  3. SES must be allowed to send from the `AWS_FROM_EMAIL` address to `CAREERS_HR_EMAIL` (any
     address once SES is out of the sandbox).- [ ] **Do not run `npm run seed:plans` on production** unless the trial plan is missing (sign-up
  then fails with "Trial plan is not configured"). It **overwrites** every plan's price and limits
  with the values in `seedPlan.ts`. It is for fresh / dev databases.

### 2.3 Outside the code (DNS, consoles)

- [ ] **Email deliverability:** turn on SES Easy DKIM for `kyraitsolutions.com` and add the SPF
  record `v=spf1 include:_spf.google.com include:amazonses.com ~all`. Without it, sign-in and
  reset codes can land in Spam.
- [ ] **Google Cloud › OAuth client:** the Authorised redirect URIs must include
  `https://<backend>/api/auth/google/callback` (and `http://localhost:3000/api/auth/google/callback`
  for local work).
- [ ] **Meta app › Webhooks:** the WhatsApp and Page verify tokens must equal
  `META_WEBHOOK_VERIFY_TOKEN_WA` / `_FB`.

### 2.4 Notes for this release

- Request / response shapes used by the live frontend are unchanged; the old frontend keeps
  working while the new one rolls out.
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
- Never point a local `npm run dev:worker` / `dev:all` at production Redis: it would pick up live
  campaign and WhatsApp jobs.

---

## 3. Done on production (history)

Move items here with the date and the commit you deployed.

| Date | Item | Commit |
| --- | --- | --- |
| | | |

---

## For developers: keeping this file current

Whenever a branch adds something the deploy needs — a migration / one-off script, a new env key,
a new permission, a DNS or console change, a required deploy order — add it to **section 2** in
the same commit, with the branch name. If it isn't written here, it won't be done on production.
