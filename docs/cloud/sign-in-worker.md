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

- **Entry and config:** `worker/sign-in-worker.js` is the entry.
  `wrangler.auth.jsonc` holds its own settings. Its variables are the main Worker's:
  `beta-release.js` merges them when it writes the deployed config.
- **Binding:** the main Worker's `AUTH_SERVICE` binding names the Worker. The main Worker
  (`worker/sign-in-service.js`) POSTs to `https://sign-in.internal/` through it, with
  `redirect: 'manual'`. The body carries the sign-in request (URL, method, headers, body) and its
  secrets. The sign-in Worker answers 404 to anything else.
- **Why not RPC:** a `WorkerEntrypoint` method would keep the secrets in a typed argument, but
  placement applies only to `fetch`. Measured on the rehearsal (2026-12-28), an RPC `signIn` ran
  next to the caller, with token exchange ~1.5 s as before. The `fetch` path ran in Frankfurt, at
  818 ms.
- **Bindings on the sign-in Worker:** IDENTITY, IDENTITY_EU and DIRECTORY only. No Cloud stores,
  buckets, queues or services.
- **Secrets:** none of its own (owner, 2026-12-28). It never holds `CLOUD_MASTER_KEY`, and
  `verify:production` checks that it holds no secret at all.
- **Reachability:** no route, `workers_dev` and preview URLs off. Only the binding reaches it. The
  original request goes on unchanged, `CF-Connecting-IP` included, so rate limits still key on the
  visitor.
- **Without the binding:** if `AUTH_SERVICE` isn't bound (staging, local tests), sign-in runs in the
  main Worker as before.

## Secrets: handed over per request

Nobody can read the sign-in secrets back out of Cloudflare, so the owner chose that the main Worker
hands them over the binding (2026-12-28). There is no copy and no rotation. `signInSecrets` in
`worker/identity.js` picks, for each request:

- **Always:** `IDENTITY_SECRET`, and the public client ids (Google, GitHub, Apple Services ID, the
  iOS bundle id, Health.md's GitHub and Apple ids).
- **On a provider's callback only:** that provider's client secret, for this host's client. GitHub
  is `GITHUB_AUTH_CLIENT_SECRET` on myself.md and `HEALTHMD_GITHUB_AUTH_CLIENT_SECRET` on
  cloud.healthmd.app.
- **Apple:** the main Worker signs Apple's short-lived client-secret JWT and passes only that, on
  Apple's callback or a native Apple sign-in. The Apple private key never leaves the main Worker.
- **Everything else the main Worker has:** passed as the constant `withheld-by-the-main-worker`, so
  the sign-in server configures the same providers. Sent to a provider by mistake, it is simply
  refused.
- **Never:** `CLOUD_MASTER_KEY` or any other non-sign-in secret.

The sign-in Worker refuses a handover that names anything outside that list or lacks
`IDENTITY_SECRET`, answering 503. If it fails, its error log text has every handed value blanked.

Secrets travel only in the body of that internal POST: never in a URL, query string, header or
response, and never logged. `wrangler tail` and Workers Logs show request URLs and headers, not
bodies. The
Health.md GitHub and Apple secrets travel the same way, so there is one place to set or rotate
anything, and the three copies `auth-base` once put on `myself-md-auth` are deleted.

**Trade-off:** each sign-in request carries `IDENTITY_SECRET` (and, on a callback, one provider
secret) inside Cloudflare's internal call between the two Workers. That call is between two of this
account's Workers, not over the public internet. Anyone who can deploy code to either Worker could
read them, which is the same trust as today. No secret is at rest on the sign-in Worker.

## Fail closed

Sign-in answers 503 in each of these cases, and never falls back to running in the main Worker:

- the binding is set but can't be reached;
- the main Worker lacks `IDENTITY_SECRET`;
- the sign-in Worker refuses the handover.

## Release

The steps use `node scripts/beta-release.js <step> --target production --release hosts`:

1. Before the release that binds it: `auth-base --yes`. It deploys `myself-md-auth` unbound, and
   unreachable.
2. `preflight` saves its live version and stops if it holds any secret.
3. `deploy` puts up the sign-in Worker first, then the main Worker with the binding. The receipt
   records both versions and both rollback targets.
4. `smoke` and `verify:production` follow, with
   `--auth-config .local/beta-release/production/wrangler.auth.json`. The latter checks the RPC
   binding, the placement, that workers.dev is off, the three databases, and that the sign-in
   Worker holds no secrets.
5. Rollback is `wrangler rollback <saved main version>`, so the old version no longer binds it.
   Then roll `myself-md-auth` back to its saved version. Never use the tool's `revert` on
   production: it also takes cloud.healthmd.app's custom domain off.

A rehearsal deploys its own twin (`<rehearsal>-auth`) and deletes it at teardown.

## Tests

- `npm run verify:sign-in-worker` (in CI) checks:
  - that the call carries everything in its body: the internal address, only a `Content-Type`
    header, `redirect: 'manual'`;
  - what is handed over on each path: only sign-in names, a provider secret only on its callback,
    Apple as a JWT, never `CLOUD_MASTER_KEY`;
  - what the sign-in Worker accepts, and that its error text is redacted;
  - that a missing `IDENTITY_SECRET` or a failing binding answers 503;
  - that the shared gate refuses the same paths;
  - with two local Workers and synthetic secrets: a reviewer sign-in, a silent sign-in and a
    sign-out, with no secret value in any response, cookie or log line;
  - with the binding pointed at a missing Worker: 5xx on every sign-in path, while the main Worker
    still answers.
- The e2e test `cloud-healthmd-sign-in-worker` (Chromium) covers sign-in, reload and sign-out across
  two local Workers.
