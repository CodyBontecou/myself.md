# Family beta: production runbook

The family beta puts myself.md Cloud on production for the owner's family: Health.md first, Whereday
and screentime.md about a week later (owner, 2026-12-24). It ships the frozen `cloud` commit
**b71c642** as a full deploy. Isolation's full suite passed on it on staging (143/143, version
4ee14fb9, 2026-12-24).

Every step runs `scripts/beta-release.js <step> --target production`. A step that writes does
nothing without `--yes`: run it once without, read what it would do, then with `--yes`. Each step
appends a receipt (time, result, no secret values) to `.local/beta-release/production/receipts.json`.

**Owner** marks a step only the owner can do (Cloudflare account, production data, a secret to keep).
The owner pre-approved running this runbook once it is merged; it **stops at the first failure and
rolls back** (step R), then runs the production check.

## Before (no production change)

1. **Check out the frozen build.** `git checkout b71c642` in a clean worktree, `npm ci`. The release
   scripts come from this branch: `git checkout <runbook merge> -- scripts/beta-release.js
scripts/beta-live-accepted.json scripts/beta-allow.js scripts/verify-production.js`.
   `preflight --commit b71c642` refuses if `worker/`, `core/`, `server/`, `dashboard/` or
   `wrangler.jsonc` differ from the frozen commit.
2. **Owner: sign in to wrangler** on the account that owns `myself-md` (`npx wrangler whoami`).

## Release

| #   | Step                                   | Owner | What it does                                                                                                                                                                                                                                                                                                                                                                   | Rehearsed |
| --- | -------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| 1   | `preflight --commit b71c642`           |       | Reads only. The frozen code is checked out; wrangler is signed in; production runs **8d528aa1** (the 2026-11-11 scoped release this was checked against), else **stop**; saves the live version for step R; counts `cloud_accounts` (no store sweep is needed: production has no Cloud store yet) and `family_members` (must be 0: the consent-gate backfill is then a no-op). | 5.1 s     |
| 2   | `live-diff`                            |       | Reads only. Every sentence, path and asset of the live bundle must be in the frozen build, except the 22 sentences the owner accepted (`scripts/beta-live-accepted.json`; ported back during the beta). Anything else: **stop and tell the coordinator**.                                                                                                                      | 3.8 s     |
| 3   | `resources --yes`                      | Owner | Creates `myself-md-identity-eu` (D1, EU jurisdiction), `myself-md-cloud` and `myself-md-cloud-eu` (R2, EU jurisdiction) if missing, and writes the deploy config (`wrangler.jsonc` plus `IDENTITY_EU`) to `.local/beta-release/production/wrangler.json`.                                                                                                                      | 12.3 s    |
| 4   | `schema --yes`                         | Owner | `worker/directory.sql` on `myself-md-directory` (Cloud, family and sharing tables, **`consent_gates`**, `beta_accounts`; all `IF NOT EXISTS`); `worker/identity-people.sql` on the EU database; the `/v1` resource and the **Health.md app client only** on `myself-md-identity` (owner, 2026-12-24: not the whole `cloud-app-clients.sql`; Whereday's comes with Whereday).   | 7.3 s     |
| 5   | `secrets`                              | Owner | Lists secret names. Only `CLOUD_MASTER_KEY` may be missing; it is generated into `.local/beta-release/production/new-secrets.json` (0600). **Owner: copy it to the password manager now.** It wraps every person's data key: never regenerate it. No Stripe keys (no child needs consent in the beta), no Claude key (in-app Claude is off), no insights queue.                | 0.9 s     |
| 6   | `copy --yes`                           | Owner | Copies every person's sign-in rows into the EU database (`INSERT OR IGNORE`; identity-eu-plan.md step 2).                                                                                                                                                                                                                                                                      | 11.3 s    |
| 7   | `deploy --yes`                         | Owner | Builds the dashboard and deploys the frozen build with the new secret (secrets are additive). Adds the `CloudStore` Durable Object (migration `v4-cloud-store`). Records the version.                                                                                                                                                                                          | 13.8 s    |
| 8   | `copy --yes`                           | Owner | Copies rows the old version wrote during the deploy.                                                                                                                                                                                                                                                                                                                           | 9.2 s     |
| 9   | `smoke`                                |       | Signed out only, writes nothing: waits for ten answers in a row from the new version, then health, sign-in discovery, connect and a Cloud route refused (401, error shape), the store sweep off (404), Health.md can start a sign-in. Fails if any sign-in row was added.                                                                                                      | 19.1 s    |
| 10  | `npm run verify:production`            |       | Isolation's read-only check (from `cloud` after its app-client fix, `--config .local/beta-release/production/wrangler.json`): settings, bindings, secrets present, test switches off.                                                                                                                                                                                          | 2 s       |
| 11  | `scrub --yes`                          | Owner | Reduces the global sign-in rows to id-only stand-ins (identity-eu-plan.md step 4). Refuses unless every user and session is in the EU database. After this, rollback (R) restores people first.                                                                                                                                                                                | 8.1 s     |
| 12  | Add the owner to the beta              | Owner | Sign in on myself.md, create the family (that creates the Cloud account), take the account id from the download (`account/account.json`), then `node scripts/beta-allow.js add <account id>`. Family members are covered once they join the family; nobody else is added.                                                                                                      | —         |
| 13  | Bind `IDENTITY_EU` in `wrangler.jsonc` |       | A follow-up PR into `cloud` with the EU database id, so the repository config matches production.                                                                                                                                                                                                                                                                              | —         |

Steps 1 to 11 take about **92 s** of commands in the rehearsal (plus reading each `--yes` preview).

## R. Rollback (any failure from step 7 on)

`rollback --yes`: restores people into the global sign-in database (row updates, never replace,
so no cascade fires), then redeploys the saved live bundle as a new version with a stub
`CloudStore` that answers 503. `wrangler rollback` can't be used: Cloudflare refuses a version from
before the `v4-cloud-store` migration ("cannot be deployed because it has a resource that was
modified"). Cloud data, if any, stays in its stores for a later attempt. Rehearsed: 15.7 s; the old
version then served (connect 404 as before) and a second forward deploy passed every check.

Failures before step 7 changed nothing anyone uses: fix, then run the step again. Every step is
idempotent.

## Rehearsal (2026-12-24)

`--target rehearsal --name myself-md-rehearsal-b`: a throwaway Worker with its own D1 databases and
R2 buckets, set up from production's live bundle and config (the 2026-11-11 release, renamed) and
three fictional people, then taken through steps 1–11, R, 7, 9 and 11 again, and torn down
(`teardown`). Production and staging weren't touched. `rehearsal-setup` took 52 s.

What the rehearsal can't prove: real Apple, Google and GitHub sign-in, App Store receipts (the beta
uses the allowlist, app-api.md "Family beta"), email, the cron, the custom domain, and production's
real row counts (copy time grows with them).

## After

- Port the 22 accepted sentences into `cloud` (purchase-privacy lines first), as a PR isolation
  reviews.
- A week later, Whereday: its app client and destination flag (web), and its own runbook entry.
