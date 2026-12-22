# myself.md Cloud: staging

A separate Worker running the `cloud` branch, for app end-to-end tests (simulator builds) and for
measuring cost per active user. **Synthetic data only.** The owner approved it on 2026-12-22.

|           |                                                                                            |
| --------- | ------------------------------------------------------------------------------------------ |
| URL       | `https://myself-md-staging.costream.workers.dev`                                           |
| Issuer    | `https://myself-md-staging.costream.workers.dev/auth/realms/myselfmd`                      |
| App API   | `https://myself-md-staging.costream.workers.dev/v1` (resource for app sign-in)             |
| Sign-in   | Password login of the fictional test account only (`/auth/realms/myselfmd/reviewer-login`) |
| Purchases | `{"store":"test","product_id","reference","expires_at"}` (see below)                       |
| Config    | `wrangler.staging.jsonc`                                                                   |

## Isolation from production

- Its own Worker (`myself-md-staging`, workers.dev only: no route, no cron, no email binding),
  its own Durable Objects, D1 databases (`myself-md-staging-identity`, `-directory`, `-analytics`)
  and R2 buckets (`myself-md-staging-cloud`, `-cloud-eu` in the EU jurisdiction, `-exports`).
- Its own secrets, generated as new random values on first deploy into `.local/staging/`
  (ignored, mode 0600). No production secret is reused; Apple, Google and GitHub sign-in are not
  set up there (the Apple key is a throwaway so the identity server starts).
- `npm run verify:cloud-staging` (CI) fails if the staging config names any production database,
  bucket, route or origin, and checks that test purchases can never be accepted on `myself.md`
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

## Operating

- `npm run staging:deploy`: isolation check, dashboard build, deploy with the staging secrets,
  identity/directory/analytics schemas, app clients for the staging origin, the test account, then
  a smoke test (health, discovery, unauthenticated connect refused, sign-in page up).
- `npm run staging:smoke`: smoke test only.
- `npm run staging:e2e`: smoke, then the app and web flow over HTTPS as the test account: reviewer
  sign-in for the Health.md app client and the web dashboard, connect with a test purchase, upload,
  dedupe and `known`, Apps and storage, delete, web disconnect (`disconnected`), with per-step
  timings. It uses and deletes only the reserved day 2000-01-01; don't use that date for app tests.
- The test account is shared by every app session. Delete only your own synthetic dates or
  connections; deleting an app or everything affects the others.
- To wipe staging, delete its Worker, databases and buckets by name; production is unaffected.
