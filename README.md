# Kyra AI CRM — Backend API

Node.js + TypeScript, Express 5, MongoDB (Mongoose), Passport (local, Google, JWT), Bull/Redis queues and workers, WebSocket (`ws`), Zod, Winston, LangChain + Pinecone (AI agent).

- Detailed developer notes: [development.md](development.md) · API and architecture docs: [`docs/`](docs/)
- Frontend: `crm-frontend` · Designs: [Figma — Kyra AI CRM](https://www.figma.com/design/vD3WNMYeUAhM6aSMMz7Qxm/Untitled?node-id=0-1)

## Getting started

```bash
npm install
# .env at the repo root (git-ignored). Required: PORT, DATABASE_URL, JWT_SECRET, JWT_EXPIRES_IN
# Google OAuth: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_CALLBACK_URL, FRONT_END_CALLBACK_URL
npm run dev            # API with watch (tsx)
npm run worker         # background workers
npm run build && npm start   # production
```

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
| `POST /api/auth/login` | `{ email, password }` | `200`, `result.doc = { ...user, token }` |
| `GET /api/auth/google` → `/api/auth/google/callback` | – | redirects to `FRONT_END_CALLBACK_URL` with the token |
| `GET /api/auth/me?includes=organization,permissions` | Bearer token | `result.doc = user` |
| `POST /api/auth/forgot-password` → `verify-otp` → `reset-password` | see controller | `201` |

Wrong email or password returns `401 "Invalid credentials"`. The frontend reads `result.doc.token` and stores it as the auth cookie.

## Status tracker

### Done

- Auth (local, Google, JWT), RBAC, organizations and accounts, teams, leads, contacts and import, live chat and WhatsApp, email marketing, chatbots and chatflows, AI agent, notifications, subscriptions and payments (see git history and `docs/`)

### In progress (branch `fix/login`)

- [x] Login contract documented and covered by frontend tests (`crm-frontend/src/pages/Auth/Login/__tests__`)
- No backend code changed on this branch so far

### Next / known issues (login-related, need a decision before changing)

- [ ] **Security:** `UserRepository.findByEmail` does `console.log("User found by email:", user)`, which writes the full user record (including the password hash) to the logs on every login. Remove it.
- [ ] Email lookup is case-sensitive (`findOne({ email })`, and the model has no `lowercase: true`). `Priya@x.com` and `priya@x.com` are different accounts today. Fix with a collation/case-insensitive lookup, plus a migration check for duplicate emails, **before** normalising, so no existing user is locked out.
- [ ] No rate limiting on `POST /auth/login`
- [ ] `LoginDto` does not validate with Zod like other inputs do
- [ ] `development.md` says Jest is present but `npm test` is not wired (the `*.check.ts` scripts are used instead)

## Package audit (Dec 2026)

| Package | Status | Note |
| --- | --- | --- |
| `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities` | **Unused** | Frontend libraries; remove from the backend |
| `@langchain/openai`, `@langchain/pinecone` | **Unused** | The code uses `@pinecone-database/pinecone` directly |
| `mammoth`, `unpdf`, `jsdom`, `jest` | **Unused** | No imports and no test runner wired |
| `pdf-parse` | Used indirectly | Needed by LangChain `PDFLoader`; keep |
| `tsx`, `concurrently`, `cross-env` | Used by npm scripts | Move to `devDependencies` |
| `@types/*` (8 packages) | Wrong section | Move to `devDependencies` |
