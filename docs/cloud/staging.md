# myself.md Cloud: staging

A separate Worker running the `cloud` branch, for app end-to-end tests (simulator builds) and for
measuring cost per active user. **Synthetic data only.** The owner approved it on 2026-12-22.

|             |                                                                                               |
| ----------- | --------------------------------------------------------------------------------------------- |
| URL         | `https://myself-md-staging.costream.workers.dev`                                              |
| Issuer      | `https://myself-md-staging.costream.workers.dev/auth/realms/myselfmd`                         |
| App API     | `https://myself-md-staging.costream.workers.dev/v1` (resource for app sign-in)                |
| Second host | `https://staging-cloud.healthmd.app` (Health.md brand; issuer `…/auth/realms/myselfmd` on it) |
| Sign-in     | Password login of the fictional test account only (`/auth/realms/myselfmd/reviewer-login`)    |
| Purchases   | `{"store":"test","product_id","reference","expires_at"}` (see below)                          |
| Config      | `wrangler.staging.jsonc`                                                                      |

## Isolation from production

- Its own Worker (`myself-md-staging`: workers.dev plus one custom domain for its second host,
  `staging-cloud.healthmd.app`, approved by the owner on 2026-12-25; no cron, no email binding),
  its own Durable Objects, D1 databases (`myself-md-staging-identity`, `-directory`, `-analytics`,
  and in the EU jurisdiction `-sharing-eu`, bound as `SHARING_DIRECTORY`, and `-identity-eu`, bound
  as `IDENTITY_EU` for names, emails, sign-in accounts and sessions; deploy checks both
  jurisdictions) and R2 buckets (`myself-md-staging-cloud`, `-cloud-eu` in the EU jurisdiction, `-exports`).
- Its own secrets, generated as new random values on first deploy into `.local/staging/`
  (ignored, mode 0600). No production secret is reused; Apple, Google and GitHub sign-in are not
  set up there (the Apple key is a throwaway so the identity server starts).
- `npm run verify:cloud-staging` (CI) fails if the staging config names any production database,
  bucket or origin, or has a route that is a production host, isn't a custom domain or isn't one
  of its `HOSTS` (and if a `HOSTS` entry has no route). The rule is "no production host", not
  "workers.dev only"; and checks that test purchases can never be accepted on `myself.md`
  (refused whatever `CLOUD_TEST_PURCHASES` or `ALLOW_HTTP_DEV` say, even as an alias).

## Pointing an app at staging

Use the staging URL as the server in a Debug build. Issuer, resource and redirect URIs follow the
same rules as production ([app-api.md](app-api.md)); the app clients are registered on staging.

1. Connect opens the sign-in page. Choose **Reviewer sign-in** (or open `<issuer>/reviewer-login`
   with the same query) and sign in with the test account. The owner and the app sessions get the
   credentials from the ingest workstream; they are not committed.
2. Send a test purchase in `POST /v1/connections`:
   `{"store":"test","product_id":"<one of the app's product ids in core/cloud-apps.js>","reference":"<any>","expires_at":null}`.
   Real App Store / Play receipts are not verified on staging.
3. Upload only synthetic data: fixture exports or a simulator's sample data, never a person's.

Stripe (guardian card check): `.local/staging/secrets.json` may hold `STRIPE_SECRET_KEY` and
`STRIPE_WEBHOOK_SECRET` in **test mode only**; deploys keep them, and `staging:deploy` refuses a key
that doesn't start with `sk_test_`.

Claude (insights and Ask your data): the same file may hold `ANTHROPIC_API_KEY`, a key for staging
only. It is unused: both features are deferred and off (`IN_APP_AGENT_ENABLED`,
[agents.md](agents.md)). With that set and `MODEL_STAND_IN` removed from `wrangler.staging.jsonc`,
staging would send its synthetic data to Anthropic and each run would cost money.

## Operating

- **Load and volume tests run on the Macs, not here** (owner decision, 25 December 2026). Durable
  Objects bill every SQLite row written: a year of dense synthetic data (365 days of 10,000 samples)
  writes about 7.3 million rows to upload and delete, about $7, and repeating it cost about $50 on
  24 December. `npm run measure:delete` times deletes in local workerd and prints the rows a run
  would have billed. Use staging for what only Cloudflare can show (limits, R2, network), with the
  smallest data that shows it.
- `npm run staging:deploy`: isolation check, dashboard build, the insights queue if missing, people
  copied to the EU sign-in database, deploy with the staging secrets, people copied again and the
  global sign-in rows scrubbed to id-only stand-ins (docs/cloud/identity-eu-plan.md),
  identity/directory/analytics schemas, app clients for the staging origin, the test account, then
  a smoke test (health, discovery, unauthenticated connect refused, sign-in page up).
