# KyraCRM Backend — Status & Issues Audit Report

| | |
|---|---|
| **Repository** | `crm-backend` (branch head `d7349d8` — "merge from feat/ai-agent-langchain") |
| **Audit date** | 4 December 2026 |
| **Stack** | Node.js 24 · TypeScript 5.9 · Express 5 · MongoDB/Mongoose 8 · Redis/Bull · `ws` WebSocket · LangChain/LangGraph · AWS S3/SES · Razorpay · Meta Graph API |
| **Size** | ~690 TypeScript source files under `src/` |
| **Companion report** | `crm-frontend/AUDIT_REPORT.md` |

---

## 1. Executive summary

The backend has a lot of working features: multi-tenant workspaces, RBAC, WhatsApp Business, Meta lead ads, email marketing, contact import, an AI agent with a knowledge base, and subscriptions. It **compiles cleanly** (`tsc` reports 0 errors). The contact-import and notification modules are well engineered.

However, **it is not safe to run in production in its current state.** Live testing against a sandbox database confirmed:

1. **Cross-tenant data access.** The Owner of one organization can read and **delete** accounts belonging to a different organization (verified live).
2. **Unauthenticated endpoints** expose conversations and messages, and allow WhatsApp actions, for any account ID (verified live).
3. **The WebSocket has no authentication.** Anyone who knows an `accountId` receives that account's real-time events (verified live).
4. **Webhooks from Meta/WhatsApp are not signature-verified.** Forged events are accepted with `200 OK` (verified live).
5. **Secrets and production data hygiene.** Log files (~16 MB) and a source backup ZIP are committed to git. The local `.env` points at the production database `kyra_prod`.

Other important themes: no rate limiting, CORS open to `*` with credentials, weak password-reset tokens, no automated test runner, a broken lint setup, `npm ci` failing on a clean machine, and a server that crashes on boot when optional third-party keys are missing.

### Scorecard

| Area | Status |
|---|---|
| TypeScript build (`tsc --noEmit`) | ✅ Pass (0 errors) |
| Clean install (`npm ci`) | ❌ Fails (peer-dependency conflict); works only with `--legacy-peer-deps` |
| Lint (`eslint`) | ❌ Cannot run (ESLint and its plugins are not in `package.json`) |
| Automated tests | ⚠️ No test runner. 6 of 7 ad-hoc `*.check.ts` scripts pass; 1 hangs without Redis |
| Server boot | ⚠️ Boots, but only after supplying dummy Razorpay and OpenAI keys |
| Dependency audit (prod deps) | ❌ 34 vulnerabilities: 4 critical, 9 high, 21 moderate |
| Authentication & authorization | ❌ Critical gaps (see §4) |
| Observability | ⚠️ Good health endpoint. Logs are not rotated, ~240 stray `console.*` calls |

### Issue count by severity

| Critical | High | Medium | Low |
|:-:|:-:|:-:|:-:|
| **6** | **11** | **14** | **9** |

---

## 2. What has been built (feature inventory)

### 2.1 Platform & core
| Feature | Where | Notes |
|---|---|---|
| Express app bootstrap, `/api` router, error middleware | `src/app.ts`, `src/routes/index.ts`, `src/middleware/auth.middleware.ts` | Central JSON error format `{success, responseStatusCode, responseMessage, …}` |
| Configuration layer with typed defaults | `src/config/index.ts`, `src/constants/env.constants.ts` | Loads `.env.<NODE_ENV>` |
| Swagger / OpenAPI docs | `src/docs/*` → `/api/docs`, `/api/docs.json` | Covers account and contact-import routes only |
| Health check | `GET /api/health/check` | Reports API, MongoDB and Redis status |
| Winston logging | `src/utils/logger.ts` | Console plus `logs/error.log` and `logs/combined.log` |
| WebSocket server (same port) | `src/config/wsServer/*` | Visitor and agent sockets, presence, account/org broadcast |

