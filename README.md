# Kyra AI CRM — Backend API

Node.js + TypeScript, Express 5, MongoDB (Mongoose), Passport (local, Google, JWT), Bull/Redis queues and workers, WebSocket (`ws`), Zod, Winston, LangChain + Pinecone (AI agent).

- Detailed developer notes: [development.md](development.md) · API and architecture docs: [`docs/`](docs/)
- Frontend: `crm-frontend` · Designs: [Figma — Kyra AI CRM](https://www.figma.com/design/vD3WNMYeUAhM6aSMMz7Qxm/Untitled?node-id=0-1)

## Getting started

```bash
npm install
cp .env.example .env   # every variable is listed and grouped there
npm run dev            # API with watch (tsx)
npm run worker         # background workers
npm run build && npm start   # production
```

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
| `POST /api/auth/forgot-password` → `verify-otp` → `reset-password` | see controller | `201` |
| `POST /api/auth/login-otp/request` | `{ email }` | `200`, `result.doc = {}` (same reply whether or not the email exists) |
| `POST /api/auth/login-otp/verify` | `{ email, otp }` | `200`, `result.doc = { ...user, token }` (same as login) |

Wrong email or password returns `401 "Invalid credentials"`. The frontend reads `result.doc.token` and stores it as the auth cookie.

Error codes: register `400 INVALID_EMAIL | FIRST_NAME_REQUIRED | WEAK_PASSWORD | INVALID_PHONE`, `409 EMAIL_ALREADY_REGISTERED`, `429 REGISTER_RATE_LIMITED`; login `429 LOGIN_RATE_LIMITED`; OTP `401 OTP_INVALID`, `400 OTP_EXPIRED | OTP_TOO_MANY_ATTEMPTS`, `429 OTP_RATE_LIMITED`.

Emails: new accounts are stored lowercase. Lookup tries the exact email first, then lowercase, so existing mixed-case accounts keep working and nobody is locked out.

### Limits (all env-configurable, see `.env.example`)

| What | Default | Env |
| --- | --- | --- |
| Wrong guesses per sign-in/reset code | 5 (then the code is burned) | `MAX_ATTEMPTS` |
| Code lifetime | 600 s | `OTP_TTL_SECONDS` |
| Code sends per email | 5 per 15 min | `OTP_MAX_SENDS`, `OTP_SEND_WINDOW_SECONDS` |
| Failed password sign-ins per email | 10 per 15 min, then `429` | `LOGIN_MAX_FAILURES`, `LOGIN_FAILURE_WINDOW_SECONDS` |
| Sign-ups per IP | 10 per hour | `REGISTER_MAX_PER_HOUR` |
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

### Next / known issues

- [ ] **Your `.env`:** `DATABASE_URL` ends in `/KyraCRM/kyra_prod`. Mongo names can't contain `/`, so every query fails. It also looks like **production** data. Point local dev at a dev database, e.g. `/kyra_dev`
- [ ] `CreateUserDto` ignores the `role` the service passes (it only copies `roleId`), so new users never get the ADMIN role id on the user doc. Behaviour is unchanged by this branch; decide whether anything reads it before fixing
- [ ] `forgot-password` says "This email is not registered", which lets anyone check whether an email has an account. Product decision: keep or return the same reply either way (like OTP)
- [ ] Phone/SMS OTP: needs Twilio keys + the plan above
- [ ] Backend doesn't send `ACCOUNT_LOCKED` / `EMAIL_NOT_VERIFIED` yet (frontend is ready)
- [ ] Mongoose warns about duplicate schema indexes on boot (several models); harmless, clean up per module
- [ ] Inputs still validated by hand in DTOs; move auth DTOs to Zod like other modules
- [ ] `drizzle-kit` scripts in `package.json` have no config (the app is Mongo-only through `repositories/`); remove or wire up
- [ ] `development.md` says Jest is present but `npm test` is not wired

## Work plan (one area per day, backend fixed alongside the UI)

| Day | Area | Backend focus |
| --- | --- | --- |
| 1 (done) | Login + registration | env, auth security, limits, speed of `authenticate` |
| 2 | Sidebar + Settings | `GET /auth/me` payload size, settings/profile endpoints, phone in profile, cache org/permissions per request |
| next | One module per day (Leads, Inbox, Campaigns, …) | audit that module's routes for N+1 queries, missing indexes, unbounded lists (add pagination), and secrets in logs |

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
