# Where the code is (`src/`)

This one server answers two different apps. Look at the URL to know which side you are in:

| URL | Who calls it | Code |
| --- | --- | --- |
| `/api/admin/*` | **Kyra admin dashboard** (Kyra team only, `kyra-admin-frontend`) | `src/admin/` (see [its README](admin/README.md)) |
| every other `/api/*` | **Client CRM** (the product customers use, `crm-frontend`, the mobile app, the website widget) | the folders below |

## Admin API: `src/admin/`

Its own sign-in, users (`AdminUser`), permissions and audit log. Nothing outside `src/admin/`
imports from it, except `routes/index.ts`, which mounts it at `/api/admin`.

## Shared by both: `src/shared/`

Code that both sides need, so neither copies the other.

- `shared/billing/`: the subscription calculator, invoices, add-ons, offers, Razorpay payment
  links, applying a plan's terms to a client. The admin dashboard sells and invoices; the client
  app enforces the limits and the Razorpay webhook marks invoices paid.
- `shared/email/`: the branded email frame.

## Client CRM API: the rest of `src/`

| Folder | What |
| --- | --- |
| `routes/` | URL → controller, mounted in `routes/index.ts` |
| `controllers/`, `services/`, `repositories/`, `dtos/`, `models/` | the original layered modules (leads, contacts, chatbots, subscription checkout, …) |
| `modules/` | newer self-contained client modules (whatsapp, meta, google, careers, contacts import, notifications, webhooks, ai-agent, integrations) |
| `middleware/` | client sign-in (`AuthMiddleware`), permissions, subscription checks, error handler |
| `config/`, `constants/`, `enums/`, `types/`, `utils/`, `providers/`, `queue/`, `workers/`, `templates/`, `views/` | shared plumbing |
| `scripts/` | one-off scripts (`migrate/`, `seed/`, `admin/`) and tests (`test/`) |

> The client folders still sit directly in `src/`. Moving them under `src/client/` is planned
> once the open `fix/*` branches are merged to `main` (moving them now would make every open
> branch conflict).