### 2.2 Identity, tenancy and access
| Feature | Endpoints / modules |
|---|---|
| Email/password register and login (bcrypt, JWT 7-day) | `/api/auth/register`, `/api/auth/login` |
| Google OAuth (web + mobile via `state`) | `/api/auth/google`, `/api/auth/google/callback` |
| Forgot password via OTP (Redis, SHA-256 hashed, attempt counter) then reset token | `/api/auth/forgot-password`, `/verify-otp`, `/reset-password` |
| User profile and onboarding | `/api/user/profile`, `/api/auth/me`, `/api/auth/profile` |
| Organizations, accounts (workspaces), team members, invitations | `/api/organization`, `/api/account`, `/api/team` |
| RBAC: roles, permission catalog, `requirePermission()` middleware, permission seeding on boot | `/api/roles`, `src/rbac/*`, `src/scripts/seed/seedPermissions.ts` |
| Activity log and recycle bin (soft delete/restore) | `/api/activity-logs`, account recycle-bin routes |

### 2.3 Engagement channels
| Feature | Notes |
|---|---|
| **Website chatbot builder and chat flows** | Chatbots, flow graph, visitors, conversations, messages, live chat over WebSocket |
| **Lead management and lead forms** | Leads, forms, AI lead summary, analytics |
| **Contacts** | CRUD and a full **bulk import pipeline** (`src/modules/contacts/import`): presigned S3/local upload, CSV/XLSX streaming parser with zip-bomb guards, column mapping suggestions, dry run, chunked Bull jobs with leases and heartbeats, a state machine, SSE progress, error-report CSV, sweeper and retention cleanup. *This module is the best-engineered part of the codebase and has architecture and API docs in `docs/`.* |
| **WhatsApp Business** (`src/modules/whatsapp`) | Embedded-signup auth, phone registration, templates (incl. carousel), messages and media, broadcasts, live chat (auto-reply, auto-resolve, working hours), canned messages, chat-flow automation with delay queue, AI agent, contact sync, history queue, rate limiter |
| **Meta / Facebook** (`src/modules/meta`, `src/modules/integrations`) | Page connection, lead-ads ingestion via webhook, insights, posts |
| **Email** | Transactional email (SES/SMTP via Nodemailer + Handlebars templates, Bull queue + worker) |
| **Email marketing** | Campaigns, recipients, open/click/unsubscribe tracking with HMAC-signed tokens, suppression list, events |
| **Developer webhooks** | Per-account token generation and inbound webhook (`/api/webhook`) |
| **Automation engine** | Triggers, condition evaluator, action executor (`/api/automation`) |
| **Notifications** | In-app notifications, catalog, per-user and org preferences, email notifications, legacy toggles |

### 2.4 AI
| Feature | Notes |
|---|---|
| AI agent (`src/modules/ai-agent`) | Versioned agent config (draft/publish/rollback), skills, a LangGraph runtime (intent classifier → safety → knowledge retrieval → tool executor → response → human handoff), modular system prompts, channel-specific prompts (WhatsApp, voice) |
| Knowledge base | URL crawling (cheerio), PDF/DOCX ingestion (`unpdf`, `mammoth`), chunking, Pinecone vector store, retriever, ingestion queue |
| Tools | System tools and custom HTTP API tools, **with an SSRF URL guard** (`tools/utils/url-guard.util.ts`), a tool planner and a test endpoint |
| Legacy AI helpers | `src/ai/*` (OpenAI/Gemini for lead summary and email template generation) |

### 2.5 Billing
| Feature | Notes |
|---|---|
| Plans, subscriptions, usage periods, add-ons | `src/services/subscription.service.ts`, `checkSubscriptionStatus` middleware |
| Razorpay orders, payments, **webhook with HMAC signature verification** | `/api/subscription/razorpay/webhook`, `/api/payment` |

### 2.6 Partially built or disabled
- **Sales agent / Twilio voice** (`src/modules/salesAgent`): router is commented out in `src/routes/index.ts`.
- **Drizzle** scripts in `package.json` (`db:generate`, `db:migrate`, …), but Drizzle is not installed or used.
- `src/playground.ts`, root `index.js` ("Hello Node.js"), and `bk.zip` are leftovers.

---

## 3. How the audit was performed

