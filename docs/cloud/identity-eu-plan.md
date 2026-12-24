# Sign-in data in the EU (plan)

Status: option B decided by the owner on 23 December 2026, with IP addresses in rate-limit records
hashed, and every sign-in flow tested before it ships. Built on staging; production waits for the
owner steps below. The EU promise covers sign-in name and email (`IDENTITY`).

## What signed-in requests touch today

Since #131, ordinary signed-in requests (`/api/*`, `/mcp`, `/v1/connections`) verify their token
with cached public keys and **don't read `IDENTITY`**. What still reads it is sign-in and token
refresh. Statements counted in-process with Better Auth on SQLite (fixture data, one dashboard
client), all sequential:

| Step                                | Statements | Tables                                                                                  |
| ----------------------------------- | ---------- | --------------------------------------------------------------------------------------- |
| Authorize (signed-in cookie)        | 10         | rateLimit, session, user, oauthClient, oauthResource, oauthConsent                      |
| Token for a code                    | 16         | rateLimit, verification, user, session, oauthClient/Resource, jwks, tokens              |
| Token refresh (every 5 min per app) | 11         | rateLimit (2), oauthRefreshToken (4), user, oauthResource, oauthClientResource, jwks ×2 |
| JWKS (once per isolate per 5 min)   | 3          | rateLimit, jwks                                                                         |

A US Worker reaches an EU-jurisdiction D1 in about 140 ms (p50; 185 ms p95), against about 7 ms
for the staging directory (measured 23 December, `eu-directory-plan.md`).

## Options

**A. Move all of `IDENTITY` to an EU D1.** Simple: one binding change, no code change.

- For US users, sign-in (authorize + code) gains about 26 × 140 ms ≈ **3.6 s**, and every token
  refresh gains about 11 × 140 ms ≈ **1.5 s**.
- Web pages and phones refresh every 5 minutes while in use, so the web's refresh would stall
  page loads.
- The EU plan's round-trip limit (#87) doesn't hold.

**B. Split by table (proposed).** Personal details move to the EU, and the sign-in machinery stays
global, keyed by pseudonymous ids. That's the same split as `DIRECTORY` (routing global, family
details EU).

- EU D1: `user` (name, email, image), `account` (provider ids, provider tokens) and `session`
  (IP address, user agent).
- Global: clients, resources, consents, `jwks`, `verification`, `rateLimit`, and access and
  refresh tokens. These hold user and session ids, no names or emails.
- A small Better Auth adapter routes each model to its database. Every statement counted
  above reads or writes one table, but the adapter must be tested against all flows (sign-in,
  linking, deletion), since any cross-table query would break the split.
- Cost for US users: a refresh reads `user` once, about +140 ms. Sign-in reads
  `user`/`session`/`account` 5–6 times, about +0.8 s.
- Open: `rateLimit` rows are keyed by IP address. They stay global but expire within a minute.
  Hashing the key would keep IPs out entirely.

**Cheap wins either way** (measure before and after):

- `jwks` is read twice per token request. Caching it per isolate, like #131, saves about 2
  statements.
- The `database` rate-limit storage costs 2 statements per sign-in request. Memory or KV storage
  would remove them, but changes how limits behave across isolates.

## Proposal

Do B, after the cheap wins:

1. Write the adapter, with the routing table and tests (every model goes to exactly one database).
2. Staging: create `myself-md-staging-identity-eu` (jurisdiction eu) and copy the three tables.
   Isolation adds a "no person's name or email in a non-EU database" check, as it did for the
   directory.
3. Measure sign-in and refresh from a US client before and after.
4. Production: the owner creates the EU D1 and the binding, then the copy runs (scoped, with the
   owner).

## As built (option B)

- `server/identity-split.js` routes Better Auth's models: `user`, `account`, `session` and
  `verification` (which can hold an email while two sign-in methods are linked) go to the people
  database, bound as `IDENTITY_EU`. Everything else stays in `IDENTITY`. Without `IDENTITY_EU`,
  everything stays in `IDENTITY` as before; production runs that way until the owner steps.
