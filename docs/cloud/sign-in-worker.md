# Sign-in Worker

The sign-in server (`worker/identity.js`) also runs as its own Worker, `myself-md-auth`. It is placed
next to the identity databases: IDENTITY and DIRECTORY run in WEUR and IDENTITY_EU in EEUR, so the
Worker is placed at `aws:eu-central-1`. The main Worker `myself-md` sends `/auth/*` requests to it
through the `AUTH_SERVICE` service binding, including RFC 8414 discovery.

Owner approval: 2026-12-28 ("sure lets try that").

## Why

A sign-in step makes sequential database round trips. With the #277 cache, authorize makes about 6
and the token exchange about 11. From a US colo, each round trip to Europe takes about 130 ms. From
the placed Worker, each takes 10–50 ms, and the step pays one transatlantic hop through the binding.

Measured on a rehearsal (Miami, databases in WEUR and EEUR, synthetic reviewer, median of 6
reloads):

| Step                    | In the main Worker | In the sign-in Worker |
| ----------------------- | ------------------ | --------------------- |
| Silent sign-in redirect | 863 ms             | 582 ms                |
| Token exchange          | 1,532 ms           | 818 ms                |
| Reload to last data     | 4,998 ms           | 3,978 ms              |

## Shape

- **Entry and config:** `worker/sign-in-worker.js` is the entry. `wrangler.auth.jsonc` holds its own
  settings. Its variables are the main Worker's: `beta-release.js` merges them when it writes the
  deployed config.
- **Bindings:** IDENTITY, IDENTITY_EU and DIRECTORY only. No Cloud stores, buckets, queues or
  services.
- **Secrets:** the sign-in ones only (`secrets.required` in `wrangler.auth.jsonc`, plus the optional
  `HEALTHMD_*`). Never `CLOUD_MASTER_KEY`.
- **Reachability:** no route, `workers_dev` and preview URLs off. Only the binding reaches it. The
  original request goes on unchanged, `CF-Connecting-IP` included, so rate limits still key on the
  visitor.
- **Without the binding:** if `AUTH_SERVICE` isn't bound (staging, local tests), sign-in runs in the
  main Worker as before.
- **Fail closed:** if it is bound but can't be reached, sign-in answers 503. It never falls back to
  running in the main Worker.
- **Shared secret:** the main Worker still verifies the signed login query on `/login`, so both
  Workers need the same `IDENTITY_SECRET`.

## Secrets: owner steps

Most sign-in secrets exist only in Cloudflare and can't be read back. The owner puts each one on
`myself-md-auth`, with the same value the main Worker has:

```sh
for name in IDENTITY_SECRET GOOGLE_AUTH_CLIENT_ID GOOGLE_AUTH_CLIENT_SECRET \
  GITHUB_AUTH_CLIENT_ID GITHUB_AUTH_CLIENT_SECRET APPLE_AUTH_CLIENT_ID APPLE_AUTH_TEAM_ID \
  APPLE_AUTH_KEY_ID APPLE_AUTH_PRIVATE_KEY APPLE_IAP_BUNDLE_ID; do
  npx wrangler secret put "$name" --name myself-md-auth   # paste the value when asked
done
```

`HEALTHMD_*` come from `.local/healthmd-provider-secrets.json` with each deploy.

## Release

The steps use `node scripts/beta-release.js <step> --target production --release hosts`:

1. Before the release that binds it: `auth-base --yes`. It deploys `myself-md-auth` unbound and
   without the required secrets, so the owner can put them.
2. `preflight` stops until every required secret name is on `myself-md-auth` (names only) and saves
   its live version.
3. `deploy` puts up the sign-in Worker first, then the main Worker with the binding. The receipt
   records both versions and both rollback targets.
4. `smoke` and `verify:production` follow, with
   `--auth-config .local/beta-release/production/wrangler.auth.json`. The latter checks the binding,
   the placement, that workers.dev is off, and the sign-in Worker's databases and secrets.
5. Rollback: `wrangler rollback <saved main version>`, so the old version no longer binds it. Then
   roll `myself-md-auth` back to its saved version, if it had one.

A rehearsal deploys its own twin (`<rehearsal>-auth`) and deletes it at teardown.

## Tests

- `npm run verify:sign-in-worker` (in CI) checks four things:
  - the helper fails closed;
  - the shared gate refuses the same paths;
  - with two local Workers, a reviewer sign-in and a silent sign-in work;
  - with the binding pointed at a missing Worker, every sign-in path answers 5xx while the main
    Worker still answers.
- The e2e test `cloud-healthmd-sign-in-worker` (Chromium) covers sign-in, reload and sign-out across
  two local Workers.
