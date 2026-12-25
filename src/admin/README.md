# Kyra admin API (`src/admin/`)

Everything the **Kyra team's admin dashboard** (`kyra-admin-frontend`) calls lives here, under
`/api/admin/*`. Nothing in this folder is used by the client CRM. Client code is described in
[`src/README.md`](../README.md).

## Folder map

```
src/admin/
  admin.router.ts            mounts every module under /api/admin (auth open, the rest signed in)
  core/                      shared by all admin modules
    admin.config.ts          ADMIN_* env keys (secret, dashboard URL, allowed email domains, limits)
    admin-token.ts           admin session tokens (own secret + audience) and one-time links
    admin-auth.middleware.ts adminAuth (Bearer admin token) + requireAdminPermission(...)
    admin-permissions.ts     roles → permissions (SUPER_ADMIN, ADMIN, SUPPORT)
    admin-http.ts            route wrapper, zod input parsing, paging, shared field rules
    admin-audit.ts           audit(...) writes every change to the audit log
    admin-google.ts          checks the Google ID token from "Sign in with Google"
    admin-mail.ts            invite email (where and how to sign in)
    admin-rate-limit.ts      sign-in brute-force guard (Redis, fails open, 1.5 s timeout)
  models/
    admin-user.model.ts      Kyra team members (separate from client `users`)
    admin-audit-log.model.ts who changed what, before / after
  modules/<feature>/         admin-<feature>.routes.ts | .controller.ts | .service.ts | .dto.ts
    auth/                    Google or password sign-in (first Google sign-in accepts the invite), password reset, own profile, sign out everywhere
    team/                    invite Kyra members, roles, switch off
    clients/                 client companies: list, detail, edit company + owner, reset link
    plans/                   plan catalog (price, features, limits, public / private)
    addons/                  extra seats, message packs, one-time fees
    coupons/                 offers (discount codes)
    subscriptions/           calculator (quote) + set up / extend / status / custom terms per client
    invoices/                invoices (draft → issued → paid / void) + payments list
    dashboard/               overview numbers
    audit/                   audit log (read-only)
```

Shared with the client app (also used by the Razorpay webhook): `src/shared/billing/`
(calculator, invoice model, payment links, applying subscription terms).

## Sign-in and roles

- **Google, or email + password.** The dashboard's "Sign in with Google" button returns a Google ID
  token; `POST /api/admin/auth/google` checks it (`admin-google.ts`: signature, expiry, our client
  ID, verified email) and answers with an admin session. `POST /api/admin/auth/login` takes email +
  password (bcrypt; same "Email or password is incorrect." for every failure; `ADMIN_LOGIN_MAX_FAILURES`
  wrong tries per email per `ADMIN_LOGIN_WINDOW_SECONDS`).
- Passwords are optional per admin: add or change one from Profile (`POST /auth/password`; the
  current one is needed only to change it), or with `npm run admin:bootstrap -- --set-password`.
  Forgot password (`/auth/password/forgot` → email link `…/reset-password#token=`, one use,
  `ADMIN_RESET_TTL_MINUTES`) works for any active admin. Setting, changing or resetting a password
  signs out every other session. Outside production, when the email can't be sent, the forgot
  answer carries `devLink` so the flow can be tested.
- Being on the team is the permission; Google or the password only proves who is signing in. The email must be in
  `ADMIN_ALLOWED_EMAIL_DOMAINS` (default `kyraitsolutions.com`) **and** already be an admin.
- No public sign-up. The first super admin is created with `npm run admin:bootstrap` (dry run;
  add `--apply`), active straight away.
- Everyone else is added from **Team**. The invite email says where to sign in; their first Google
  sign-in (within `ADMIN_INVITE_TTL_HOURS`, default 7 days) makes them active.
- The first sign-in ties the admin to that Google account (`googleId`); a different Google account
  with the same email is refused.