- **Stand-ins.** D1 enforces the global tables' foreign keys to `user` and `session`, and their
  cascades remove a deleted person's tokens and consents and detach an ended session's tokens. So
  the global database keeps an id-only stand-in of each user (name `''`, email set to the id, no
  picture) and session (no IP address or browser). The router writes it next to the real row, keeps
  a session's expiry in step, and deletes it first. Rebuilding the tables without foreign keys would
  need `DROP TABLE`, whose implicit delete would fire those same cascades.
- A join across the two databases throws, rather than reading the wrong one. Better Auth's own
  joins (session to user, user to account) stay inside the people database.
- **Rate limits** (all modes, production included once deployed): rows keep
  HMAC-SHA256(`IDENTITY_SECRET`, IP and path), never the address. A request is one upsert statement
  (Better Auth's storage made two or more). A refused one changes nothing, and reads only its retry
  time.
- Raw queries for names, emails and sign-in accounts (account page, analytics operators, connected
  logins, deletion, synthetic testers) read `peopleDatabase(env)`.

Statements per step, measured in-process (`scripts/verify-identity-split.js`; fixture data):

| Step             | Before, one database | After, one database | After, split: global + EU |
| ---------------- | -------------------- | ------------------- | ------------------------- |
| Authorize        | 10                   | 9                   | 6 + 3                     |
| Token for a code | 16                   | 15                  | 8 + 5                     |
| Token refresh    | 11                   | 10                  | 9 + 1                     |

At about 140 ms per EU statement from a US Worker, that is about +1.1 s per US sign-in (8 EU
statements, `verification` included) and +140 ms per token refresh (it reads the user).

Tests: `npm run verify:identity-split` runs every sign-in suite (Apple, GitHub and Google web and
native sign-in, account linking, reviewer and synthetic sign-in, consent, refresh, sign-out, account
deletion) with the people in a second database. At the end it checks that the Worker's global
database held no person's details, and that a deleted account left no user, session or sign-in
account row in either database. CI runs it, and the one-database suites, in the cloud workflow.

Every sign-in endpoint the Worker passes to Better Auth (`worker/identity.js`) has a split test:

| Endpoint                                                                   | Covered by                                                          |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `/sign-in/social`, `/callback/{apple,github,google}`                       | verify-identity, verify-account-linking, verify-native-oauth-return |
| `/sign-in/email` (reviewer, synthetic testers)                             | verify-identity                                                     |
| `/native/sign-in` (Apple and Google ID tokens)                             | verify-native-sign-in                                               |
| `/oauth2/authorize`, `/oauth2/token`, `/oauth2/register`, `/oauth2/revoke` | verify-identity, verify-identity-split                              |
| `/oauth2/consent` (through `/consent`), `/oauth2/userinfo`                 | verify-identity, verify-native-oauth-return                         |
| `/oauth2/end-session` (sign-out page)                                      | verify-identity                                                     |
| `/get-session`, `/oauth2/continue`, `/sign-out`                            | verify-identity-split                                               |
| account deletion (`DELETE /api/account`, `delete_account`)                 | verify-identity                                                     |

## Moving existing data

`scripts/identity-split-data.js` copies people into the EU database (`INSERT OR IGNORE`, so a row
the new version wrote wins). It then scrubs the global rows to stand-ins, refusing while any user or
session is missing from the EU. The order around the deploy that binds `IDENTITY_EU` is: copy,
deploy, copy again, scrub. Otherwise the new version would treat returning people as new. `staging.js
deploy` does this on every deploy.

## Owner steps (production)

1. Create the EU database: `wrangler d1 create myself-md-identity-eu --jurisdiction eu`, then apply
   `worker/identity-people.sql` to it.
2. Copy: `node scripts/identity-split-data.js copy --config wrangler.jsonc --from myself-md-identity
--to myself-md-identity-eu`.
3. Bind it as `IDENTITY_EU` in `wrangler.jsonc` and deploy (scoped).
4. A few minutes later, once no old version serves requests, copy again, then run the same command
   with `scrub`.