| Step | Result |
|---|---|
| Static review of routes, middleware, services, config and models | Findings in §4–§6 |
| `npm ci` | **Failed** (ERESOLVE). Retried with `--legacy-peer-deps`: OK (740 packages) |
| `tsc --noEmit -p .` | **0 errors** |
| `eslint src` | **Cannot start**: `Cannot find module '@eslint/eslintrc'` |
| `npm run test:notification-resolver / -source / -legacy`, `test:email-marketing`, `prompt.check.ts`, `interactive-reply.check.ts` | **Pass** |
| `npm run test:notification-email` | **Hangs** (module opens a Redis connection on import; no Redis available) |
| `npm audit --omit=dev` | 4 critical, 9 high, 21 moderate |
| **Live boot** in an isolated sandbox (local MongoDB DB `kyracrm_audit`, dummy keys, port 3999, no Redis), then HTTP and WebSocket probes | Findings marked **[verified live]** |

> The real `.env` was **not** used, because it points at the production database (`…mongodb.net/KyraCRM/kyra_prod`). Booting the app writes to the database (permission seeding, index sync).

---

## 4. Critical & high-severity issues

### C1 — Cross-tenant access: an Owner can read/modify/delete any organization's account **[verified live] — CRITICAL**
- **Where:** `src/middleware/authorization.middleware.ts:222`, where `requirePermission()` returns `next()` for any user whose role is `OWNER` **without checking that the target account belongs to that user's organization**. Services such as `AccountService.getAccountById` (`src/services/account.service.ts:37`) look up by ID only.
- Routes that use `:id` instead of `:accountId` (e.g. `PUT /api/account/:id`, `DELETE /api/account/:id`) also skip the per-account membership check for non-owners, because the middleware only reads `req.params.accountId`.
- **Proof:** two organizations (A and B) were seeded, each with an Owner. Using Owner A's token:
  - `GET /api/account/<B's account>` → `200 Account fetched successfully` (returned Org B's data)
  - `DELETE /api/account/<B's account>` → `200 Account deleted successfully`
- **Impact:** any paying customer can read or destroy any other customer's workspace, given its ObjectId. ObjectIds are partly time-based and often leak (URLs, WebSocket query, widget embeds).
- **Fix:** in `requirePermission`, resolve the account (from `accountId` **or** `id`) and assert `account.organizationId === req.user.organizationId` *before* the Owner bypass. Also scope every repository query by `organizationId`. Add regression tests for cross-tenant access on every account-scoped route.

### C2 — Unauthenticated read/write endpoints **[verified live] — CRITICAL**
| Endpoint | File | What an anonymous caller gets |
|---|---|---|
| `GET /api/conversation/:accountId` | `src/routes/conversations.route.ts:32` | All conversations of the account (`200`) |
| `GET /api/conversation/visitor/:visitorId` | `conversations.route.ts:38` | Visitor conversations (`200`) |
| `GET /api/message/:conversationId` | `src/routes/message.route.ts:16` | All messages of a conversation |
| `POST /api/message/save` | `message.route.ts:22` | Writes arbitrary messages into any conversation (only schema validation stands in the way) |
| `POST /api/whatsapp/account/:accountId/register-phone-number` | `src/modules/whatsapp/routes/whatsapp-account.route.ts:16` | Calls Meta's register API with the tenant's credentials |
| `POST /api/whatsapp/account/:accountId/sync-contacts` | `whatsapp-account.route.ts:23` | Triggers contact sync for any tenant |
| `GET /api/whatsapp/account/:accountId/message/media/:mediaId` | `whatsapp-message.route.ts:28` | Downloads tenant WhatsApp media |

- Some of these are probably meant for the public chat widget. If so, they need a **widget/visitor token** scoped to one visitor/conversation, not open access by ID.
- **Fix:** add `AuthMiddleware.authenticate` + `requirePermission(...)` to the agent-side routes. Issue a signed visitor session token from `/conversation/init` and require it on visitor routes.

### C3 — WebSocket accepts anyone; events routed only by a query-string `accountId` **[verified live] — CRITICAL**
- **Where:** `src/config/wsServer/wsServer.ts:19` reads `accountId` from the URL. `wsEmitter.ts` `emitToAccount` / `emitToOrganization` send to every socket whose `accountId` matches.
- **Proof:** `new WebSocket('ws://host/?accountId=<any id>')` connected and was registered as a **user** socket with no token.
- **Impact:** real-time live-chat messages, lead-created events and organization notifications for any tenant can be received by anyone.
- **Fix:** require a JWT on the upgrade (`?token=` or `Sec-WebSocket-Protocol`), verify it, and check that the user belongs to the account. Visitors should use a separate signed visitor token.

### C4 — Meta / WhatsApp webhooks are not signature-verified **[verified live] — CRITICAL**
- **Where:** `src/modules/whatsapp/webhooks/controller/webhook.controller.ts` and `src/modules/meta/webhooks/controller/webhook.controller.ts`. Neither checks `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with `META_APP_SECRET`). `rawBody` is already captured in `app.ts`, so the fix is cheap.
- **Proof:** `POST /api/whatsapp/webhook` and `POST /api/meta/webhook` with forged JSON → `200 OK`.
- **Impact:** an attacker can inject fake inbound WhatsApp messages, message statuses and Facebook leads into any tenant. That can trigger AI-agent replies (cost), automations and broadcasts.
- **Fix:** verify the signature with `crypto.timingSafeEqual` and return 401 on mismatch. Also respond `200` **immediately** and process asynchronously (the WhatsApp controller awaits processing first, at line 37, and the Meta controller returns 500 on processing errors). Otherwise Meta retries and eventually disables the webhook.

### C5 — Secrets / sensitive data in git and production DB in local config — CRITICAL
- `logs/combined.log` (9.9 MB) and `logs/error.log` (6.0 MB) are **tracked in git**, even though `logs/` is in `.gitignore` (they were added before the ignore rule). They contain 158 lines mentioning token/password/secret/authorization, plus request paths and user data.
- `bk.zip` (397 KB) is a full copy of `src/` committed to the repo.
- The local `.env` has `DATABASE_URL` pointing to the **production** cluster `kyra_prod`. Any developer running scripts with it (`seed:plans`, `migrate:*`, or a boot that runs index sync, see M3) changes production data.
- The **frontend** repo has committed a `.env` containing a MongoDB URI, `META_APP_SECRET` and `JWT_SECRETS` (commented out, but in git history). See the frontend report.
- **Fix:** `git rm --cached logs/* bk.zip`, purge them from history (BFG / `git filter-repo`), **rotate** the MongoDB password, the Meta app secret and the JWT secret, and use a separate dev database.

### C6 — CORS allows every origin with credentials — CRITICAL (combined with C2/C3)
- **Where:** `src/app.ts:35` sets `cors({ origin: "*", credentials: true })`. A preflight from `https://evil.example` returned `Access-Control-Allow-Origin: *` [verified live]. `config.cross_domains.origin` (`CORS_ORIGINS`) is defined but **never used**.
- **Fix:** `origin: config.cross_domains.origin` (allow-list), and keep the widget endpoints separate if they must be public.

### H1 — No rate limiting anywhere — HIGH
No `express-rate-limit` or equivalent. `/auth/login`, `/auth/register`, `/auth/forgot-password` (sends email → mail bombing, SES cost), `/auth/verify-otp`, AI endpoints (LLM cost) and public widget endpoints are all unthrottled. *(Contact import has its own quotas, which is good.)*

### H2 — Password-reset token valid for 7 days and reusable — HIGH
- `JwtUtil.shortLivedToken(payload, ttl)` **ignores `ttl`** and always uses `"7d"` (`src/utils/jwt.util.ts:29`), so the "10m" reset token lives for 7 days.
- The token is not single-use (no `jti`/nonce stored), so it can reset the password repeatedly until it expires.
- The reset does not invalidate existing sessions (no token version / `passwordChangedAt` check in the JWT strategy).

### H3 — Hard-coded JWT secret fallback — HIGH
`src/utils/jwt.util.ts:14` uses `ENV.AUTH.JWT_SECRET || "default-secret"`. If the env var is missing, tokens are signed with a public string. The email-tracking signer falls back to `"kyra-email"` (`src/utils/email-tracking-token.ts`). **Fail fast at startup** instead.

### H4 — No input validation on auth and most endpoints — HIGH
`RegisterDto` only checks presence (`src/dtos/user.dto.ts:117`). There are no email-format checks, password policy or length limits. `zod` is a dependency but used in only a few modules. Mongoose `sanitizeFilter` is not enabled, so object payloads such as `{"email":{"$ne":null}}` reach queries (NoSQL operator injection).

### H5 — User enumeration — HIGH
`/auth/forgot-password` returns `"This email is not registered with us"` (`src/services/user.service.ts:127`). Return a generic message.

### H6 — Errors leak internals and use wrong status codes **[verified live] — HIGH**
- Malformed JSON → **500** with the parser message (should be 400).
- "Not found" business errors (e.g. `WhatsApp integration not found.`, `Pin is required`) → **500**.
- `GET /api/chatbot/:a/:b/flow` with unknown IDs → **500 "Cannot read properties of undefined (reading 'name')"** (null dereference).
- In production, 5xx responses should return a generic message and a request ID; log the detail server-side.

### H7 — Server crashes on boot when optional integrations are not configured **[verified live] — HIGH**
- `src/config/razorpay.ts:6` constructs `new Razorpay(...)` at import, so startup throws "`key_id` or `oauthToken` is mandatory" without Razorpay keys.
- `src/ai/ai.service.ts:17` constructs the OpenAI client at import, so startup fails with "Missing credentials" without `OPENAI_API_KEY`.
- `RAZORPAY_*` are not listed in `.env.example`.
- **Fix:** create clients lazily, and validate all required env vars once at startup with a clear message (zod schema).

### H8 — Clean install fails — HIGH
`npm ci` fails with ERESOLVE: `@langchain/community@1.1.29` has a peer dependency on `@browserbasehq/stagehand@^1` → `zod@^3`, while the project uses `zod@4`. CI/CD and new developers will fail unless they know to use `--legacy-peer-deps`. Add an `.npmrc` with `legacy-peer-deps=true` as a stop-gap, or pin compatible versions / use `overrides`.

### H9 — Vulnerable dependencies — HIGH
`npm audit --omit=dev`: **4 critical** (`handlebars` JS injection, `shell-quote`, `cross-spawn`, `concurrently`), **9 high** (`nodemailer` SMTP command injection, `mongoose` sanitizeFilter/discriminator issues, `multer` DoS, `ws` memory DoS, `body-parser` DoS, `follow-redirects` credential leak, `undici`, `zod`, `source-map-js`). Most are fixed by `npm audit fix` / minor upgrades.

### H10 — Google OAuth failure redirect points to a non-existent route — HIGH (functional)
`failureRedirect: "/auth/google/failure"` (`src/middleware/auth.middleware.ts:105`) is a relative path on the **API** host with no matching route. Failed Google logins land on a JSON 404 instead of the frontend login page.

### H11 — Registration and other flows require a MongoDB replica set (undocumented) **[verified live] — HIGH (dev experience)**
`register`, `GET /message/:id` and others use transactions. On a standalone MongoDB they fail with *"Transaction numbers are only allowed on a replica set member or mongos"*. Atlas is fine, but local development needs a single-node replica set. This is undocumented.

---

## 5. Medium-severity issues

| # | Issue | Location | Recommendation |
|---|---|---|---|
| M1 | **No automated test suite.** `jest` is installed but not configured and there is no `test` script. Only ad-hoc `*.check.ts` scripts exist, and none cover auth, RBAC or tenancy. | `package.json` | Add Vitest/Jest + supertest with an in-memory Mongo replica set. Start with auth and cross-tenant tests. |
| M2 | **Lint is broken.** `eslint.config.cjs` requires `@eslint/eslintrc`, `eslint-plugin-import` and the TS plugins, none of which are in `package.json`. | `eslint.config.cjs` | Add ESLint devDependencies and a `lint` script; run in CI. |
| M3 | **Index manipulation on every boot.** `initDB()` drops legacy contact indexes and runs `ContactModel.syncIndexes()` at startup. `syncIndexes` **drops any index not declared in the schema** in production. | `src/db/index.ts:28-34` | Move to an explicit migration script (one exists: `migrate:contact-import-indexes`). |
| M4 | **Startup race.** `initializeDB()` is called in the constructor without `await`, and the server starts listening independently. Requests can arrive before Mongo connects (Mongoose buffers, then times out). | `src/app.ts:25` | `await initDB()` in `listen()` before `server.listen`. |
| M5 | **`unhandledRejection` → `process.exit(1)`** for any non-Redis promise rejection. One unawaited failure takes the whole API (and all WebSockets) down. | `src/config/redis.config.ts:85-103` | Log and alert. Exit only on truly fatal errors, under a process manager. |
| M6 | **Unique index on optional `organizations.email`.** The field is not required but is `unique` without `sparse`, so a second organization without an email fails with E11000 (hit during testing). | `src/models/organization.model.ts:11-17` | `sparse: true` (or a partial index), or make it required. |
| M7 | **Webhook handlers do synchronous work before ACK** (see C4). | webhook controllers | Enqueue, then respond 200. |
| M8 | **Health endpoint is public and discloses** hostname, OS, Node version, CPU and memory. | `src/controllers/health.controller.ts:47` | Return only `status` publicly; put details behind auth. |
| M9 | **Swagger UI public in production**, and it only documents 2 of ~25 route groups. | `src/docs/swagger.ts` | Disable or protect in prod; extend coverage. |
| M10 | **No security headers** (`helmet`), and `x-powered-by` is exposed. | `src/app.ts` | `app.use(helmet())`, `app.disable('x-powered-by')`. |
| M11 | **No log rotation.** `combined.log` reached ~10 MB, and logs go to the CWD. | `src/utils/logger.ts` | `winston-daily-rotate-file`, or log to stdout only in containers. |
| M12 | **Imports with side effects.** Importing services opens Redis/Bull connections, which is why `test:notification-email` hangs and scripts never exit. | `src/config/redis*.ts`, queues | Lazy connection factories; close connections in scripts. |
| M13 | **Two auth middlewares with different behaviour.** `AuthMiddleware.authenticate` (loads org/role) and `requireAuth` in `authorization.middleware.ts` (does not), plus an `accountAccess` that relies on the legacy `TeamMember` model. This creates confusion and risks guarding a route with the wrong one. | `src/middleware/*` | Consolidate into one pipeline: `authenticate → resolveTenant → requirePermission`. |
| M14 | **`ioredis` used directly but not declared** (only `@types/ioredis` in devDeps; it arrives transitively via `bull`). | `src/config/redis*.ts` | Add `ioredis` to dependencies. |

## 6. Low-severity / housekeeping

| # | Issue |
|---|---|
| L1 | ~239 `console.log/error` calls bypass Winston, including debug strings such as `console.log("env kya hai", env)` (`src/constants/env.constants.ts:5`) and `console.log("redis key", …)` in OTP issuance. |
| L2 | `development.md` is outdated: it says CommonJS (the project is ESM/NodeNext), lists old routes, and mentions a `leadFieldMapper` include that no longer exists. There is no `README.md`. |
| L3 | `package.json` name is `node-starter`. Type packages (`@types/*`) and `jest`, `ts-node`, `concurrently`, `cross-env` are in `dependencies` instead of `devDependencies`. **Frontend-only packages** (`@dnd-kit/*`) are in backend dependencies. |
| L4 | Drizzle scripts (`db:generate`, `db:migrate`, `db:push`, `db:studio`) reference a tool that isn't installed. |
| L5 | Dead files: `index.js`, `src/playground.ts`, `bk.zip`, the commented-out Twilio router, and the commented-out knowledge worker import in `app.ts`. |
| L6 | The `dev` script runs only the API (`concurrently "npm:dev:server"`), even though docs say it also runs the email worker. Workers (`worker`, `worker:import`, `dev:worker`) must be started separately. This is undocumented. |
| L7 | Typos in file and identifier names: `notifcation.service.ts`, `lead.respository.ts`, `whatsapp.respository.ts`, `conversation.dot.ts`, `EMAIl_AWS_ACCESS_KEY_ID`, `systemPropmt`. |
| L8 | Routers mounted twice under singular and plural names (`/notification` + `/notifications`, `/contact` + `/contacts`). |
| L9 | JWT has no refresh-token flow or revocation. The 7-day bearer token is also stored client-side in a JS-readable cookie (see frontend report). |

---

## 7. Fallbacks & resilience review

| Dependency | Current behaviour when unavailable | Assessment |
|---|---|---|
| **MongoDB** | `initDB` logs and `process.exit(1)` | ✅ Acceptable with a process manager, but see M4 (race) |
| **Redis** | API still boots; health shows `redis: down`; Bull queues log connection errors in a loop; OTP / forgot-password fail; email, import and AI-ingestion jobs cannot be queued | ⚠️ Partial. User-facing endpoints should return a clear 503, not hang (`PUT /api/account/:id` hung >20 s in the Redis-less sandbox) |
| **Razorpay keys missing** | **Process crashes at import** | ❌ Should degrade: billing endpoints return 503 (an `assertRazorpayConfigured()` helper already exists but is bypassed by eager construction) |
| **OpenAI key missing** | **Process crashes at import** | ❌ Should degrade: AI endpoints return 503 |
| **Contact import** | Memory queue fallback, local file store fallback, retries with exponential backoff, lease and heartbeat, stall sweeper, SSE → polling fallback, graceful SIGTERM drain | ✅ Excellent |
| **Meta / WhatsApp API** | Errors mapped in `ErrorMiddleware` from `err.response.data.error` | ⚠️ OK, but the status code is passed through from Meta (can surface 190/OAuth as 400) and there is no retry/backoff for 429s outside the WhatsApp rate limiter |
| **Webhook processing failure** | WhatsApp: swallowed and logged (good ACK, but lost event). Meta: returns 500 (Meta retries, then disables) | ⚠️ Use a durable queue + dead-letter |
| **Process-level** | Unhandled rejection → exit (M5); SIGTERM drains Bull queues | ⚠️ |

---

## 8. Recommended action plan

### Immediately (before next production deploy)
1. Fix **C1** (tenant check in `requirePermission` + org-scoped queries) and add tests.
2. Add authentication to the **C2** endpoints, and design a visitor token for widget routes.
3. Authenticate WebSocket connections (**C3**).
4. Verify `X-Hub-Signature-256` on Meta/WhatsApp webhooks and ACK fast (**C4**).
5. Remove `logs/` and `bk.zip` from git and purge history; **rotate** the MongoDB, Meta and JWT secrets; point local `.env` at a dev database (**C5**).
6. Restrict CORS to `CORS_ORIGINS` (**C6**).

### Next 2 weeks
7. Rate limiting (H1), reset-token fixes (H2), remove secret fallbacks (H3), zod validation + `sanitizeFilter` (H4), generic forgot-password response (H5), error mapping (H6).
8. Lazy third-party clients + startup env validation (H7). Make `npm ci` work (H8). `npm audit fix` (H9). Fix the OAuth failure redirect (H10).
9. Set up a test runner, ESLint and a CI pipeline (`npm ci → tsc → lint → test`).

### Backlog
10. Medium and low items: index migrations, log rotation, helmet, consolidate auth middleware, docs/README, dependency clean-up.

---

## Appendix A — Commands to reproduce

```bash
npm ci                          # fails (ERESOLVE)
npm ci --legacy-peer-deps       # OK
npx tsc --noEmit -p .           # 0 errors
npx eslint src                  # Cannot find module '@eslint/eslintrc'
npm run test:notification-resolver && npm run test:notification-source \
  && npm run test:notification-legacy && npm run test:email-marketing   # pass
npm run test:notification-email # hangs without Redis
npm audit --omit=dev            # 4 critical / 9 high / 21 moderate
```

Live tests used `NODE_ENV=audit` with a throwaway `.env.audit` (local MongoDB `kyracrm_audit`, dummy keys) kept **outside** the repository.

## Appendix B — Test artefacts left behind
- Local MongoDB database **`kyracrm_audit`** (sandbox test data only). Safe to drop: `mongosh --eval 'db.getSiblingDB("kyracrm_audit").dropDatabase()'`.
- `node_modules/` was installed (git-ignored). No source files were modified.