- `npm run staging:smoke`: smoke test only.
- `npm run staging:e2e`: smoke on every host, then on each host in turn (workers.dev, then
  `staging-cloud.healthmd.app`) the app and web flow over HTTPS as the test account: reviewer
  sign-in for the Health.md app client and the web dashboard, connect with a test purchase, upload,
  dedupe and `known`, Apps and storage, delete, web disconnect (`disconnected`), with per-step
  timings. It also uploads a screentime.md evening and next morning and reads `screentime.late_phone_minutes` from `/api/cloud/series`. It uses and deletes only the reserved days 1999-12-31 and 2000-01-01; don't use those dates for app tests. On the Health.md host, screentime.md's sign-in must be refused (its client stays on the first host) and the web app must carry the Health.md mark.
- `npm run verify:staging-two-host` (CI, about 10 s): the same staging:e2e on both hosts against the
  staging config in local workerd (127.0.0.1 and localhost), so it runs without a deploy.
- The test account is shared by every app session. Delete only your own synthetic dates or
  connections; deleting an app or everything affects the others.
- To wipe staging, delete its Worker, databases and buckets by name; production is unaffected.
- After a wipe, the identity database is empty: send one
  `GET <origin>/auth/realms/myselfmd/protocol/openid-connect/certs` before concurrent sign-ins, so
  only one first signing key is made (hosts.md, "A fresh database's first signing key"). A second
  staging host in `HOSTS` gets its sign-in rows on deploy (`server/host-clients.js`).

## The second host: owner steps

`staging-cloud.healthmd.app` is a Workers custom domain in `wrangler.staging.jsonc`. On the next
`npm run staging:deploy`, wrangler creates its DNS record and certificate, which needs:

1. The `healthmd.app` zone in the same Cloudflare account as the staging Worker
   (`e4265f322e6380ee832b83ad45e3e8c0`), and no existing DNS record named `staging-cloud`.
2. The deploy token allowed to edit Workers routes and DNS on that zone (`wrangler login` as the
   owner has it).
3. The zone's Configuration Rule that keeps Web Analytics off it
   (`deploy/cloudflare/analytics-exclusions-healthmd.json`, hosts.md).
4. Apple, Google and GitHub sign-in stay off on staging, so no provider console change is needed.

Then deploy (`npm run staging:deploy`), and `npm run staging:e2e` checks both hosts.

## Synthetic testers (isolation tests)

Twelve more synthetic accounts, `tester-1` … `tester-12`, sign in at `/reviewer-login` through
the real OAuth flow (app clients, dashboard, dynamically registered MCP clients). They have their
own password, separate from the reviewer's. `staging.js deploy` keeps it in the staging secrets
and writes it, with the login URL, to `~/.config/myself-md-staging/synthetic.json` (0600). Read it
from there and never print or commit it.

- **Created on first sign-in:** each sign-in after an account deletion creates a new user with a
  new id, so a test run can delete all twelve and the next run starts empty, without D1 access.
- **Region:** testers 10, 11 and 12 are EU accounts, whichever route creates their Cloud account
  (connect or sharing). The others are US.
- **Gate:** `SYNTHETIC_LOGIN_ENABLED=1` plus a `SYNTHETIC_PASSWORD` of at least 24 characters.
  It's refused when myself.md is the public URL, an alias or the issuer (`syntheticLoginAllowed`,
  checked in `verify:cloud-staging`). Production config has no such flag. Better Auth sign-up and
  social linking stay refused for these users, and their tokens are refused once the gate is off.
- **Rate limit:** Better Auth's per-IP sign-in limit is 600 a minute on staging (`SIGN_IN_RATE_LIMIT`), because every test session on the dev host shares one IP; The OAuth endpoints' own limits (token 20, authorize 30, register 5 a minute by default) and Better Auth's sign-in burst rule (3 per 10 s) are raised by the same factor (10×). myself.md keeps 60 a minute and the OAuth defaults, and ignores the variable. Retry on `429` after the minute passes.
- `node scripts/staging.js testers` checks the path with tester-12:
  - a wrong password is refused, and the account lands in the EU;
  - **EU placement:** an uploaded day and its export zip are read straight from the staging
    buckets with wrangler. They're in the EU-jurisdiction bucket (`myself-md-staging-cloud-eu`)
    and not in the US one;
  - deleting the account removes the file from the EU bucket, and signing in again gives an
    empty account.

  It uses tester-12, so tell the isolation session before running it. The Durable Object's
  jurisdiction can't be read from outside. It comes from `storeIn` (`worker/cloud/accounts.js`),
  which uses `CLOUD_STORES.jurisdiction('eu')` for EU accounts outside local fixtures.
