# Kyra AI CRM — Backend API

Node.js + TypeScript, Express 5, MongoDB (Mongoose), Passport (local, Google, JWT), Bull/Redis queues and workers, WebSocket (`ws`), Zod, Winston, LangChain + Pinecone (AI agent).

- Detailed developer notes: [development.md](development.md) · API and architecture docs: [`docs/`](docs/)
- Frontend: `crm-frontend` · Designs: [Figma — Kyra AI CRM](https://www.figma.com/design/vD3WNMYeUAhM6aSMMz7Qxm/Untitled?node-id=0-1)
- **Deploying?** Read [DEPLOY.md](DEPLOY.md) first: env keys, one-off migrations (dry run, then `--apply`), DNS / console steps still open for production. Backend deploys before the frontend.

## Getting started

```bash
npm install
cp .env.example .env   # every variable is listed and grouped there
npm run dev            # API; restarts when src/ or .env changes
npm run dev:all        # API + background workers, both restarting on src/ or .env changes
npm run worker         # background workers only (no watch)
npm run build && npm start   # production
```

**Restart on env changes (local only).** `dev:server` / `dev:worker` run
`node --watch-path=src --watch-path=.env --watch-preserve-output --import tsx <entry>`, so saving `.env`
restarts the process. Only list env files that exist: Node stops at start-up when a `--watch-path` is missing
(add `--watch-path=.env.development` if you use one). The old `tsx watch --include .env` never fired: tsx skips
dot-files in `--include`. In production nothing watches: `npm start` reads env once at boot, so after changing
env on the server, restart the process (no rebuild needed for the API).

### Environment ("env washer")

- Loading: `.env.<NODE_ENV>` first, then `.env` as a fallback (`src/constants/env.constants.ts`). Before, only `.env.development` was read, so a checkout with just `.env` booted with **zero** variables and crashed in the Razorpay client.
- `src/config/env.washer.ts` runs once at boot:
  - trims stray spaces/quotes from keys and values;
  - **stops** with one readable list if `DATABASE_URL` or `JWT_SECRET` is missing, or if the database name in `DATABASE_URL` contains `/` (e.g. `/KyraCRM/kyra_prod`: Mongo rejects every query with "Invalid namespace");
  - warns when `DATABASE_URL` looks like production while `NODE_ENV` isn't `production`;
  - warns (never crashes) when an optional feature is off: Razorpay, Twilio, Meta, S3, Google sign-in.
- Optional providers are created lazily: Razorpay on the first payment call, Google only when its keys exist. A missing key disables that feature, not the server.

## Project conventions

- Layers: `routes/` → `controllers/` → `services/` → `repositories/` → `models/` (Mongoose). Larger features live in `src/modules/<feature>/` with the same layers.
- Routers are classes (`UserRouter`) that bind controller methods; controllers are thin, call a service, and reply with `httpResponse(req, res, status, message, { doc })`.
- Errors: throw `HttpError.*` in services; controllers pass them to `handleRouteError(...)`.
- Request input goes through DTOs in `src/dtos/`.
- Response envelope (the frontend depends on it): `{ success, responseStatusCode, responseMessage, result: { doc | docs } }`.
- Branches: `Feat/…` / `feat/…`, `fix/<name>`. Never commit directly to `main`.

## Auth contract (used by every live user; do not break)

| Endpoint | Body | Success |
| --- | --- | --- |
| `POST /api/auth/register` | `{ firstName, lastName?, email, phone?, password }` | `201`, `result.doc = { ...user, token }` (never includes the password hash) |
| `POST /api/auth/login` | `{ email, password }` | `200`, `result.doc = { ...user, token }` |
| `GET /api/auth/google` → `/api/auth/google/callback` | – | redirects to `FRONT_END_CALLBACK_URL?token=…`; on failure `?error=google_failed` (or `google_not_configured`) |
| `GET /api/auth/me?includes=organization,permissions` | Bearer token | `result.doc = user` |
| `POST /api/auth/forgot-password` | `{ email }` | `201`, `result.doc = {}` (same reply whether or not the email exists). Emails a one-time link **and** a 6-digit code |
| `POST /api/auth/verify-otp` | `{ email, otp }` | `201`, `result.doc = resetToken` (string, 15 min) |
| `POST /api/auth/reset-password/check` | `{ resetToken }` | `200`, `result.doc = { email }` (used by the link page before showing the form) |
| `POST /api/auth/reset-password` | `{ resetToken, newPassword }` | `201`, `result.doc = { email }` |
| `POST /api/auth/login-otp/request` | `{ email }` | `200`, `result.doc = {}` (same reply whether or not the email exists) |
| `POST /api/auth/login-otp/verify` | `{ email, otp }` | `200`, `result.doc = { ...user, token }` (same as login) |

Wrong email or password returns `401 "Invalid credentials"`. The frontend reads `result.doc.token` and stores it as the auth cookie.

Error codes: register `400 INVALID_EMAIL | FIRST_NAME_REQUIRED | WEAK_PASSWORD | INVALID_PHONE`, `409 EMAIL_ALREADY_REGISTERED`, `429 REGISTER_RATE_LIMITED`; login `429 LOGIN_RATE_LIMITED`; OTP `401 OTP_INVALID`, `400 OTP_EXPIRED | OTP_TOO_MANY_ATTEMPTS`, `429 OTP_RATE_LIMITED`; reset `400 INVALID_EMAIL | WEAK_PASSWORD`, `401 RESET_LINK_INVALID | RESET_LINK_EXPIRED | RESET_LINK_USED`, `429 OTP_RATE_LIMITED`.

### Password recovery

- Email link: `FRONTEND_URL/reset-password#token=…`. The token is in the `#fragment`, so it never reaches a server log or a `Referer` header. If `FRONTEND_URL` is unset the email carries the code only.
- Reset tokens are **one-time**: they carry a fingerprint of the current password hash (`pwv`), so a token dies the moment the password changes, whichever way it was changed.
- Reset tokens can't be used as session tokens (the JWT strategy rejects any token with `purpose`), and session tokens can't reset a password.
- New passwords follow the sign-up rules (`WEAK_PASSWORD`). A reset clears the sign-in lockout for that email.
- Release compatibility: reset tokens issued before this release (no `pwv`) are honoured for 15 min after issue, then rejected. Codes already sent keep working (same Redis key).
- Check: `npm run test:password-reset` (in-memory Redis and a fake repository; no DB, no email sent).

Emails: new accounts are stored lowercase. Lookup tries the exact email first, then lowercase, so existing mixed-case accounts keep working and nobody is locked out.

### Limits (all env-configurable, see `.env.example`)

| What | Default | Env |
| --- | --- | --- |
| Wrong guesses per sign-in/reset code | 5 (then the code is burned) | `MAX_ATTEMPTS` |
| Code lifetime | 600 s | `OTP_TTL_SECONDS` |
| Code sends per email | 5 per 15 min | `OTP_MAX_SENDS`, `OTP_SEND_WINDOW_SECONDS` |
| Failed password sign-ins per email | 10 per 15 min, then `429` | `LOGIN_MAX_FAILURES`, `LOGIN_FAILURE_WINDOW_SECONDS` |
| Sign-ups per IP | 10 per hour | `REGISTER_MAX_PER_HOUR` |
| Reset emails per email | 5 per 15 min (shares the code-send window) | `OTP_MAX_SENDS`, `OTP_SEND_WINDOW_SECONDS` |
| Reset link lifetime | 30 min | `RESET_LINK_TTL_MINUTES` |
| Proxy hops for real client IP | 1 (Render) | `TRUST_PROXY_HOPS` |

Rate limits live in Redis and **fail open**: if Redis is down, sign-in and sign-up still work (only the limit is skipped).

### Phone numbers (for SMS OTP later)

- Email sign-up collects phone (optional) → `userprofiles.phone`, normalised to `+` and digits.
- Google sign-up has no phone. Users add it in Profile (`POST /api/auth/profile/update` → same `userprofiles.phone`), so there is one source of truth.
- When SMS OTP ships: look up by `userprofiles.phone`, verify ownership once with a code before allowing phone sign-in, add a unique sparse index on phone, and use `MAX_ATTEMPTS=3` for SMS (codes cost money and are easier to intercept).

## Status tracker

### Done

- Auth (local, Google, JWT), RBAC, organizations and accounts, teams, leads, contacts and import, live chat and WhatsApp, email marketing, chatbots and chatflows, AI agent, notifications, subscriptions and payments (see git history and `docs/`)

### In progress (branch `fix/login`): login + registration

- [x] Login contract documented and covered by frontend tests (`crm-frontend/src/pages/Auth/**/__tests__`)
- [x] Sign in with OTP (email): `login-otp/request` + `login-otp/verify`, separate Redis namespace (`login:<email>`) so a reset code can't sign anyone in
- [x] Server boots with only `.env`; env washer; Razorpay + Google created only when configured
- [x] **Security:** removed `console.log` of the full user (password hash) in `findByEmail` / `findByGoogleId`, and of OTP Redis keys
- [x] **Security:** `register` returned the raw user document including the password hash. Now returns `UserDto` + token
- [x] **Security:** unset `MAX_ATTEMPTS` became `NaN` → unlimited OTP guesses. Safe defaults now (5 attempts, 600 s, 6 digits); OTP compared in constant time
- [x] Brute-force limit on `POST /auth/login` (per email, fails open)
- [x] Registration: server-side validation (email, first name, password rules = the form's rules, phone), saves phone, duplicate-email race mapped to `409`, per-IP limit, welcome email queued without blocking. `RegisterDto` no longer throws plain `Error` (was a `500`)
- [x] Email lookup tolerant of case without locking anyone out (see above)
- [x] Google: failure redirects to the frontend "Google sign-in failed" screen (was a 404 backend path)
- [x] Speed: `authenticate` (runs on **every** API call) went from ~5 DB round trips to 2. It reuses the profile from the JWT lookup and drops a `lastUsedAt` write that Mongoose strict mode was discarding anyway. Sign-up runs hash/role/plan lookups in parallel and caches the default plan for 5 min
- [x] `app.set("trust proxy", 1)` so per-IP limits see the real client behind Render

### Done on `fix/login`: password recovery

- [x] **Security:** reset tokens said "10m" but lived **7 days** (`JwtUtil.shortLivedToken` ignored its TTL). Now 15 min (code path) / 30 min (link)
- [x] **Security:** a reset token could be reused any number of times. Now one-time (password-hash fingerprint)
- [x] **Security:** `reset-password` accepted any password (even 1 character). Now the sign-up rules
- [x] **Security:** `forgot-password` said "This email is not registered", letting anyone check whether an email has an account. Same reply either way now
- [x] **Security:** no limit on reset emails (mail bombing / SES cost). 5 per email per 15 min
- [x] **Security:** the email worker and `sendOTPEmail` logged every code in plain text. Removed
- [x] Reset email: one-click link + the same code; copy said "expires in 5 minutes" while codes lived 10; now reads the real value
- [x] `reset-password/check` endpoint; codes mapped to `OTP_EXPIRED` / `OTP_TOO_MANY_ATTEMPTS` (was a generic 400); dropped a needless Mongo transaction around one update
- [x] Existing request/response shapes unchanged, so the production frontend keeps working during the deploy

### Done on `fix/onboarding`: workspace setup + uploads + team invites

- [x] `POST /organization/onboarding` validated with Zod (`dtos/onboarding.dto.ts`, code `ONBOARDING_INVALID`). It accepts the old flat payload **and** the new one (profile: first/last name, job title, photo, phone; goals → `organization.useCases`; currency; GSTIN). Unknown fields are dropped (no mass assignment, no 500)
- [x] Onboarding runs in one transaction: organization, trial, roles, owner membership, account, profile and the `onboarding` flag. The welcome email goes **after** the commit, with the real name. A second onboarding gets `409 ORGANIZATION_EXISTS`; duplicate email/slug races get `409` (were 500). Unique slug (`-xxxx` suffix when taken). An empty company email falls back to the owner's (was `""`)
- [x] **Security (uploads):** the presigned PUT is now signed for the exact `Content-Type` and `Content-Length`, so a URL for a 1 KB PNG can't upload a 5 GB HTML file. File names are sanitised (no `../`); `userId` can no longer be overridden from the body; extension-only types (`"png"`) still work. Bad input → `400` (was 500)
- [x] **Team invites:** validation errors are `400 TEAM_INVALID` (were plain `Error` → 500); email normalised; "already has an account" → `409 TEAM_MEMBER_EXISTS`. The transaction session is now always closed (it leaked). `abortTransaction` was un-awaited and ran even with no transaction (unhandled rejection when the seat limit failed). The invite email goes after the commit; the response shows the role actually given
- [x] **Onboarding draft:** `GET` / `PUT /organization/onboarding/draft` (signed in). One row per user in the new `onboardingdrafts` collection (unique `userId`): step, personal, company, goals. Zod-cleaned (unknown fields dropped, bad values ignored, goals limited to the known list); an unreadable body → `400 ONBOARDING_DRAFT_INVALID`; saving after the workspace exists → `409 ORGANIZATION_EXISTS`. Deleted inside the onboarding transaction
- [x] **Phone numbers:** `toContactPhone` keeps the country of a number sent with "+" (the app now sends E.164 from a country picker). Before, any 10-digit number became Indian, so Iceland `+3541234567` was stored as `+913541234567`. Numbers without "+" behave as before. `npm run test:phone`
- [x] **Phone validation, one place** (`utils/phone.util.ts`): `parsePhoneInput()` for controllers/DTOs, `phoneSchema()` for zod, `checkPhone()`. Refuses wrong lengths and country codes with `400 INVALID_PHONE` and `details { field, reason }` (`TOO_SHORT`, `TOO_LONG`, `INVALID_COUNTRY`, `NOT_A_NUMBER`, `REQUIRED`, `INVALID`), with a message naming the country. Stores E.164. Older shapes still accepted ("9876543210" → India, "919876543210", "0044…"), so the current production frontend keeps working
- [x] Applied to: register, onboarding (company + profile phone), profile update, team member update, organization details, contact create/update, `makeCall` (number to call, required), WhatsApp broadcast test (required). Non-string input (e.g. `{ "$gt": "" }`) is refused
- [x] **Leads are not validated server-side on purpose:** they also arrive from Facebook, webhooks and website forms, which must not be rejected. The app's Add lead form validates before sending
- [x] libphonenumber loader moved to `utils/libphonenumber-cjs.ts` (the import pipeline path re-exports it). `npm run test:phone` covers the rules
- [x] **Address helpers** (`routes/geo.routes.ts`): `GET /api/geo/cities?country=IN&state=WB` (public, cached a week; city index built on first call, ~10 MB) and `GET /api/geo/postal-code?country=IN&code=700001&state=WB` (signed in, 60/min per user, cached a day): `{ status, valid, places, stateMatches }`. India via India Post (free, no key); other countries via Google Geocoding when `GOOGLE_MAPS_API_KEY` is set, else `unavailable` (format check only). Never throws on a provider failure
- [x] PIN / ZIP format checked for the country (`utils/address.util.ts`, `postcode-validator`) on onboarding (`ONBOARDING_INVALID`) and company details (`400 INVALID_POSTAL_CODE`). Countries without postal codes and unknown countries aren't checked. `npm run test:geo`
- [x] Added `country-state-city` + `postcode-validator`. Installed with `--legacy-peer-deps`: `@langchain/community` already has a zod peer conflict (unrelated, pre-existing)
- [x] **`npm run seed:plans` did nothing**: the script only defined `seedPlans()` and never called it, so a fresh database had no trial plan and every onboarding failed with a 500 ("Trial plan is not configured"). It runs now when started directly (`app.ts` can still import it without seeding). A missing trial plan is now `503 TRIAL_PLAN_MISSING`. **Run it once per new database** (seeded `kyra_dev` on 2026-12-06)
- [x] Speed: indexes on `organizations.createdBy` and `userprofiles.userId` (looked up on every request)
- [x] Google sign-up welcome email links to `FRONTEND_URL` (was hard-coded production)
- [x] `npm run test:onboarding`: payloads, transaction order, errors, uploads, team DTO, draft DTO + cleanup (no DB, S3 or email needed)
- [x] **Deploy:** backend first. The old frontend's payload still works; the new frontend needs the new backend. The new indexes (two lookups + the `onboardingdrafts.userId` unique index) build on boot (`autoIndex`)


- [ ] **Your `.env`:** `DATABASE_URL` ends in `/KyraCRM/kyra_prod`. Mongo names can't contain `/`, so every query fails. It also looks like **production** data. Point local dev at a dev database, e.g. `/kyra_dev`
- [ ] `CreateUserDto` ignores the `role` the service passes (it only copies `roleId`), so new users never get the ADMIN role id on the user doc. Behaviour is unchanged by this branch; decide whether anything reads it before fixing
- [ ] Phone/SMS OTP: needs Twilio keys + the plan above
- [ ] Backend doesn't send `ACCOUNT_LOCKED` / `EMAIL_NOT_VERIFIED` yet (frontend is ready)
- [ ] Mongoose warns about duplicate schema indexes on boot (several models); harmless, clean up per module
- [ ] Inputs still validated by hand in DTOs; move auth DTOs to Zod like other modules
- [ ] Local dev: onboarding needs the trial plan. Run `npm run seed:plans` once on a fresh database (`kyra_dev`)
- [ ] `drizzle-kit` scripts in `package.json` have no config (the app is Mongo-only through `repositories/`); remove or wire up
- [ ] `development.md` says Jest is present but `npm test` is not wired

### Done on `fix/sidebar-settings`: settings + speed

- [x] **Speed:** `GET /subscription` ran **61 queries** (~2.6 s): every feature flag and usage figure re-loaded the subscription, plan and add-on. Now resolved once, seat counts in parallel, one usage-period read: 16 queries, ~0.3 s. Output checked identical against the old code for every organization in `kyra_dev`
- [x] **Speed:** `GET /auth/me` (~2.85 s → ~0.4 s): embeds the same snapshot, so it got the fix above; user, organization and permissions now load in parallel, and the legacy per-user subscription is only read when it is the fallback. Response shape unchanged (mobile clients may read `subscription`)
- [x] `POST /user/profile/update` is now a partial update: only the fields sent change (address as `address.city` …). Before, a form that didn't send the address blanked it. Inputs validated with Zod (`dtos/profile-update.dto.ts`): name lengths, photo must be an http(s) URL (`javascript:` refused), phone → E.164 (`INVALID_PHONE`), unknown fields ignored. 400 `INVALID_PROFILE` with a readable message
- [x] Profile `timeZone` (IANA name, validated) and `jobTitle` returned by `/auth/me`
- [x] `npm run test:profile`

### Done on `fix/leads`: Leads Centre list API

- [x] `POST /account/:id/leads` rebuilt on a validated query (`dtos/lead-list.dto.ts`, `services/lead-list.service.ts`). Fixes:
  - leads in the recycle bin (`isDeleted`) were listed
  - search text went into a regex as-is (`a.*(` broke the query, a long pattern could stall it): now literal text, max 100 characters; "98765 43210" finds "+919876543210"
  - any page size was accepted (`limit: 1000000`): now 1–100
  - any field could be sorted on: now name, email, phone, score, stage, status, source, created, updated (others fall back to newest), with `_id` as tie-breaker so pages never repeat a lead
  - a filter value could be an object (`{ "$ne": null }`): now plain text only, 400 `INVALID_LEAD_QUERY`
- [x] Same endpoint, same response, and the old payload still works. New: lists in `filters.status/stage/source` and `assignedTo` (`"unassigned"` too), open-ended date ranges, `withCounts: true` → `counts.status` for the filter panel, and each row carries `owner { id, name, avatar }` (one profile query per page). Notes/emails no longer sent with list rows
- [x] `POST /account/:id/leads/export` (`leads.export`): CSV of the filtered or selected leads, up to 10,000 rows (`EXPORT_TOO_LARGE` above), formula cells neutralised (`=`, `+`, `-`, `@`), UTF-8 BOM for Excel
- [x] `POST /account/:id/leads/bulk-update` (`leads.edit`): stage / status / owner for up to 100 selected leads. Each lead goes through the normal update, so the activity log, contact sync and automations (stage changed, lead assigned) still run, 5 at a time
- [x] Owner must be on the workspace's team (organization member or workspace creator), in bulk and in `PUT /lead/:id/update` (`INVALID_ASSIGNEE`). The single update also refuses `isDeleted`, `deletedAt`, `deletedBy`, `userId`
- [x] Indexes for the list: `{accountId, createdAt, _id}`, `{accountId, updatedAt}`, `{accountId, score}`, `{accountId, assignedTo, createdAt}`. Mongoose builds them when the server starts (in the background on MongoDB 4.2+); on a large `leads` collection the first start after deploy may take a little longer
- [x] With `withCounts: true` the list also returns `summary { total, byStatus, byStage }` for the cards (same filters, without status/stage, one `$facet`)
- [x] `POST /account/:id/leads/report` (`leads.view`): totals, average score, converted, and counts by status, stage, source, owner (top 25) and day, for the same filters. Days follow `timeZone` from the request; the range is the chosen one or the last 30 days, at most 92 days
- [x] `npm run test:lead-list`

### Done on `fix/notifications`: bell panel API

- [x] Reviewed `GET /notifications`, `PATCH /notifications/:id/read`, `POST /notifications/read-all`: scoped to the signed-in user's organization (the `:organizationId` in the URL is ignored when the token has one), list capped at 100, no change needed
- [x] Indexes `{ organizationId, createdAt: -1 }` and `{ organizationId, isRead }`: the panel's list and unread count filter by organization only, so the existing `organizationId + accountId + …` indexes could not serve the sort (in-memory sort of every notification in the organization). Mongoose builds them on start-up (`autoIndex` is not turned off anywhere)

### Done on `fix/notification-settings`: notification preferences, Notifications page API, lead form fixes

- [x] **Personal notifications no longer go to everyone:** `GET /notification`, unread count, `PATCH /:id/read` and `POST /read-all` cover the organization's shared notifications plus the signed-in user's own (`recipientId`). Before, "Lead assigned to you" showed in every teammate's bell and "Mark all read" marked it for them
- [x] `GET /notification/:orgId?page=&limit=&module=&unread=1&q=` for the Notifications page: 20 per page (max 50, page ≤ 1000), category filter (older rows matched by event key / type), unread only, search in title and body (escaped, ≤ 100 chars). Returns `docs, total, hasMore, unreadCount, unreadByModule`. Without those params the bell's list is unchanged
- [x] Preference channels `popup`, `sound`, `browser` next to `in_app` / `email` (`CLIENT_CHANNELS`): played by the user's browser, stored so they follow the user across devices, ignored by dispatch. Defaults on for new lead, assignment, messages, mentions, SLA, hand-off, WhatsApp disconnected. Critical events stay locked on for in-app / email only
- [x] `PUT /notification/preferences`: at most 500 rows per request; filters cleaned (known sources, booleans, score 0–100) instead of stored as sent. `PUT /notification/settings`: quiet hours must be `HH:mm`, digest instant / hourly / daily, time zone must exist
- [x] **Lead forms:** delete, view and update of a missing form (or a bad id) returned 500 (the DTO read `_id` of null); now 404 "Lead form not found". Activity log names the deleted form by its title
- [x] `npm run test:notification-list` (visibility, page query, module grouping, channels). Note: `test:notification-email` hangs before and after this change (it waits on a connection), so it is not part of this pass

### On `fix/lead-detail`: lead details API

- [x] `GET /account/:accountId/lead/:leadId/details` returns 404 "Lead not found" for a bad id or a lead in another account (a bad id threw a 500 cast error; a missing lead returned 200 with no data)
- [x] `GET /account/:accountId/lead/:leadId/ai-summary` now needs the `leads.view` permission (any signed-in user could call it) and returns 404 instead of sending an empty lead to the AI
- [x] N10 / N11 recheck (frontend): no API change needed. `GET /subscription` always sends `billing`; the My plan crash came from the page assuming it, now fixed in the frontend

### Done on `fix/careers`: careers (jobs on the website + applications)

- [x] New module `src/modules/careers/`: job openings (Draft / Open / Closed, optional closing date, order) and applications (stage New → Reviewing → Shortlisted → Interview → Offer → Hired / Rejected, 1–5 rating, team notes, stage history with who and when)
- [x] Off for every workspace until Kyra switches it on (`careerssettings.enabled`, `npm run careers:enable -- --account <id> --apply`; later from the admin dashboard). A workspace without it gets 404 `CAREERS_NOT_ENABLED` everywhere, so customers never see it. No env keys. New permissions `careers.view` / `careers.edit` (Owner + Admin by default, not Account Manager)
- [x] Website API (no sign-in, per workspace): `GET /api/public/careers/:accountId/jobs`, `GET /api/public/careers/:accountId/jobs/:slug` (only open, unexpired jobs), `POST /api/public/careers/:accountId/apply` (multipart). Resume: PDF / DOC / DOCX up to 5 MB, checked by its real bytes, held in memory only and **emailed to the addresses in Careers › Settings** (`GET/PUT /careers/:accountId/settings`; empty = the workspace's email) as an attachment (Reply-To the applicant, link to the dashboard). Not stored. If the email can't be sent, nothing is saved and the applicant is asked to retry. Confirmation email to the applicant. 5 applications per IP per hour, hidden honeypot field, one application per person per role per 24 h (`409 ALREADY_APPLIED`), consent required and timestamped
- [x] Dashboard API: jobs CRUD with application counts, applications list (job / stage / search filters, stage counts, paging), detail, stage + rating, notes, delete (for "remove my data" requests), CSV export (formula-safe)
- [x] The website refreshes its careers pages within 5 minutes of a change
- [x] `npm run seed:careers-jobs -- --account <id>` copies the 20 jobs that were hard-coded on the website; `npm run test:careers`

### Done on `fix/admin-dashboard`: Kyra admin dashboard API (`/api/admin`)

- [x] Folder split: `src/admin/` is the Kyra-team API (its own modules, auth, models), `src/shared/` is code both sides use (billing, branded email), and the rest of `src/` is the client CRM API. See `src/README.md` and `src/admin/README.md`
- [x] Separate admin sign-in: own `AdminUser` collection, own JWT (`ADMIN_JWT_SECRET`, audience `kyra-admin`), so a client token never opens the admin API. Invite-only (no sign-up), roles Super admin / Admin / Support, rate limits that fail open if Redis is down, audit log of every change
- [x] **Sign in with Google only, no passwords** (`POST /api/admin/auth/google` checks the Google ID token with `google-auth-library`): the email must be a Kyra domain and already on the team; the first sign-in accepts the invite and ties the admin to that Google account; "sign out everywhere", role change and switch-off end sessions. Needs the admin URL in the Google OAuth client's JavaScript origins (DEPLOY.md 2.3)
- [x] `npm run admin:bootstrap -- --apply` creates the first super admin (support@kyraitsolutions.com), active; they sign in with Google
- [x] **Email + password sign-in too** (`POST /api/admin/auth/login`), forgot / reset by one-time email link, add or change a password from Profile (`POST /api/admin/auth/password`); `admin:bootstrap -- --set-password` gives an admin a password (generated, or `ADMIN_BOOTSTRAP_PASSWORD`). New members still join with Google
- [x] Clients: list (search, plan, status, renewal sort), detail (owner, company, subscription, usage, members, invoices, payments, events), edit company + owner profile, send owner a password reset
- [x] Plans CRUD (system plans protected), add-ons, offers (coupons), price calculator (custom price, cycles, add-ons, discount, GST 18% CGST+SGST / IGST, inclusive or exclusive), custom deals per client (price, limits, features) that checkout clears
- [x] Invoices: drafts, numbering `KYRA/26-27/0001` per financial year, send by email with a Razorpay Payment Link, void, mark paid, sync; the webhook marks them paid and starts the subscription when it was set to start on payment. Needs `payment_link.*` events ticked on the Razorpay webhook (DEPLOY.md 2.3)
- [x] **Bulk client actions** (`POST /api/admin/clients/bulk`): pause (new `paused` status, CRM access refused with `SUBSCRIPTION_PAUSED`), resume (back to the status before), end (now or at period end), delete (reversible: hidden + on hold, nothing erased) and restore, on picked clients or every client matching the filters (max 500). Each client is done or skipped with a reason. Deleted clients only show under `?status=deleted`
- [x] **Feature catalog** (`/api/admin/features`, collection `planfeatures`): add features (Google Analytics, Meta Ads, Exotel…) in groups, as live / coming soon / retired, shown on pricing or not; plans, add-ons and custom terms are checked against it. The 7 built-in features are inserted on start
- [x] **Public plan cards** (`GET /api/public/plans`): every active public plan, in sort order, with catalog features and limits in words, for the website; the CRM pricing page gets the same lines (`featureList`, `limitList`)
- [x] **Free plans** (`PUT/DELETE /api/admin/clients/:id/subscription/complimentary`): a test account or a complimentary plan on any full plan, with no end date or until a date, editable any time. Never charged, kept out of MRR and the Active count, its own `complimentary` filter and count
- [x] **Remember me** on admin sign-in (`remember: true` on Google or password login): a 30-day session (`ADMIN_REMEMBER_DAYS`) instead of 12 hours
- [x] **Erase clients for good**: deleted clients stay restorable for `ADMIN_CLIENT_RETENTION_DAYS` (30), then the worker erases them; "Delete permanently" (super admin, `purge` bulk action) erases at once. Every record tied to the company or its workspaces goes (any collection), plus S3 uploads and logins used by no other company; invoices and payments are kept
- [x] **Email clients in bulk** (`POST /api/admin/clients/announce`): subject, message with `{{name}}` / `{{company}}`, optional button; owners only or also the company email; one email per address; "send me a test"; audited
- [x] `npm run test:billing` (calculator) and `npm run test:admin-api` (full API on a local database only)

### Done on `fix/plans-checkout`: plans, checkout and invoices end to end

- [x] **Checkout uses the admin's calculator** (`shared/billing/services/checkout-billing.service.ts`): `POST /subscription/quote {planId, interval, couponCode?}` returns the price summary (lines, offer, GST as CGST+SGST or IGST from the company's state, total). `POST /subscription/checkout` takes the same `couponCode` and creates the Razorpay order for that total, so a plan saved with "prices exclude GST" now charges GST, and offers made in **Billing › Offers** work in the CRM (plan limits, dates and use limits checked). Old frontend: no `couponCode` → same as before
- [x] **Paid tax invoice after every checkout payment**: numbered like admin invoices (`KYRA/26-27/0001`), status paid, emailed to the company's billing email ("Paid in full"), the offer counted as used. Verify and the webhook both run it; the payment record is claimed atomically, so one invoice per order and no gaps in numbering. A failure never blocks the plan (logged for Kyra)
- [x] `GET /subscription/invoices` (the company's invoices from checkout and from Kyra, drafts hidden, with the pay link while unpaid) and `GET /subscription/invoices/:id/html` (printable invoice)
- [x] **Renewing early keeps the days already paid**: paying again for the same active plan starts the new period at the current end date (it used to restart from today). Verify + webhook for the same payment no longer apply it twice. Paying replaces a free (test / complimentary) grant
- [x] **Add-ons on pricing pages**: add-on `showOnPricing` (admin switch); `GET /api/public/plans` returns `addons` (active + shown) for the "Paid add-ons" block; changing an add-on refreshes the feed at once

### Done on `fix/inbox-media`: every WhatsApp message type stored for the inbox

- [x] Incoming (and phone-sent echo) messages keep what the inbox needs to show them like WhatsApp: **location** (lat / lng, name, address: the field was missing from the schema, so locations were dropped on save), **contact cards** (`contacts[]`, type `contact`; were "unsupported" and failed to save), **stickers** (`media.sticker`, animated flag), **video captions**, **document file names and captions**, the voice-note flag, and the MIME type (Meta's `mime_type` was saved under a key the schema ignored)
- [x] Types Kyra can't show yet (polls, orders…) are saved as `unsupported` so the chat shows a notice, instead of failing validation and vanishing
- [x] Removed the inbound handler's `console.log` of every customer message (personal data in logs)

### Done on `fix/careers-hiring`: careers access from the admin, website switch, LinkedIn

- [x] **Admin decides who has Careers**: `GET /api/admin/clients/:id/careers` (each workspace: Careers on/off, website on/off, LinkedIn allowed / connected, jobs, open jobs, applications, new) and `PUT /api/admin/clients/:id/careers/:accountId {enabled?, linkedinAllowed?}` (audited); `GET /api/admin/careers` lists every workspace with Careers on. Replaces `npm run careers:enable` for day-to-day use
- [x] **The workspace's own switch**: `websiteEnabled` (Careers › Settings) takes the careers page and apply form off their website (public API 404) without losing jobs; `careersPageUrl` is where their site shows a job (for links); settings return the workspace's **public API** addresses for their developer
- [x] **LinkedIn** (`modules/careers/linkedin/`): connect with LinkedIn (OAuth 2.0 + OpenID Connect, signed 10-minute state, tokens encrypted with SecretBox, never sent to the browser), post as the member or, with `LINKEDIN_ORG_POSTING`, as a company Page they administer; `GET/POST /careers/:id/jobs/:jobId/linkedin` gives a suggested post (title, type · location · experience, overview, skills, apply link, #hiring) and publishes it through the Posts API with a link card; the job remembers the post link. API version found automatically (LinkedIn retires versions yearly), refresh tokens used when LinkedIn issues them, clear messages for expired (60-day) connections, Page permission and duplicate posts. LinkedIn **Jobs** listings need its Talent Solutions partner programme, so jobs are shared as posts
- [x] `npm run test:careers` covers the settings and the post text / link

### Done on `fix/bot-protection` (cut from `fix/google-integration`): no bots on the API
- [x] `middleware/bot-block.middleware.ts`: `X-Robots-Tag: noindex` on every answer, `/robots.txt` "Disallow: /",
  AI crawlers and scrapers get 403 everywhere; `/api/docs` also refuses every bot, script, curl, headless browser
  and empty user agent. Webhooks from Meta / Google / Razorpay are not affected. Check: `npm run test:bot-block`.

### In progress on `fix/google-integration` (cut from `fix/lead-tracking-privacy`): Channels › Google
Module `src/modules/google/` (routes `/api/google/:accountId/*`, public `/api/public/google/*`).
- [x] Phase 1a, connection: Google sign-in per workspace, each product allowed separately (Ads +
  Data Manager, Analytics, Search Console, Business Profile, Tag Manager: incremental consent).
  Signed 15-min state; refresh / access tokens sealed (`SecretBox`, purpose `google-token`), never sent
  to the browser; disconnect revokes on Google's side. "Reconnect" errors are 409, never 401 (401 signs
  the user out of Kyra). `googleService.accessTokenFor(accountId, product)` for the later phases.
- [x] Phase 1b, Google Ads lead forms → CRM leads: per-workspace webhook URL + key (hash checked in
  constant time, sealed copy for edit users only). Leads are created through `LeadService.createLead`
  (source `google_ads`, `leadgenId` `google:<lead_id>` → unique, retries stored once, gclid kept in
  `meta.attribution`), so "lead created" automations (WhatsApp follow-up) run. Test leads are only
  recorded (Lead forms page shows "test received"), never create a lead.
- [x] Permission `google.view` / `google.edit` (sync-permissions, DEPLOY.md 2.2). Checks: `npm run test:google`.
- [ ] Phase 2: Google Ads reports (spend, cost per lead; needs `GOOGLE_ADS_DEVELOPER_TOKEN`).
- [ ] Phase 3: Business Profile (calls, clicks, directions; reviews with AI reply drafts; posts) after Google's approval.
- [ ] Phase 4: Analytics + Search Console summaries; Tag Manager tracking check.
- [ ] Phase 5: qualified / won leads back to Google Ads through the Data Manager API (uses the stored gclid).

### Done on `fix/lead-tracking-privacy` (cut from `fix/feature-catalog`)
- Lead source tracking, Basic tier (place and device from the lead request itself; `source_url` /
  `referrer` optional; the kyra-track.js script is the opt-in Advanced tier), made privacy-safe:
  visitor IPs are stored shortened (`maskIp`: IPv4 /24, IPv6 /48) on leads and job applications,
  no postal code, coordinates rounded to ~10 km (`roughCoord`). The full IP is used only in memory
  for the place lookup; the Redis place cache is keyed by the shortened IP (`geoip:v2:`).
- Local and private addresses (localhost, 192.168.x.x) are stored as empty, not shortened.
- Local testing: `GEOIP_TEST_IP=auto` (or an IP) gives leads sent from this computer a place; ignored in production.
- One-off clean-up for existing data: `npm run migrate:shorten-visitor-ips` (dry run, then `--apply`; DEPLOY.md 2.2).
- Checks: `npm run test:lead-tracking` (privacy + clean-up cases added), `test:webhook`, `test:careers`.

### Done on `fix/feature-catalog` (cut from `fix/lead-tags`)

- [x] Admin › Billing › Features gets five **starter features** for what the CRM now does: Lead source tracking, Careers & hiring, AI knowledge review, Meta Ads manager, Facebook Page comments & insights (`STARTER_FEATURES` in `shared/billing/services/feature-catalog.service.ts`). Added once on first use, live and shown on pricing; plans switch them on in their editor and the website's plan cards then list them. They can be edited or retired in the admin (not built-in, not checked per plan). Nothing to run at deploy
- [x] Check: `npm run test:billing` (keys unique, known groups, not enforced)

### Done on `fix/lead-tags` (cut from `fix/lead-source-tracking`)

- A website visitor's chat takes the name and phone they give the chatbot's lead questions, so the inbox shows "Sumit Kumar" instead of "Visitor 1A2B3" (`ConversationService.fillVisitorContact`, called after chat lead create / update; fills empty fields only; pushes `CONVERSATION_UPDATED`). Check: `npm run test:lead-tracking`.

## Done on `fix/lead-source-tracking`: where every outside lead came from (cut from `fix/facebook-page-review`)

- [x] One builder for lead forms, the chat widget and the webhook (`utils/lead-tracking.util.ts`): page, landing page, referrer, campaign (`utm_*`, Google / Meta / Microsoft / TikTok click ids), a channel (Google Ads, Meta ads, paid search / social, display, email, messaging, organic search, organic social, AI assistant, referral, campaign, direct), device (type, system, browser, phone maker and model, in-app browser such as Instagram), visit (first visit, visits, pages, language, time zone, screen). Stored under `meta` only when known
- [x] Place from the IP (`services/visitor-geo.service.ts`): CloudFront / Cloudflare location headers first, else ipapi.co with a 1.5 s cap (was no timeout: a slow lookup held up the lead), 7-day Redis cache per IP, failures remembered 10 min; private IPs skipped; city, state, country, time zone, internet provider
- [x] A server forwarding a visitor: its own address and "axios" browser are not the visitor's; `ip_address` / `user_agent` in the body are used instead, and with nothing known the channel is left empty (not "direct")
- [x] Webhook: 401s say which mistake (`MISSING`, `MALFORMED`, `INVALID`, `WRONG_WORKSPACE`); token also from `X-Api-Key`; quotes / doubled "Bearer" forgiven; extra body fields kept as custom fields (were dropped; Mongo-safe keys); a missing city / country no longer wipes the place; `source.url` is the page (was google.com); `source.webhookId`
- [x] Lead forms: `redirectUrl` (thank-you page) returned on submit; the embed passes the website page and campaign in `tracking`
- [x] Chat widget leads: IP and browser from the socket, page and campaign from the widget; a visitor can't set or rewrite `meta`; source forced to `chatbot`
- [x] Hand-added leads: no IP place lookup (it was the teammate's office)
- [x] Dashboard home: `leadOrigins` (channels incl. untracked / Meta lead ads, top places, states, countries, devices, pages, campaigns, tracked count); cache key `dashboard:v3`
- [x] Checks: `npm run test:lead-tracking` (device, channel, IP, inputs, meta, place lookup, origins); `test:webhook` covers the new 401s

### Done on `fix/facebook-page-review`: Page comments, current insights, permission check (cut from `fix/ai-agent-knowledge`)

- [x] Comments: `GET /api/integration/meta/:accountId/posts/:postId/comments` and `…/comments/:commentId/replies` (newest first, paged with `after`, the Page's own replies flagged `fromPage`); the post must belong to the connected Page (else 404)
- [x] `POST …/comments/:commentId/reply` (1–8000 characters), `PUT …/comments/:commentId/hidden {hidden}`, `DELETE …/comments/:commentId` (Facebook / Instagram edit)
- [x] Insights: `GET …/insights?days=7|30|90` reads Meta's current metrics (`page_media_view`, `page_total_media_view_unique`, `page_post_engagements`, `page_views_total`, `page_follows`) one by one, so one retired or missing metric no longer empties the page; returns daily `series`, `range` and the old `metrics` list
- [x] `GET …/permissions`: Meta's token debugger for the Page token (granted scopes, valid, expiry), the Page roles, and which Kyra features each missing permission turns off
- [x] Connect asks for `pages_read_user_content`, `pages_manage_engagement`, `read_insights` (they must also be in the Login for Business configuration; DEPLOY 2.3)
- [x] Checks: `npm run test:meta-page-content`

### Done on `fix/ai-agent-knowledge`: review crawled knowledge, page on / off (cut from `fix/meta-ads`)

- [x] `GET /api/ai-agent/account/:accountId/knowledge/:id/documents`: pages read from a source (title, URL, sections, size, in use), no page text
- [x] `GET …/knowledge/:id/documents/:documentId`: one page's sections, exactly as indexed
- [x] `PATCH …/knowledge/:id/documents/:documentId` `{ included }` (`whatsapp.edit`): off deletes the page's vectors from Pinecone (sections stay in Mongo); on re-upserts them from Mongo with no new crawl. The page key (URL, or content hash for PDF / text) is kept in `source.excludedPageKeys`, so Refresh keeps the page off and it does not use the 180-section budget
- [x] Source `chunkCount` counts only sections in use; `topK` on `/knowledge/retrieve` capped at 1–10; malformed ids answer 404 instead of 500
- [x] Checks: `npm run test:knowledge-review` (page keys, DTOs, on / off with stubbed Mongo and Pinecone)
- [ ] Known limit (unchanged): a website crawl reads up to 20 pages (`AI_KNOWLEDGE_CRAWL.MAX_PAGES`) and 180 sections

### Done on `fix/meta-ads`: Meta ads API (`/api/integration/meta/:accountId/ads`, cut from `fix/careers-hiring`)

- [x] Facebook connect also asks for `ads_read`, `ads_management`, `business_management`, `pages_manage_ads`; granted scopes and the client's ad accounts are stored, and one is chosen as active
- [x] **Security:** the Facebook connect `state` was unsigned, so a crafted callback could attach a Facebook account to another workspace. Now HMAC-signed with a 1-hour expiry (`utils/meta-oauth-state.ts`)
- [x] Ad account details, spending limit (set / remove), overview (spend, results, change against the previous period, per-day spend), campaigns list and detail (ad sets, ads, review feedback), pause / activate, budgets, rename, archive. Objects are checked against the chosen ad account
- [x] Budget alerts: per-workspace settings, a worker (`META_ADS_BUDGET_CHECK_MINUTES`, default 60) checks the spending limit, campaign and ad set budgets and account problems; each alert is sent once (per day for daily budgets) through the notification events `meta_ads.budget_low` and `meta_ads.account_issue`
- [x] Create ad: options, lead forms, posts, place / interest search, picture upload, reach estimate; create builds campaign → ad set → creative → ad, all paused, and removes what it made if a step fails; publish turns them on (ads, then ad sets, then the campaign)
- [x] Permissions `metaAds.view / create / edit / send` (send = anything that spends money); activity log entries for spending limit, create and publish
- [x] Checks: `npm run test:meta-ads` (money units, limits, budgets, insights, periods, alert findings, signed state, targeting, builders, refusals)
- [ ] To verify on a real ad account: the spending limit is written in major units (₹500 = 500); reads are in minor units

## Work plan (one area per day, backend fixed alongside the UI)

| Day | Area | Backend focus |
| --- | --- | --- |
| 1 (done) | Login + registration | env, auth security, limits, speed of `authenticate` |
| 2 (done) | Sidebar + Settings | `GET /auth/me` payload size, settings/profile endpoints, phone in profile, cache org/permissions per request |
| 3 (done) | Leads Centre list | validated list query, export, bulk update, indexes |
| 4 (done) | Notification bell panel | notification list/unread indexes |
| 5 (done) | Notification settings + Notifications page | per-user visibility, paged list, browser channels, validation |
| 6 | Lead detail | 404 for missing leads, permission on AI summary |
| next | Chatbots, then the remaining modules | audit that module's routes for N+1 queries, missing indexes, unbounded lists (add pagination), and secrets in logs |

Rule for every area: the UI and its API are fixed together on a `fix/<area>` branch, README tracker updated, never pushed to `main`.

## Package audit (Dec 2026)

| Package | Status | Note |
| --- | --- | --- |
| `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities` | **Unused** | Frontend libraries; remove from the backend |
| `@langchain/openai`, `@langchain/pinecone` | **Unused** | The code uses `@pinecone-database/pinecone` directly |
| `mammoth`, `unpdf`, `jsdom`, `jest` | **Unused** | No imports and no test runner wired |
| `pdf-parse` | Used indirectly | Needed by LangChain `PDFLoader`; keep |
| `tsx`, `concurrently`, `cross-env` | Used by npm scripts | Move to `devDependencies` |
| `@types/*` (8 packages) | Wrong section | Move to `devDependencies` |

### On `fix/webhooks`: incoming-webhook API tokens
- [x] **Several tokens per workspace** (`src/modules/webhook/`). `POST /webhook/:accountId/token` used to upsert the only token, so creating one stopped every existing integration. Now: `GET|POST /webhook/:accountId/tokens`, `PATCH|DELETE /tokens/:tokenId`. The organization's plan sets the total (`USAGE_METRIC.WEBHOOKS`, 5 / 20 / 100); the list returns `usage: {used, limit}` (`SubscriptionService.getLimitStatus`).
- [x] **Pause / resume** (`PATCH {isActive}`, records `pausedAt`); a paused token gets `403 WEBHOOK_TOKEN_PAUSED` on `/lead`, the others keep working.
- [x] **Show again after an email code**: `POST /tokens/reveal-code` emails the signed-in user a code (OTP key `webhook-reveal:<user>:<workspace>`, send limit as sign-in codes); `POST /tokens/:tokenId/reveal {otp}` returns the token (`Cache-Control: no-store`) and unlocks showing for `WEBHOOK_REVEAL_MINUTES` (default 10). Tokens are checked by SHA-256 hash; an AES-256-GCM copy (`utils/secret-box.util.ts`, key `WEBHOOK_TOKEN_SECRET` or derived from `JWT_SECRET`) exists only to show it. Tokens made before this can't be shown (`409 WEBHOOK_TOKEN_NOT_REVEALABLE`); they keep working.
- [x] **Security**: `/lead` accepted any valid token for any workspace in the URL; now the token must belong to that workspace. Token queries are scoped to the user's organization (owners skip the workspace check in `requirePermission`). Leads are logged as the token's creator. Removed logs that printed the token hash.
- [x] Checks: `npm run test:webhook` (31).
- Env (optional): `WEBHOOK_TOKEN_SECRET` (set a long random value in production and keep it; changing it only hides older tokens), `WEBHOOK_REVEAL_MINUTES`.

### On `fix/settings-data`: API docs, storage, recycle bin, workspace scope
- [x] **API docs** at `/api/docs` (JSON at `/api/docs.json`): added what was fixed and built recently (`src/docs/kyra.swagger.ts`): Incoming webhook (`POST /webhook/{accountId}/lead` with the `webhookToken` scheme), Webhook tokens (list, create, pause, delete, reveal code, reveal), Sign-in (register, login, login codes, password reset, me), Company, Configuration (incl. reorder), Activity log (all filters), Storage, Automations. `npm run test:docs` checks every `$ref` resolves, every `{param}` is declared and each operation has tags and responses (73 operations).
- [x] **Storage** `GET /account/:accountId/storage` (`storage.view`, `src/services/storage.service.ts`): records per module (leads, contacts, tasks, forms, conversations, messages, notes, chatbots, chatflows, automations, email templates / campaigns / groups, activity log, recycle bin) and an approximate size (count × the collection's average document size, cached 1 h). The summary is cached 2 min per workspace; `?fresh=1` recounts. A module that fails to count shows 0 instead of failing the page.
- [x] **Recycle bin**: restore / delete take 1–500 valid ids (`400 RECYCLEBIN_IDS_REQUIRED | RECYCLEBIN_TOO_MANY | RECYCLEBIN_IDS_INVALID` instead of a 500); restore answers `{ restored, skipped }` so the UI can say when some had already expired.
- [x] **Security (all routes)**: `requirePermission` refuses a workspace id from another organization with 404 (`workspaceOutsideOrg`), before the owner shortcut. Owners skipped the workspace check, so an owner could read or change another company's workspace by putting its id in the URL.
- [x] **Media files** (`services/media-library.service.ts`, `models/media-file.model.ts`, `utils/file-sniff.util.ts`): `GET /account/:id/storage/media?kind=` lists WhatsApp chat files, uploads and email attachments (signed view links, 15 min; Meta-held files through the media proxy). Upload: `POST …/storage/media/upload-url` (type and size checked, signed PUT with the size and type locked) then `POST …/storage/media` checks the stored object (exists, allowed type, size within limit, first bytes match the type; a failing file is deleted) before recording it. Storage totals include uploads.
- [x] **Delete → recycle bin**: `DELETE …/storage/media/:fileId` hides the file (upload `deletedAt`, message `media.removedAt`, attachment `deletedAt`) and adds a recycle bin entry (`moduleName: "media"`, 30 days); restore and Delete forever work from the bin; `?permanent=1` skips it. Files in the bin over 30 days are deleted for good by a sweep (the bin entry itself expires by TTL). Attachments of emails not sent yet can't be deleted (409). New permission `storage.edit` (not for account managers).
- [x] **Webhook show-token code**: still only to the signed-in user's own login email (proves the person asking controls the account; users have no verified phone, so no SMS / WhatsApp code yet). The email now says what it's for ("Show a webhook token … of the Sales workspace") and what to do if it wasn't you; the reply includes `channel: "email"`.
- [x] **Code emails that SES refuses now fail the job** (`requireSent` in `utils/email.utils.ts`, used by the email worker for code, welcome, team-invite and account emails). `sendEmail` returns `false` instead of throwing, so such jobs showed "completed", were never retried and the code silently never arrived. They now retry (5 attempts) and end up in the failed list with the reason in the log.
  - Not a code problem, but why codes can land in Spam: mail goes out through SES from `support@kyraitsolutions.com`, and the domain (mail on Google Workspace) has no SPF record and DMARC `p=none`. Turn on SES Easy DKIM for the domain and add `v=spf1 include:_spf.google.com include:amazonses.com ~all`.
  - Local `npm run dev` starts no worker: queued emails are picked up by whichever worker shares the Redis in `.env` (production's, running `main`). Don't run `dev:worker` / `dev:all` against production Redis: it would also take live campaign and WhatsApp jobs.
- [x] Checks: `npm run test:data` (17), `npm run test:media` (38), `npm run test:docs` (77 operations), `npm run test:webhook` (34).

### On `fix/email-templates`: email templates API (cut from `fix/chatbot`)
- [x] **Security:** the template list returned every workspace's templates in the organisation (`$or: [accountId, organizationId]`), and campaign creation accepted another workspace's template the same way; both are now limited to the workspace. The legacy `POST /account/:accountId/template`, `GET /account/:accountId/templates` and `POST /account/:accountId/ai-template` only checked sign-in; they now check the workspace and `emailMarketing.view` / `create`. `POST /account/webhook` (no sign-in, sent any text to the paid AI API) is removed; nothing called it.
- [x] **Categories:** the editor offers General, Promotion, Offer, Welcome and Event, which the model refused, so those templates failed to save. Added to `TemplateCategory`; the older values stay for existing templates.
- [x] zod `parseEmailTemplateCreate` / `parseEmailTemplateUpdate` (`dtos/email-template.schema.ts`): name (120), subject (200), preview text (200), HTML (400 KB), category, tags, status; anything else ignored; `EMAIL_TEMPLATE_INVALID`. Edit / delete / copy of a missing or other workspace's template give 404 `EMAIL_TEMPLATE_NOT_FOUND` (delete used to report success); bad ids no longer 500.
- [x] **Results per template** on `GET /email-marketing/:accountId/templates`: `stats` (campaigns made from it, sent, delivered, opened, clicked, bounced, unsubscribed, open and click rate), `automations` that send it, `lastUsedAt` (set when a campaign is created from it). Newest edit first; the editor JSON is left out of the list.
- [x] Each save adds 1 to `version`; activity logs carry the real user; a copy starts at version 1 and unused.
- [x] API docs: 5 email template operations, the removed webhook dropped (`npm run test:docs`: 107). Checks: `npm run test:email-template` (25).

### On `fix/chatbot`: chatbot API audit (cut from `fix/whatsapp-campaigns`)
- [x] **Security:** the old `/api/chatbot` routes (`GET /:chatbotId`, `PUT /:id`, `DELETE /:id`, `POST /:accountId`) only checked sign-in. With no `accountId` in the URL, Mongoose dropped the `undefined` filter keys, so any signed-in user could read, reset to defaults or **delete the first chatbot of any company**, and create chatbots in any workspace. Removed (the app uses `/account/:accountId/chatbot(s)`, which checks the workspace and permission); the widget's public `GET /chatbot/:accountId/:chatbotId/flow` stays and now answers 404 for a bad or missing id instead of a 500.
- [x] **Updates no longer wipe settings:** `PUT /account/:id/chatbot/:chatbotId` ran the body through the create DTO, so switching a chatbot on / off or attaching a flow from the list reset its theme, settings and messages to defaults. Now validated with zod (`dtos/chat-bot.schema.ts`, `400 CHATBOT_INVALID`) and saved as a partial `$set` (empty / null `flowId` detaches the flow).
- [x] **Create:** validated (name required, hex colours, http(s) avatar link, bounded numbers and text, unknown fields dropped); description optional (was required, so creating without one failed); rating default fixed (was 0, outside the allowed 1–5, so a create without it failed).
- [x] **List:** real pagination (was hard-coded page 1 / limit 1), newest first, escaped search, `counts { total, active }`. Malformed ids answer 404 (`CHATBOT_NOT_FOUND`); activity log records who changed or deleted a chatbot.
- [x] Checks: `npm run test:chatbot` (16). API docs updated (`account.swagger.ts`).

### On `fix/chatbot` (part 2): chatflows API audit
- [x] **Security:** `PUT /chatflow/:chatflowId` and `DELETE /chatflow/:chatflowId` found the flow by id only, so a user with chatbot rights in any company could change or delete another company's flow; the update also spread the whole body into the document (`accountId`, `organizationId`, `createdBy` could be overwritten). Both now look up the flow's workspace first and run the normal workspace + permission check against it; every repository query is scoped by `accountId`.
- [x] New workspace addresses: `PUT|DELETE /chatflow/:accountId/flow/:chatflowId`, `POST /chatflow/:accountId/flow/:chatflowId/duplicate` (copy as draft). The old id-only addresses stay for the live app.
- [x] zod `parseChatflowCreate` / `parseChatflowUpdate` (`dtos/chatflow.schema.ts`): name (120), description (500), status, nodes (1–500), edges (≤ 2000); anything else ignored; `CHATFLOW_INVALID`. Bad ids give 404 `CHATFLOW_NOT_FOUND` instead of a 500.
- [x] List: newest edit first, search (escaped), status filter, `counts` per status, real paging (no `limit` keeps the old "every flow" answer, capped at 200); `summary=1` drops nodes / edges and adds `steps` and `usage` (chatbots and WhatsApp auto-reply using the flow).
- [x] Delete: chatbots drop the flow and WhatsApp auto-reply by that flow switches off (it used to point at a missing flow). Each save adds 1 to `version` (it added 0.1). `lastEditedBy`, `isPublished`, `publishedAt` kept up to date; activity log with the real actor.
- [x] API docs: 9 chatflow operations (`npm run test:docs`: 103). Checks: `npm run test:chatflow` (13).

### On `fix/chatbot` (part 3): AI agent API check
- [x] Checked for the AI Agent studio redesign (frontend): every route in `modules/ai-agent/routes/ai-agent.route.ts` (mounted at `/ai-agent/account/:accountId`) and the WhatsApp AI agent routes (`/whatsapp/account/:accountId/ai-agent`) run `authenticate` + `requirePermission`. The agent is found by `accountId`, versions are only used when they belong to that agent (rollback / get version check `agentId`), and knowledge queries are scoped by account and organisation. No changes needed.

### On `fix/whatsapp-campaigns`: WhatsApp campaigns + marketing overview API (Figma N7), deploy guide
- [x] **Deploy guide**: `DEPLOY.md` lists what every deploy needs (checks, env compare, migrations with a dry run, API + worker together, after-deploy checks) and everything still pending for the next production deploy (env keys, one-off scripts, DNS / console steps).
- [x] **Template variables** (`broadcast/utils/campaign-template.util.ts`): each approved template lists its `slots` (header photo / video / document link, header and body variables, dynamic link endings, coupon codes). A campaign saves `variables`: what fills each slot (name, first / last name, phone, email, a contact field, or the same text for everyone) with a fallback. Named parameters (`{{first_name}}`) are sent with `parameter_name`; they used to fail at Meta for every recipient, as did header-media templates.
- [x] **Sending checks**: send, schedule and test refuse a campaign with an unfilled slot (`400 CAMPAIGN_VARIABLES_MISSING`) instead of failing per recipient. Validation with zod (`CAMPAIGN_INVALID`), escaped search.
- [x] **Audience**: all contacts, by source and / or tag (`GET /audiences/options` gives the choices with counts), chosen contacts, or a follow-up segment of an earlier campaign. The preview returns the count, who is left out and a cost estimate (`WHATSAPP_MARKETING_RATE`, `WHATSAPP_RATE_CURRENCY`).
- [x] **Follow-ups** `POST /campaigns/:id/retarget` (`unread`, `failed`, `no_reply`) creates a draft for that segment. **Retry failures** now resends only to failed recipients whose failure can be retried; it used to resend to the whole audience.
- [x] **Report**: funnel (sent → delivered → read → replied), failure reasons in plain words with "can retry / won't retry" (`utils/failure-reason.util.ts`, from Meta's error code, stored per recipient as `errorCode`), segment sizes, cost; the list returns counts per status; failed recipients carry a reason.
- [x] **Overview** `GET /broadcast/insights?range=7d|30d|90d&tz=<IANA>` (`services/whatsapp-insights.service.ts`): totals and rates with change vs the previous period, funnel, every day, reads / replies by hour and weekday in the viewer's time zone (best hour and day), average time to read / reply and read within an hour, failure reasons, top campaigns, template results, active campaigns, estimated cost. One `$facet` over recipients by `createdAt`, using a new index `{ accountId, createdAt }`.
- [x] **Template results** `GET /broadcast/templates/performance`: campaigns, sent, delivered, read, replied, failed, last use and rates per template (non-draft campaigns).
- [x] Removed a duplicate `providerMessageId` index declaration (Mongoose warned at start).
- [x] API docs: 15 WhatsApp campaign operations in `/api/docs` (`npm run test:docs`: 94 operations).
- [x] Checks: `npm run test:whatsapp-campaigns` (45).

### On `fix/settings-company-config`: company details + configuration

- [x] **Company details** (`POST /api/organization/:id`, `parseOrganizationUpdate` in `dtos/onboarding.dto.ts`): only company fields (name, industry, size, website, phone, tax ID, currency, address, policies, logo), checked with the onboarding rules; `""` clears a field. Unknown fields are dropped (was a 500 `Unknown fields: logoUrl`, so every save failed), and `createdBy` / `email` / `slug` can't be changed any more. Answers with the saved company
- [x] **Organisation scope**: `GET` / `POST /api/organization/:id` only work for your own organisation (404 otherwise). Before, the permission was checked on your organisation but any id in the URL was read or changed
- [x] **Configuration statuses** (`/api/configuration`): create / edit / delete only inside your organisation (any config id worked before); input checked with zod (name ≤ 40, `#RRGGBB`), a 400 instead of a 500; the key is made from the name on the server; duplicate names refused on rename too; **system statuses can't be deleted** (the API allowed it); the edit answer is awaited (it returned an empty object)
- [x] **Reorder**: `PATCH /api/configuration/:configId/order` `{ items: [{ id, order }] }`, the full list only (`CONFIG_ORDER_STALE` when it changed meanwhile). The handler existed with no route
- [x] **Automations**: delete only within the workspace (it deleted by id from any workspace)
- Checks: `npm run test:company`, `npm run test:configuration` (no DB)

### On `fix/email`: one-to-one email (compose window)

- [x] **Security:** `POST /email/:accountId/send-email` had no permission or workspace check: anyone signed in could send from any workspace. All new routes use `requirePermission` (`leads.edit`, `contacts.edit` or `emailMarketing.send`) and `accountGuard`. `POST /campaigns/start` and `/template` were also unguarded; they now need `emailMarketing.send` / `emailMarketing.create`
- [x] **`POST /email/:accountId/send-email`** (`SendComposeEmailDto`):
  - To / Cc / Bcc (50 people in all, de-duplicated), subject, HTML, attachments, optional `scheduledAt` (1 minute to 30 days ahead), lead or contact id
  - The HTML is cleaned on the server (`utils/html-sanitize.ts`: no scripts, event handlers or `javascript:` links; Quill classes become inline styles)
  - Saves one `EmailActivity` and queues it (3 tries, backing off). Answers `202 { id, status, scheduledAt }`
- [x] **Delivery** (`services/email-delivery.service.ts`): builds a proper MIME email with attachments (read from S3) and sends it with SES `SendRawEmail`. Bcc goes to SES as a recipient but never appears in the headers. From is "Name · Workspace", Reply-To is the sender's own address. `{{name}}` becomes the lead's name
- [x] **Fixes in the email worker:** SES failures were saved as "sent"; the failure status was misspelt (`faild`, not a valid status); only the first `{{name}}` was replaced. Now a failure is retried and marked `failed` only after the last try
- [x] **`POST /email/:accountId/attachments`:** a 10-minute S3 upload link under `email-attachments/<workspace>/`. Office files, PDF, images, CSV, TXT and ZIP only; 7 MB in total per email (SES limit). Sending refuses keys outside the workspace's folder
- [x] **`POST /email/:accountId/ai/compose`:** write from a prompt, or rewrite / shorten / elaborate / formal / friendly / fix grammar. Uses the lead's name and company when given. Returns `{ subject, html }` (cleaned). 12 calls a minute per user; `400 AI_NOT_CONFIGURED` without `OPENAI_API_KEY`
- [x] **`POST /email/:accountId/emails/:emailId/cancel`:** cancels a scheduled email that hasn't gone yet (new status `cancelled`)
- [x] `EmailActivity` now stores cc, bcc, replyTo, attachments and scheduledAt
- Check: `npm run test:email-compose` (DTO rules, sanitizer, MIME build without a Bcc header, `{{name}}`, AI reply parsing; no database or AWS)

### On `fix/email` (part 2): email marketing API (Figma N8), groups, bounces, signatures, contact profile

- [x] **Security fixes**
  - `routes/contact.routes.ts`: `/contacts/`, `/create` and `/update` only checked that someone was signed in, so anyone could read or write another workspace's contacts by putting its `accountId` in the body. They now need `accountGuard` + `contacts.view` / `contacts.create`
  - `updateTemplate` saved the whole request body, so a template could be moved to another workspace. Templates now only accept known fields (`templateFields`)
  - Suppression search used the raw text as a regex; a bad manual reason caused a 500; a broken column mapping on group import caused a 500 (now `400 GROUP_IMPORT_INVALID`)
  - `POST /webhooks/ses` only accepts real Amazon SNS messages (signature checked, certificate only from an SNS host: `utils/sns-verify.ts`), so nobody can post fake bounces
- [x] **Logic fixes:** an empty "pick contacts" audience meant *everyone*; it now means nobody. `{{name}}` was flagged as an unknown merge tag. Recipient filters were by last status, so people who clicked were missing from "opened"; they are now by event
- [x] **Campaigns:** write your own email or start from a template (template no longer required); subject required; 400 KB limit. Designed HTML is kept (tables, inline styles) but scripts, iframes, forms, `on*` handlers and `javascript:` / `data:` links are removed, and editor classes become inline styles (`cleanDesignedEmailHtml`). Same for templates and automation emails
  - `GET /:accountId/overview`, `GET /campaigns/:id/report` (opens / clicks over time, links, devices, inbox apps, bounce reasons with SMTP codes, bounces by domain), `GET /campaigns/:id/recipients/:recipientId/timeline`, `GET /campaigns/:id/recipients/export` (CSV)
- [x] **Bounces** (`utils/email-bounce.ts`): SES bounces are sorted into hard (mailbox missing, account suspended or disabled, domain gone) and soft (mailbox full, server busy). A hard bounce, or 3 soft bounces in a row (`SOFT_BOUNCE_LIMIT`), stops all sending to that address. Per-address health is kept in `EmailHealth`
- [x] **Groups** (`services/email-groups.service.ts`, `models/email-group.model.ts`): `/groups` CRUD, members, remove, export (working / not working / all, with the columns that were imported)
  - Import from a CSV / XLSX file (10 MB), a shared Google Sheet link, pasted text, or Contacts (`utils/sheet-rows.ts` guesses the email and name columns)
  - `POST /groups/:id/verify` runs free checks (`utils/email-verify.ts`): syntax, throwaway domains, typos of big providers, role addresses, and whether the domain accepts mail (MX/A). It returns a quote for the paid mailbox check (about $0.01 an address; `available: false`, not turned on)
- [x] **Automations** (`services/email-automation.service.ts`): trigger (joined a group, new lead, new contact) → Wait / Condition / Send steps. Each Send step has a hidden campaign, so it gets tracking, unsubscribe, suppression and bounces. Publish / pause / runs
- [x] **Deliverability:** `GET /deliverability?domain=` (SPF / DKIM / DMARC status, DNS records), `POST /deliverability/setup`
- [x] **Signatures** (`services/email-signature.service.ts`): up to 10 per person, one default. `POST /images` uploads a picture for an email body (public, so inboxes can load it)
- [x] **Suppression:** search, filter by reason, counts per reason, `DELETE /suppression/:id` ("Allow again"). Unsubscribes and spam complaints can only be lifted if they were added by hand (`SUPPRESSION_LOCKED`)
- [x] **Contact profile:** `GET /contacts/:accountId/:contactId/profile` returns:
  - the contact
  - every email (one-to-one, campaign and automation) with opens, clicks and bounces
  - stats and group memberships with each address's check result
  - address health (suppressed, hard / soft bounces, last delivered)
  - activity
- Check: `npm run test:email-marketing` (sanitizer, `cleanDesignedEmailHtml`, `inlineEditorClasses`, bounces, verify, sheets, SNS, merge tags; no database or AWS)
- [x] **International addresses** (`utils/email-verify.ts`): lists from other countries are cleaned and checked, not thrown out
  - Copy-paste junk is removed: invisible characters, full-width `＠`, `mailto:`, `Name <a@b.com>`, quotes, trailing commas
  - An accented domain (`ana@compañía.es`) is valid: it is stored in the form mail servers use (Punycode, `ana@xn--compaa-7va5a.es`), then its domain is checked as usual. The group shows it readable, and the export gives the address as imported plus the sending address
  - Accents before the @ (`josé@empresa.es`) can't be sent through Amazon SES (it only takes plain-ASCII mailbox names). It is marked "Not working" with "Did you mean jose@empresa.es?", but it isn't changed automatically, because that could be someone else's mailbox
  - Look-alike letters (Cyrillic `а` in `gmаil.com`) are marked as fake, with the Latin spelling suggested
- [x] **Send from your own email:** `GET /email/:accountId/sender` says whether the person's address (or its domain) is verified in SES (`connected`, `pending`, `not_connected`, `personal` for Gmail-type addresses, or `unknown`). Cached for 5 minutes
  - Once connected, compose emails go out as `"Asha Rao" <asha@northstar.in>`
  - Until then they go from the shared address as `"Asha Rao via Northstar"`, and replies still go to Asha
- [x] **Domain setup errors:** Amazon's raw error, which held the AWS account id and user name, was shown to customers. It now says "Domain setup isn't switched on…" (`503 SES_PERMISSION`); the full error goes to the server log only
- **AWS permission needed** for domain setup and "send from your own email". Add these actions to the IAM user the server uses (the one in `AWS_ACCESS_KEY_ID`):
  ```json
  { "Version": "2012-10-17", "Statement": [{ "Effect": "Allow", "Resource": "*",
    "Action": ["ses:VerifyDomainIdentity", "ses:VerifyDomainDkim", "ses:GetIdentityVerificationAttributes", "ses:GetIdentityDkimAttributes"] }] }
  ```
- To finish in AWS: subscribe the SES configuration set's bounce / complaint / delivery SNS topic to `https://<api>/api/email-marketing/webhooks/ses`

### On `fix/settings-workspaces`: workspace create / rename / delete

- [x] **Security:** `GET`, `PUT` and `DELETE /account/:accountId` didn't check the workspace's organisation, and owners pass `requirePermission` for any id. So an owner could read, or **delete**, another organisation's workspace by its id. All three now run `accountGuard("params")`; another organisation's workspace gets `404 ACCOUNT_NOT_FOUND`. The route param was renamed from `:id` to `:accountId`
- [x] **`PUT /account/:accountId`** was an empty stub that never answered, so the request hung. It now renames the workspace or changes its email (`UpdateAccountDto`), refuses an email another workspace uses (`409 WORKSPACE_EMAIL_TAKEN`) and writes an activity log
- [x] **Delete:**
  - The organisation's last workspace can't be deleted (`409 LAST_WORKSPACE`)
  - Members' access rows (`UserAccount`) for that workspace are removed
  - The activity log records who deleted it
- [x] **Create:** input errors were plain 500s; now `400 WORKSPACE_INVALID`. The name is trimmed and must be 2–60 characters; the email is lower-cased and checked. A duplicate email is `409 WORKSPACE_EMAIL_TAKEN` (was "Account is already exists")
- Check: `npm run test:workspaces` (name/email cleaning, create/update DTOs, organisation guard; no database)
- [ ] Deleting is still permanent, and the workspace's leads and chats are left in the database. A soft delete (Recycle bin) would be safer

### On `fix/n1-workspace-invite`: workspace picker + team invitations (Figma "N1" 01–03)

- [x] **`GET /account/workspaces/summary`** (`accounts.view`): one entry per workspace the caller can open, as `{ id, memberCount, plan, lastActiveAt }`.
  - `memberCount` counts the creator plus the members assigned to the workspace
  - `plan` is the organisation's plan, e.g. "Pro" or "Starter trial"
  - `lastActiveAt` is the newest conversation update in that workspace
- [x] **Team invitations:** a new member now gets an **invitation email** (`team-invite-email`, HTML-escaped) instead of the welcome email.
  - The email names who invited them, the workspace and an accept link: `FRONTEND_URL/invite#token=…`, a 7-day token with purpose `team_invite`
  - Members created this way start as `inviteStatus: PENDING`. Older members have no `inviteStatus` and count as accepted
- [x] **Public invitation endpoints** (`routes/invitation.routes.ts`; the token goes in the POST body, never the URL):
  - `POST /invitations/check` returns `{ email, inviterName, workspaceName, roleName, status }`
  - `POST /invitations/accept` returns `{ needsPassword, setPasswordToken? }`. A new user gets a 60-minute set-password token
  - `POST /invitations/decline` deactivates the member and removes their workspace access
  - Bad token → `404 INVITE_INVALID`; expired → `410 INVITE_EXPIRED`; a declined invite can't be accepted
- [x] **Bug:** `OrganizationMemberDto` saved the **invitee's** user id as `invitedBy`; it now saves the inviter
- [x] `utils/reset-token.util.ts`: reset-token helpers shared by password reset and invitations. `HttpError.gone` (410) added
- Check: `npm run test:invitations` (token purpose, expiry, wrong secret, malformed tokens; plan labels)

### On `fix/whatsapp-settings`: WhatsApp overview API + route checks

- [x] **`GET /whatsapp/account/:accountId/overview?days=7|30|90&tz=Asia/Kolkata`** (`whatsapp/account/services/whatsapp-overview.service.ts`): everything Settings › WhatsApp › Overview shows in one call. Number health (display number, verified name and its status, quality rating, messaging limit, account mode, webhook subscribed), business / WABA, business profile; messages sent / delivered / read / failed / received with rates for this period and the one before; a sent vs received count for every day in the viewer's time zone; chats started and chats with the reply window open now; templates by status; saved replies; last 5 campaigns. Not connected → **424 `WHATSAPP_NOT_CONNECTED`**. Bad `days` → 30, bad zone → UTC
- [x] **Security:** WhatsApp account and saved-reply routes never checked that the workspace belongs to the caller's organisation (`requirePermission` lets owners through for any id). All now run `accountGuard("params")`. Register number needs `whatsapp.edit` or `integrations.edit` and takes the workspace only from the URL (the body `accountId` was trusted); sync contacts needs `whatsapp.edit` or `contacts.create`; saved replies: read needs `whatsapp.view` or `liveChat.view`, create / edit / delete need `whatsapp.edit`
- Checks: `npx tsx src/scripts/test/whatsapp-overview.check.ts` (period, time zone, every day filled, live-check helpers), `canned-media.check.ts` (saved-reply media types, sizes, https, text limits)

- [x] **Live check with Meta:** the stored number, WABA and webhook state were written once at connect time and never refreshed, so pages showed "not receiving" / "not connected" and old quality and tier. The overview now asks Meta (number by id incl. status and throughput, WABA, `subscribed_apps`, business profile) when the copy is over 5 minutes old or `refresh=1`, saves what comes back, and returns `account.live { checkedAt, ok, error }` plus `isConnected`, `lastInboundAt`, `phone.platformType / status / throughputLevel / newNameStatus`, `waba.marketingMessagesStatus`. Each call times out after 8 s and fails alone; "subscribed" means **our** app (`META_APP_ID`) is in the list
- [x] **`POST /whatsapp/account/:accountId/webhook/subscribe`** (`whatsapp.edit` or `integrations.edit`): re-subscribes Kyra to the WABA and confirms it; replaces "reconnect from Integrations" for this case
- [x] Registering the number with a PIN now saves `platformType: CLOUD_API` (the update was commented out, so the page kept asking to register)
- [x] **Saved-reply media:** checked against what WhatsApp sends (image JPG/PNG 5 MB; video MP4/3GP 16 MB; audio AAC/AMR/MP3/M4A/OGG 16 MB; PDF/Word/Excel/PowerPoint/TXT 100 MB; https link), text 4096 / caption 1024. Upload whitelist now allows AAC, AMR, M4A, OGG audio and 3GP video. Audio sends no caption (WhatsApp rejects it)

- Check: `REDIS_HOST=127.0.0.1 REDIS_PORT=1 DATABASE_URL=mongodb://127.0.0.1:1/none npx tsx src/scripts/test/whatsapp-routes.check.ts` (all 11 WhatsApp account and saved-reply routes: sign-in first, another organisation's workspace → 404, own workspace passes, permission check present; no database or Redis used)

- [x] **Template list (Figma N7 "Templates", 2026-12-10):** `GET /whatsapp/account/:accountId/templates` now returns `counts { all, draft, pending, approved, actionRequired }` for the tab pills (same search, any tab), and real paging (`page` was always reported as 1; `limit` capped at 100, page ≥ 1). `status` takes a comma list of known statuses (`REJECTED,PAUSED,DISABLED` = "Action required"); arrays / objects from the query string are ignored. **Search is matched literally** (it went into `$regex` as typed: a pattern like `(a+)+$` could hang the query). New index `{ accountId, status, createdAt }`. Debug `console.log`s removed from template create
- Check: `npm run test:whatsapp-templates` (status parsing, literal search)

### On `fix/integrations`: integrations overview + workspace checks

- [x] `GET /api/integration/:accountId`: one call for Settings › Integrations. Per integration (whatsapp, facebook, instagram, website_chat, lead_forms, webhooks, email): `status` (connected / not_connected / built_in / needs_attention), `integrationId`, `connectedAt`, `details` (WhatsApp number, display name, quality, messaging limit, business, WABA; Facebook Pages and lead subscription; Instagram accounts; bot / form / token counts, token last use) and `stats` (chats and leads in the last 30 days). Never returns tokens. `services/integration-hub.service.ts`
- [x] **Security:** `GET /integration/:accountId/:provider` had its permission check commented out and never checked the workspace's organisation, so any signed-in user could read another workspace's WhatsApp / Meta connection by id. WhatsApp connect / disconnect had no permission check, and Meta / WhatsApp connect / disconnect trusted `accountId` from the body (`requirePermission` only reads the URL and lets owners through). New `middleware/account-guard.ts` checks the workspace belongs to the caller's organisation on all of these; WhatsApp routes now need `whatsapp.edit` or `integrations.edit`
- [x] **Voice notes:** `ffmpeg-static`'s binary had never been downloaded (`spawn …ffmpeg.exe ENOENT`). Fetch it with `node node_modules/ffmpeg-static/install.js` (runs on `npm install` unless scripts are skipped). The converter now falls back to `FFMPEG_PATH` / `ffmpeg` on PATH, uses unique temp files and always cleans up, handles `audio/webm;codecs=opus`, and fails with a clear 503 / 400 instead of the raw error
- [x] **WhatsApp errors are readable:** `whatsapp/shared/utils/meta-error.util.ts` maps Meta codes (expired token, 24-hour window, rate limits, undeliverable, media, template errors, account blocks) and network failures to `HttpError`s. Every Graph call (`get`, `delete`, `download` too) goes through it. An expired Meta token is **424**, never 401 (a 401 signs the user out of Kyra)
- [x] **Template check before Meta:** `messages/utils/verify-template-params.ts` compares a template send with the stored template and returns 400 `TEMPLATE_PARAMS_MISSING` naming what's missing (header text / media, body values, dynamic link, coupon code). Templates without variables pass untouched. `parameter_format` accepts the old `Name` / `Number`
- [x] **Error middleware:** Multer errors → 413 / 400, bad JSON body → 400; Node system and programmer errors (`ENOENT`, `TypeError`…) → generic message (logged in full); upstream 401/403 → 502. Send-message validation errors → 400 instead of 500
- Checks: `npx tsx src/scripts/test/audio-converter.check.ts`, `meta-error.check.ts`, `template-params.check.ts`

### On `fix/lead-forms`: lead forms that collect leads

- [x] **Public API (no sign-in):** `GET /api/public/forms/:formId` (title, description, button, fields; 404 when off or missing) and `POST /api/public/forms/:formId/submit` `{ values: { key: value }, website: "" }`. The answers are checked against the form itself (`dtos/lead-form.dto.ts › parseSubmission`): required fields, email shape, phone → E.164, dropdown choice in the list, consent ticked, lengths; every problem comes back at once in `errors[0].fields`. Rate limit 10 per visitor per form per 10 minutes (Redis); a filled hidden `website` field is accepted and dropped (bots)
- [x] A submission becomes a lead through `LeadService.createLeadWs` (plan limit, contact sync, activity log "web form", automations, New lead notification): `source { name: "webform", formId }`, contact fields on the lead, the rest in `customFields`, assigned to the form's **owner** (`ownerId`, must be a team member), IP and browser in `meta`
- [x] Builder API reworked (`services/form.service.ts`): zod validation (`parseLeadFormCreate` / `parseLeadFormUpdate`), field types text / textarea / email / phone / dropdown / checkbox / consent, built-in `company`, `buttonText`, `ownerId`; list and detail include `submissions`, `lastSubmissionAt` and the public `fields`; account checked against the user's organisation; "link" CTA saved as `open_website` (was rejected by the model)
- [x] **Form names are unique per workspace** (index `{ accountId, formName }`); they were unique across every customer. New forms get a free name from the title ("request-a-demo", "-2", …)
- [ ] **Run once per database before deploying:** `npm run migrate:lead-form-indexes` (dry run), then `npm run migrate:lead-form-indexes -- --apply`. It drops the old global `formName_1` index; until then a second workspace still can't reuse a name
- Tests: `npm run test:lead-form` (form rules, public fields order and old forms, submission cleaning, all errors at once, email-or-phone)

### On `fix/lead-followups`: next follow-up in the lead list

- [x] `POST /account/:id/leads` rows carry `nextFollowUp` `{ id, title, dueAt, fromChat, open }`: the earliest open follow-up on the lead **or on its chats**
- [x] New body fields: `followUp: "overdue" | "today" | "week"` and `tzOffset` (browser `getTimezoneOffset()`, -840…840). With `withCounts`, `counts.followUp` gives `{ overdue, today, week }` with every other filter applied. Also applied to the CSV export and the report
- [x] Chat follow-ups now store `metadata.leadId` (set on create; older ones are filled in the next time the chat or lead shows its follow-ups), so one query finds a lead's follow-ups. New index `{ accountId, metadata.kind, status, dueDate }`
- Tests: `npm run test:lead-list` (filter parsing, windows for India / UTC / New York, Sunday)

### On `fix/layout-env-pending`: dev restart on env changes

- [x] `npm run dev` restarts the API when `.env` changes (`node --watch-path`); new `npm run dev:all` runs the API and the workers (`src/workers/index.ts`: email, WhatsApp, follow-up reminders, subscriptions) together, both watching

### On `fix/inbox-followups`: reply-window tabs, follow-ups, lead ↔ chat, alerts

- [x] Inbox list `window=active|expiring|expired`, `within=1|3|12` (hours), `waiting=true|false`; `counts.window`. Expiring sorts by time left. WhatsApp and Instagram (Meta's 24-hour customer service window). "Expiring" in a row = under 3 hours
- [x] Follow-ups stored as Tasks (`entityType` lead / conversation): `GET|POST /account/:id/lead/:leadId/follow-ups`, `GET|POST /account/:id/inbox/conversations/:cid/follow-ups`, `PATCH|DELETE /account/:id/follow-ups/:taskId`. Chat follow-ups write a timeline event; socket `FOLLOW_UP_CHANGED`
- [x] Lead ↔ chat: matched by phone (last 10 digits, any formatting) or email. `GET /account/:id/inbox/conversations/:cid/lead`, `GET /account/:id/lead/:leadId/conversations`. A lead's follow-ups include its chats' follow-ups and the other way round
- [x] Worker `inbox-reminders` (every minute): `lead.followup_due` to the assignee when a follow-up is due (once; not for ones over 2 days late), and new event `conversation.window_expiring` an hour before a waiting chat's window closes (once per window)
- [x] Indexes: tasks `{accountId, entityType, entityId, status, dueDate}`, `{status, dueDate, metadata.dueNotifiedAt}`; conversations `{accountId, customerWindowExpiresAt}`
- [x] `npm run test:inbox` covers the window filter, follow-up rules, phone matching

### On `fix/inbox`: inbox API + live chat security

- [x] `GET /account/:accountId/inbox/conversations` (view, channel, search incl. message text, counts per channel/view, paging), `GET .../:id`, `GET .../:id/messages` (40 per page, newest first, `before` cursor, notes included; marks read), `POST .../:id/read`, `POST .../:id/notes`, `PATCH .../:id` (status, assignee, block; writes activity events). Socket event `INBOX_NOTE`
- [x] Security: the old conversation list was public and readable for any account; delete/update had no account check; search ran an unescaped regex across every account. All now require sign-in, the `liveChat` permission and the caller's own account
- [x] The public widget history only serves chatbot conversations, newest 200, no longer clears the CRM unread count, and no longer leaks a database session
- [x] Blocking a contact now stops bot replies and alerts
- [x] Indexes: messages `{conversationId, createdAt}`, conversations `{accountId, platform, updatedAt}`
- [x] `npm run test:inbox`
- [ ] The embed widget (chatbot.kyraitsolutions.com) is outside this repo; history is still readable by conversation id. A visitor token is recommended

### On `fix/dashboard`: dashboard API

- [x] **`GET /account/:accountId/dashboard?range=today|7d|30d|90d|custom&from=YYYY-MM-DD&to=YYYY-MM-DD&tz=Asia/Kolkata`**: everything the dashboard home shows in one call (KPIs with previous-period change, leads per day, by source with won, funnel from the configured lead stages, busiest hours, chats by channel, recent leads / chats, alerts, agents). Days and hours follow the user's time zone (validated; bad zone → UTC); custom ranges up to 366 days (`400 DASHBOARD_INVALID` otherwise)
- [x] Fast: one `$facet` pass each over leads, messages and email recipients; chat numbers as indexed counts; a failing card returns empty instead of failing the page; result cached in Redis for 60 s per account / range / zone (fails open)
- [x] New indexes (built in the background on deploy): messages `{accountId, createdAt}`, conversations `{accountId, status}` and `{accountId, createdAt}`, email recipients `{accountId, sentAt}`, tasks `{accountId, status, dueDate}`
- [x] Avg response = customer message → first reply by a person (bots excluded, replies after 7 days ignored), using `$setWindowFields` (MongoDB 5+; shows "—" on older servers)
- [x] **Security:** `/overview`, `/search` and the new `/dashboard` had no permission check, and owners could read **any** workspace's numbers by changing the account id (owners skip the per-account check). Now: a view permission is required, and the account must belong to the caller's organisation (`404` otherwise)
- [x] **Security:** `/search` built a regex from the raw query (`(a+)+$` could stall the database). Escaped and capped at 100 characters; deleted leads no longer appear
- [x] `/search` (top-bar Ctrl K search) returns only the fields shown (name, email, phone, company, stage), newest first, 6 leads and 6 contacts, as `{ doc, docs }` (the old box read `doc` and never showed results)
- [x] `npm run test:dashboard` (time zones incl. DST and UTC+14, periods, custom ranges, funnel, heatmap, changes)

### On `fix/redis`: Redis health check, live dashboard, job cleanup (cut from `fix/chatbot-tracking`)

- [x] **Health check:** `/health` always said Redis was `down` (it called a `ping` the Redis wrapper didn't have). The wrapper now has `ping()` with a 2 s timeout, so `/health` shows Redis's real status and can't hang while Redis reconnects
- [x] **Dashboard shows new leads at once:** every lead write (create, import, update, stage change, soft / hard delete, Meta lead ads, webhook, form, chatbot, AI agent) bumps a per-workspace counter `dashboard:ver:<accountId>` (`services/dashboard-cache.ts`, lead model hooks + `LeadRespository.bulkWrite`). The dashboard cache key includes it, so the 60 s cache is skipped right after a change. Fire-and-forget: a Redis outage never fails a lead write
- [x] **Finished jobs no longer pile up in Redis:** all queues keep completed jobs 1 hour and failed jobs 3 days (at most 100 / 50 per queue; `config/bull.config.ts`). The worker also sweeps KyraCRM's queues hourly (`queue/queue-cleanup.ts`), so queues that went quiet are trimmed too. Waiting, delayed and active jobs are never touched. The first sweep after deploy removes ~260 old jobs (Dec 2026 count)
- [ ] The shared Redis also holds queues from another app (`retry-queue` with 269 jobs waiting since June 2026, `logistics.*`, `ari-sync`, `reservation-sync`, `communication.dispatch`). Not KyraCRM code, left untouched: ask the owner whether they can be removed
- [ ] ESLint doesn't start (`@eslint/eslintrc` missing from devDependencies)

### On `fix/whatsapp-credits`: WhatsApp credits & spend API (cut from `fix/redis`)

- [x] **`GET /whatsapp/account/:accountId/credits?days=7|30|90&tz=…&refresh=1`**: Meta's real per-message spend (`pricing_analytics`, Graph `GET /{WABA}`, DAILY by category / pricing type / country) for the period and the one before: spent with % change, charged vs free messages, average cost per message, spend by category (Marketing, Utility, Authentication, Service, …) and country, a daily chart in the viewer's zone, and the WABA's billing currency. One Meta call (at most a year, Meta's limit), cached in Redis 15 min; `refresh=1` asks Meta again. Meta down or access expired: a clear `meta.error`, the entries still come back. Accounts on a partner's credit line get counts without cost (`meta.costAvailable: false`)
- [x] **Balance left** (Meta has no balance API, it's only in Billing Hub): the workspace records top-ups and, any time, the balance shown in Billing Hub (`POST …/credits/entries { kind: "topup" | "balance", amount, at, note, currency }`, `DELETE …/credits/entries/:entryId`). Left = last Billing Hub balance (or 0) + top-ups after it − Meta's spend from that day; days left at the last 7 days' average; `status` ok / low (under 7 days) / empty / unknown. New collection `whatsapp_balance_entries`. View: `whatsapp.view` or `integrations.view`; change: `whatsapp.edit` or `integrations.edit`; the workspace must belong to the caller's organisation
- Tests: `npm run test:whatsapp-credits` (spend maths, periods, zones incl. UTC+14, balance anchors, low / empty / unknown)

### On `fix/facebook`: Facebook overview API (cut from `fix/whatsapp-credits`)

- [x] **`GET /integration/meta/:accountId/overview?period=7|30|90&tz=…`** for Settings › Facebook › Overview (Figma "Meta Overview"): connected Pages (active one, Lead Ads webhook on/off, linked Instagram, leads in the period), leads in the period vs the one before with % change and a daily series in the viewer's zone, the active Page's lead forms from Meta (active / total, leads per form in the period and Meta's all-time count), and the 5 newest leads. Leads are counted from our database (`source.name: "facebook"`, deleted ones left out); if Meta refuses the forms (missing `leads_retrieval`) the rest still loads with `forms.warning`. No tokens in the answer. View: `facebook.view` or `instagram.view`
- [x] Fixed: the Facebook Leads list's total was a guess ("one more if there's a next page"), so "N leads" was wrong past the first page; it is now the real count
- Tests: `npm run test:meta-overview` (change %, periods, zones, days, form merge); the service was also run against a local MongoDB (counts, other workspaces / sources / deleted left out, forms warning, leads total)
