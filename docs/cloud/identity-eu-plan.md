# Sign-in data in the EU (plan)

Status: proposal; needs an owner decision. Owner decision, 23 December 2026: the EU promise covers
sign-in name and email (`IDENTITY`). This plan measures what moving it costs and proposes how.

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