- Admin tokens are signed with `ADMIN_JWT_SECRET`, not the client `JWT_SECRET`: a client token
  never opens `/api/admin`. A password change, role change, switch-off or "sign out everywhere" ends
  older sessions. A new member joins with Google first (an invited admin can't use a password).
- Local end-to-end check (`npm run test:admin-api`): `ADMIN_GOOGLE_TEST_MODE=e2e` lets the server
  accept `e2e:<email>:<googleId>` as a credential. It is ignored in production.

## Feature catalog and pricing pages

Features plans can include live in `planfeatures` (Billing › Features; `/features`). Each has an
UPPER_SNAKE key that never changes, a label, a group (Core, Messaging, Marketing, AI, Google, Meta,
Calling & telephony, Integrations), a status (live, coming soon, retired) and "show on pricing".
The 7 built-in features (`FEATURE` in `constants/subscription.constant.ts`) are inserted on start and
can't be deleted or retired.

**Adding a new integration (e.g. Google Analytics, Meta Ads, Exotel):**
1. Billing › Features › Add: key `GOOGLE_ANALYTICS`, group Google, status *Coming soon*.
2. Switch it on in the plans that should include it. Pricing pages show it as "Coming soon" right away,
   so it can be sold before it ships.
3. When the integration is built, add the key to `FEATURE` and guard its routes with
   `subscriptionService.checkFeature(organizationId, FEATURE.GOOGLE_ANALYTICS)`. Then set the
   feature to *Live*. (Until code checks a key, `enforced` is false: it changes what's listed only.)
4. Retire a feature to hide it from pricing and stop new plans using it; plans that have it keep it.

`GET /api/public/plans` (no sign-in, `shared/billing/services/public-plans.service.ts`) gives the plan
cards: active, public, non-trial plans by sort order then price, with `features` (included / coming
soon), `limits` in words, `highlights` (the plan's own bullets) and `yearlySavingPercent`. The CRM's
`GET /api/subscription/plans` adds the same `featureList` / `limitList`. A new plan shows up on the
website and in the CRM within a couple of minutes, with no code change.

## Free plans (test and complimentary accounts)

`PUT /clients/:id/subscription/complimentary` `{ kind: "test" | "complimentary", planId, until: date | null, reason }`
puts a client on a full plan for free: status `active`, `customPrice: 0`, `currentPeriodEnd` = `until`
or 2099-12-31, and `subscription.complimentary` records who gave it and why. Calling it again edits
the grant. `DELETE` ends it now (status `expired`). Paid terms (`applySubscriptionTerms`) clear it.
The clients list, summary and dashboard count these as `complimentary`, never `active`, and MRR skips them.

## Bulk client actions

`POST /clients/bulk` (pause, resume, end, delete, restore) and `POST /clients/announce` (email) work
on `{ ids }` or `{ all: true, filter }` (the list's search / status / plan), at most 500 clients.
Each client is handled on its own and comes back as done, skipped (with a reason) or failed.
`purge` erases a deleted client for good (`admin-clients-purge.service.ts`): every collection is
swept for its `organizationId` / `accountId` (so new collections are covered without code
changes), plus tracking links, integration secrets and role permissions that hang off those, S3
uploads, and members' logins when they belong to no other company. Invoices, payments, the audit
log and catalog collections are on a keep list. The worker does the same for clients deleted more
than `ADMIN_CLIENT_RETENTION_DAYS` (30) days ago.

Pause keeps the status it replaced (`statusBeforePause`) so resume can put it back; delete sets
`organizations.deletedAt` and pauses with `holdReason: "deleted"`, so restore only lifts that hold.

| Role | Can |
| --- | --- |
| SUPER_ADMIN | everything, including the team |
| ADMIN | clients, plans, subscriptions, invoices, audit log |
| SUPPORT | sees everything, edits client profiles; no billing changes |

## Selling a plan (Zoho / Razorpay style)

1. **Calculator** (`POST /admin/subscriptions/quote`): plan, monthly / yearly, number of periods,
   add-ons, an offer or a manual discount, a custom rate, GST (CGST+SGST in Uttar Pradesh, IGST
   elsewhere in India, none abroad; auto from the client's address).
2. **Set up** (`POST /admin/clients/:id/subscription`): same input plus
   - `activation: "on_payment"`: an invoice with a Razorpay payment link is emailed; the plan
     starts when it is paid (webhook `payment_link.paid`, or **Mark paid** for a bank transfer).
   - `activation: "now"`: the plan starts at once (trusted client, paid offline, complimentary).
3. Custom deals stay on the client's subscription (`customPrice`, add-ons, `limitOverrides`,
   `featureOverrides`) and the client app enforces them (`withSubscriptionOverrides`).

Invoices get a number only when issued (`KYRA/26-27/0001`, per financial year), so drafts never
leave gaps. Sent invoices can't change amounts: cancel (void) and issue a new one.

## Tests

- `npm run test:billing`: calculator, GST, overrides (no DB).
- `npm run test:admin-api`: the whole API end to end against a running server and a **local**
  database (it wipes it; refuses anything but `mongodb://127.0.0.1` / `localhost`). See the
  header of `src/scripts/test/admin-api.check.ts`.
