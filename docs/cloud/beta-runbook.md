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

| #   | Step                                   | Owner | What it does                                                                                                                                                                                                                                                                                                                                                                                           | Rehearsed |
| --- | -------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| 1   | `preflight --commit b71c642`           |       | Reads only. The frozen code is checked out; wrangler is signed in; production runs **8998c751** (the 2026-11-14 deploy; its code was downloaded read-only and checked by step 2), else **stop**; saves the live version for step R; counts `cloud_accounts` (no store sweep is needed: production has no Cloud store yet) and `family_members` (must be 0: the consent-gate backfill is then a no-op). | 5.1 s     |
| 2   | `live-diff`                            |       | Reads only. Every sentence, path and asset of the live bundle must be in the frozen build, except the 22 sentences the owner accepted (`scripts/beta-live-accepted.json`; ported back during the beta). Anything else: **stop and tell the coordinator**.                                                                                                                                              | 3.8 s     |
| 3   | `resources --yes`                      | Owner | Creates `myself-md-identity-eu` (D1, EU jurisdiction), `myself-md-cloud` and `myself-md-cloud-eu` (R2, EU jurisdiction) if missing, and writes the deploy config (`wrangler.jsonc` plus `IDENTITY_EU`) to `.local/beta-release/production/wrangler.json`.                                                                                                                                              | 12.3 s    |
| 4   | `schema --yes`                         | Owner | `worker/directory.sql` on `myself-md-directory` (Cloud, family and sharing tables, **`consent_gates`**, `beta_accounts`, `cloud_access_ended`; all `IF NOT EXISTS`); `worker/identity-people.sql` on the EU database; the `/v1` resource and the **Health.md app client only** on `myself-md-identity` (owner, 2026-12-24: not the whole `cloud-app-clients.sql`; Whereday's comes with Whereday).     | 7.3 s     |
| 5   | `secrets`                              | Owner | Lists secret names. Only `CLOUD_MASTER_KEY` may be missing; it is generated into `.local/beta-release/production/new-secrets.json` (0600). **Owner: copy it to the password manager now.** It wraps every person's data key: never regenerate it. No Stripe keys (no child needs consent in the beta), no Claude key (in-app Claude is off), no insights queue.                                        | 0.9 s     |
| 6   | `copy --yes`                           | Owner | Copies every person's sign-in rows into the EU database (`INSERT OR IGNORE`; identity-eu-plan.md step 2).                                                                                                                                                                                                                                                                                              | 11.3 s    |
| 7   | `deploy --yes`                         | Owner | Builds the dashboard and deploys the frozen build with the new secret (secrets are additive). Adds the `CloudStore` Durable Object (migration `v4-cloud-store`). Records the version.                                                                                                                                                                                                                  | 13.8 s    |
| 8   | `copy --yes`                           | Owner | Copies rows the old version wrote during the deploy.                                                                                                                                                                                                                                                                                                                                                   | 9.2 s     |
| 9   | `smoke`                                |       | Signed out only, writes nothing: waits for ten answers in a row from the new version, then health, sign-in discovery, connect and a Cloud route refused (401, error shape), the store sweep off (404), Health.md can start a sign-in. Fails if any sign-in row was added.                                                                                                                              | 19.1 s    |
| 10  | `npm run verify:production`            |       | Isolation's read-only check (from `cloud` after its app-client fix, `--config .local/beta-release/production/wrangler.json`): settings, bindings, secrets present, test switches off.                                                                                                                                                                                                                  | 2 s       |
| 11  | `scrub --yes`                          | Owner | Reduces the global sign-in rows to id-only stand-ins (identity-eu-plan.md step 4). Refuses unless every user and session is in the EU database. After this, rollback (R) restores people first.                                                                                                                                                                                                        | 8.1 s     |
| 12  | Add the owner to the beta              | Owner | Sign in on myself.md, create the family (that creates the Cloud account), take the account id from the download (`account/account.json`), then `node scripts/beta-allow.js add <account id>`. Family members are covered once they join the family; nobody else is added.                                                                                                                              | —         |
| 13  | Bind `IDENTITY_EU` in `wrangler.jsonc` |       | A follow-up PR into `cloud` with the EU database id, so the repository config matches production.                                                                                                                                                                                                                                                                                                      | —         |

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

A rehearsal starts with an empty identity database, so its first signing key is made by whichever
request needs one first. Send one `GET <origin>/auth/realms/myselfmd/protocol/openid-connect/certs`
before any concurrent sign-in or key-set comparison: two concurrent first requests can each make a
key (hosts.md, "A fresh database's first signing key").

## Production run (2026-12-25 UTC)

Preflight first stopped: production ran 8998c751 (a 2026-11-14 deploy), not the 8d528aa1 the runbook
was checked against. Its code was downloaded read-only (`GET /workers/scripts/myself-md/content/v2?version=`)
to `.local/beta-release/production/live-8998c751/index.js`, the default `--live-bundle` since. live-diff
against it found nothing beyond the 22 accepted sentences (2,036 sentences, 194 paths). Its static
assets can't be downloaded: a rollback would serve the 2026-11-11 ones.

| #   | Step              | Result                                                               | Time   |
| --- | ----------------- | -------------------------------------------------------------------- | ------ |
| 1   | preflight         | live 8998c751; 0 Cloud accounts, 0 family members                    | 4.0 s  |
| 2   | live-diff         | nothing beyond the accepted 22                                       | 4.4 s  |
| 3   | resources         | EU people database 37778640…, both Cloud buckets                     | 11.4 s |
| 4   | schema            | `consent_gates`, `beta_accounts`; healthmd-phone the only app client | 8.0 s  |
| 5   | secrets           | `CLOUD_MASTER_KEY` generated, never printed                          | 0.9 s  |
| 6   | copy              | 12 people, 15 sign-ins, 40 sessions                                  | 11.6 s |
| 7   | deploy            | version 3ef2aa3a                                                     | 15.0 s |
| 8   | copy              | no change                                                            | 8.6 s  |
| 9   | smoke             | new version everywhere in 1.3 s; no rows left                        | 17.6 s |
| 10  | verify:production | 14/14 (again after step 11)                                          | 4.8 s  |
| 11  | scrub             | 12 global rows to stand-ins                                          | 8.2 s  |

## Apps release: sign-in fixes, Whereday and screentime.md

The owner brought Whereday and screentime.md forward (2026-12-25) and pre-approved one production
release under the same gates: the sign-in fixes (#224), the site restyle (#227), the `IDENTITY_EU`
binding (#229), and both apps (their app clients and their `destinationReady` flags in
`dashboard/cloud/destinations.js`). It ships a frozen `cloud` commit once isolation's full suite
passes on it on staging. Each step is `node scripts/beta-release.js <step> --target production
--release apps`, previewed without `--yes` first.

Production now runs a commit exactly: 3ef2aa3a was deployed from a clean checkout of 83e1d77,
whose shipped code is b71c642's. So the release is `git diff b71c642 <frozen>`, all merged and
reviewed PRs; live-diff (made for a production that matched no commit) doesn't apply. No secret
changes and no Durable Object migration, so no copy or scrub step, and `wrangler rollback` works.

| #   | Step                                                                     | Owner | What it does                                                                                                         | Rehearsed |
| --- | ------------------------------------------------------------------------ | ----- | -------------------------------------------------------------------------------------------------------------------- | --------- |
| A1  | `preflight --commit <frozen>`                                            |       | Reads only. The frozen code is checked out and clean; production runs **3ef2aa3a**, else **stop**; saves it for A-R. | 7.3 s     |
| A2  | `deploy --yes`                                                           | Owner | Builds the dashboard and deploys the frozen build (no secrets file). Records the version.                            | 12.8 s    |
| A3  | `smoke`                                                                  |       | The new version everywhere, sign-in still refused without a session, no sign-in rows left.                           | 18.6 s    |
| A4  | `verify:production --apps healthmd-phone`                                |       | Isolation's check, before the new apps exist.                                                                        | 2.1 s     |
| A5  | `schema --yes --apps whereday-phone,screentime-phone,screentime-desktop` | Owner | Registers the three app clients (and re-runs the `IF NOT EXISTS` schema, unchanged since b71c642).                   | 5.7 s     |
| A6  | `verify:production`                                                      |       | All four apps can start a sign-in (the default since this release).                                                  | 2.9 s     |

About **50 s** of commands. Stop at the first failure; from A2 on, run A-R, then
`verify:production --apps healthmd-phone`.

**A-R. Revert** `revert --yes --apps whereday-phone,screentime-phone,screentime-desktop`: takes the
three clients out with their grants and tokens (never Health.md), then `wrangler rollback` to the
version A1 saved (its code and assets). It closes sign-in for new devices only: a Whereday or
screentime.md device that already connected keeps its own connection and can go on uploading its
own data (the A1 version accepts these apps too). To stop one, disconnect it on Apps and storage. Rehearsed: 7.0 s, then 15/15 with Health.md only, then a
second forward deploy (10.3 s) and A5 (4.4 s) passed 15/15.

Rehearsal (2026-12-25, `myself-md-rehearsal-e`, torn down): set up like production today (the
2026-11-14 bundle, then the beta from 83e1d77: 14/14), then A1–A6, A-R, A2, A5, A6.

## Hosts release: cloud.healthmd.app

Health.md Cloud on its own host, on the same Worker (docs/cloud/hosts.md; owner: "keep going until
it's live", 2026-12-26). The frozen `cloud` commit's `wrangler.jsonc` names
`healthmd https://cloud.healthmd.app` in `HOSTS` and as a custom domain. Production runs
**9eb683a5** (the apps release, 25eec23). No Durable Object migration; the only new secrets are the
Health.md sign-in clients (`HEALTHMD_APPLE_AUTH_CLIENT_ID`, `HEALTHMD_GITHUB_AUTH_CLIENT_ID`,
`HEALTHMD_GITHUB_AUTH_CLIENT_SECRET`), from `.local/healthmd-provider-secrets.json` (0600, never
printed; `CLOUD_MASTER_KEY` is never in it or touched). Each step is
`node scripts/beta-release.js <step> --target production --release hosts`.

| #   | Step                                 | Owner | What it does                                                                                                                                                                   |
| --- | ------------------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| H1  | `preflight --commit <frozen>`        |       | Reads only. Production runs d5600959 (first hosts release, 2026-12-26), else stop; saves it for H-R.                                                                           |
| H2  | `schema --yes`                       | Owner | `directory.sql` and `identity-people.sql` (`IF NOT EXISTS`), the Health.md app client (`INSERT OR IGNORE`), and the sign-in rows for cloud.healthmd.app. Harmless to 9eb683a5. |
| H3  | `deploy --yes --secrets-file <file>` | Owner | Deploys the frozen build with the Health.md sign-in secrets (additive); creates the custom domain and its certificate.                                                         |
| H4  | `smoke`                              |       | Both hosts: the new version, sign-in refused without a session, Health.md's app client can start a sign-in on cloud.healthmd.app; no sign-in rows left.                        |
| H5  | `verify:production` on both hosts    |       | `--config .local/beta-release/production/wrangler.json`; on cloud.healthmd.app with `--base https://cloud.healthmd.app --apps healthmd-phone`.                                 |

**H-R. Revert** (any failure from H3 on): `revert --yes` rolls back to the version H1 saved and
takes the cloud.healthmd.app custom domain off (a rollback keeps custom domains; the old version
would answer that name as myself.md). The tables and sign-in rows from H2 stay; 9eb683a5 ignores
them. Domain removal was tried on staging's `staging-cloud.healthmd.app` (404 within 10 s, back with
`wrangler triggers deploy` in 6 s).

Rehearsal: `--target rehearsal --release hosts --name myself-md-rehearsal-h`: `hosts-base` (its own
databases and buckets, this build, HOSTS blanked), then H1–H4, `revert`, `smoke`, `teardown`.

## After

- Port the 22 accepted sentences into `cloud` (purchase-privacy lines first), as a PR isolation
  reviews.
