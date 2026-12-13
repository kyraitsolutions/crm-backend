# Notes for Claude (and any AI assistant) working in crm-backend

## Deploys
- When anyone mentions deploying, releasing, going live, merging to `main` or pushing for DevOps,
  **first read `DEPLOY.md`** and list, in plain words, every open item in its section 2 (env keys,
  one-off scripts with their dry run, DNS / console steps) before doing anything else. Remind them
  the backend deploys before the frontend (`../crm-frontend/DEPLOY.md`).
- When a change needs something at deploy time (a migration or one-off script, a new env key, a new
  permission, a deploy order, a DNS / console change), add it to `DEPLOY.md` section 2 in the same
  commit, and the env key to `.env.example`.
- Never run a script with `--apply`, or `seed:plans`, against a production database yourself.

## Where work stands
- `README.md` › "Status tracker" and "Work plan" say what is done and what comes next. Read them at
  the start of a task and update them when work completes.
- Work happens on stacked `fix/<area>` branches (each cut from the previous one); never push to `main`.
- Login and existing API shapes serve live users: don't break them.
