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
    admin-mail.ts            invite and password-reset emails
    admin-rate-limit.ts      sign-in brute-force guard (Redis, fails open, 1.5 s timeout)
  models/
    admin-user.model.ts      Kyra team members (separate from client `users`)
    admin-audit-log.model.ts who changed what, before / after
  modules/<feature>/         admin-<feature>.routes.ts | .controller.ts | .service.ts | .dto.ts
    auth/                    sign-in, invite accept, password forgot / reset / change, own profile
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

- No public sign-up. The first super admin is created with `npm run admin:bootstrap` (dry run;
  add `--apply`). It prints a one-time link where the password is chosen.
- Everyone else is invited from **Team** (only `ADMIN_ALLOWED_EMAIL_DOMAINS`, default
  `kyraitsolutions.com`). The invite email has a one-time link (72 h).
- Admin tokens are signed with `ADMIN_JWT_SECRET`, not the client `JWT_SECRET`: a client token
  never opens `/api/admin`. A password change, role change or switch-off ends older sessions.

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
