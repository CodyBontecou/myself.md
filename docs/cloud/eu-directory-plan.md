# Family and sharing details in the EU: plan

Status: **approved by the owner, 23 December 2026** (option A, as written; sharing with ingest).
Owner decision 9: the EU promise covers family details too (membership, sharing names, children's
birth month and country). Step 1 (the schema, `worker/sharing-directory.sql`) is in. The step 2
consent gate is built (below); batching is next.

## Today

Health data, files and exports already stay in the account's region: each account's Durable
Object and R2 bucket. But family and sharing details sit in the one `DIRECTORY` D1, which has no
EU jurisdiction (staging runs it in East US).

| Table                                           | Holds                                    | Personal?                                           |
| ----------------------------------------------- | ---------------------------------------- | --------------------------------------------------- |
| `cloud_profiles`                                | sharing name                             | yes                                                 |
| `families`, `family_names`, `family_members`    | who is in which family, roles, guardians | yes                                                 |
| `minor_ages`, child `family_invites`            | a child's birth month and country        | yes                                                 |
| `guardian_consents`                             | who consented for which child, how       | yes                                                 |
| `share_edges`, `shared_hidden`                  | who shares with whom, hidden views       | yes                                                 |
| `cloud_accounts`                                | account id → identity user id, region    | routing (pseudonymous)                              |
| `cloud_credentials`, `invite_routes`, `tickets` | hashes → account                         | routing                                             |
| `cloud_purchases`                               | store purchase → account                 | routing (ingest; needed for entitlement and dedupe) |

Personal data that stays global, and isn't covered by this plan:

- `cloud_accounts.subject`, a pseudonymous identity user id, needed to route an account;
- `cloud_purchases.reference`, a store purchase reference, needed for entitlement and dedupe;
- the `IDENTITY` D1 (sign-in name and email). The owner has since said the promise covers it:
  see step 6.

## Proposal: one EU directory for all family and sharing details (option A)

- A second D1, `SHARING_DIRECTORY`, created with jurisdiction `eu`, holds every table marked
  "yes" above, **for every account, US ones included**. The global `DIRECTORY` keeps routing only.
- A family with EU and US members lives entirely in the EU. There's no moving data when someone
  joins, and no merging two databases in a read.
- US users' family details are then stored in the EU. No US law we're aware of requires US
  residency for this, but the owner should confirm it's acceptable.
- **Rejected, option B:** each person's details in their own region, a family's shared rows in
  the organizer's region and moved to the EU when an EU member joins. Reads would merge two
  databases, and joins would move data. That's more code and more to test for isolation, and US
  requests would still query EU data for mixed families.

### Cost, measured

Ingest measured from a US Worker (colo MIA), one indexed SELECT, 60 runs × 4 rounds:

| D1                          | p50     | p95     |
| --------------------------- | ------- | ------- |
| EU jurisdiction             | ≈140 ms | ≈185 ms |
| West US                     | ≈88 ms  | ≈100 ms |
| today's directory (East US) | ≈7 ms   | ≈10 ms  |

So each **sequential** EU query adds about 130 ms to a US request. EU requests get faster.

Round trips per request, counted in the Node test world (`verify-sharing-routes`,
`verify-family`). These are the busiest calls; parallel queries are counted separately, so the
numbers are an upper bound:

| Route                                                                   | Trips (max) | On moved tables (max) |
| ----------------------------------------------------------------------- | ----------- | --------------------- |
| `POST /api/cloud/read` (every page and assistant read)                  | 4           | 2                     |
| `/v1/ingest` (ingest's consent gate)                                    | 3           | 3                     |
| `GET /api/cloud/family`                                                 | 14          | 13                    |
| `POST /api/cloud/family/consents`, `…/withdraw`, `DELETE …/members/:id` | 20–21       | 19                    |
| `GET /api/cloud/shares`, `PUT /api/cloud/shares`                        | 8–11        | 7–9                   |
| `GET /api/cloud/contacts`, `GET /api/cloud/shared-with-me`              | 5–8         | 4–6                   |

Moved without other changes, the family page would take about 1.8 s from the US. So the move
comes with these limits on EU round trips per request:

1. **Uploads: 0.** Ingest's consent gate reads a copy kept in the person's own store, which is
   already in their region. Conditions agreed with ingest:
   - **Fail closed.**
     - A routing-only marker on `cloud_accounts` says a person's store holds a gate copy.
     - It is set for **every account in a family**, not only children, so the global database
       doesn't reveal who is a child.
     - A marker with no copy refuses. The copy is written before the EU commit that makes someone
       a child.
     - A withdrawal or loss of consent is written to the copy first. Then the D1 change.
   - **The copy** holds the instant consent stops being required and whether a consent to
     storing counts: no birth month or country (as built, below). Sharing writes it through a
     server-only store method.
   - **Every gate uses it:** `/v1/ingest`, `/v1/connections`, `PUT /v1/connection/purchase`,
     and `credentialRoute`'s `EXISTS(minor_ages)`.
   - It is **left out of the export**.
   - **Isolation tests:**
     - a withdrawal refuses the next upload;
     - a failed copy write refuses rather than allows.
2. **Read API: 1.** `readDirectory`, its family lookup and the viewer's consent state go into
   one query, or one `db.batch`.
3. **Pages and MCP tools: at most 2.**
   - Family state and contacts each become one batch; route writes become one batch.
   - Card-check completion and the Stripe webhook are off the user's path, so they're exempt.
4. **Account deletion:** one batch for the EU directory, plus ingest's global batch. Still
   retry-safe.

`scripts/verify-eu-trips.js` (in `verify:sharing`) counts round trips per route, and those that
touch a moved table, and fails past each route's limit. Each batching PR lowers the limits.
Trips on moved tables, before batching (23 December 2026) → now:

| Route                                      | Before | Now |
| ------------------------------------------ | ------ | --- |
| `POST /api/cloud/read`                     | 1      | 1   |
| `/v1/ingest` (a gated child, refused)      | 1      | 1   |
| `GET /api/cloud/family`                    | 13     | 1   |
| `POST /api/cloud/family/consents`          | 20     | 2   |
| `POST /api/cloud/family/consents/withdraw` | 20     | 2   |
| `GET /api/cloud/shares`                    | 5      | 1   |
| `PUT /api/cloud/shares`                    | 6      | 2   |
| `GET /api/cloud/contacts`                  | 4      | 1   |
| `GET /api/cloud/shared-with-me`            | 4      | 2   |
| `DELETE /api/cloud/family/members/:id`     | 19     | 3   |

How:

- **Pages** read in one `db.batch` keyed on the caller.
- **Family changes** start from one snapshot batch, and run their write in the batch that reads
  their answer.
- **Share listing** heals D1's hints in the batch of its directory read. The shares page's
  names and family size come in that batch too, and a share with "my family" takes the family
  from it.

Still above the plan's limits, and why:

- **Removing a member (3):** the removed member's family shares end in their own store.
- **Uploads (1):** `credentialRoute`'s transitional `EXISTS(minor_ages)`, which goes after the
  backfill.

## Steps

1. **Schema:** `worker/sharing-directory.sql`. The moved tables, unchanged; `DIRECTORY` keeps the
   rest. The code reads `env.SHARING_DIRECTORY` for moved tables and `env.DIRECTORY` for
   routing. In tests, both are the same in-memory database by default, and a second one in a
   split test.
2. **Batching** (limits above) and **the store-held consent gate.** These go first, while
   everything is still in one database, so the speed changes are measured on their own
   (measure-first).
3. **Staging:** ingest creates `myself-md-staging-sharing-eu` (jurisdiction `eu`), adds the
   binding and puts it in `checkIsolation`. A backfill script copies the moved tables, verifies
   counts, then deletes them from the global database. Staging holds synthetic data only.
4. **Isolation test:** it fails until no moved table has rows in a D1 without EU jurisdiction,
   with mixed EU/US families.
5. **Production:** the owner creates the EU D1 and binding. The backfill runs before launch.
   There is no real user data yet.

Each step is its own PR, with numbers before and after.

6. **Sign-in identity:** the `IDENTITY` D1 (name, email, sessions, OAuth) moves to an EU
   database too. Sign-in happens before the account's region is known, so, as for family
   details, one EU database for everyone is the simple route. Every authenticated request checks
   a session there, so this needs its own measurement and plan (session caching, round trips)
   before it's built. Not started; the code isn't in the sharing workstream.

## The store-held consent gate (step 2, built)

`worker/cloud/consent-gate.js`. Uploads judge a child's guardian consent to storing from the
child's own store, so they make no query to the family directory:

- **The copy:** `sharing_consent_gate` in the account's store, with one row:
  - `required_until`: the instant consent stops being required, or null;
  - `collection`: whether a verified consent to storing counts.

  It holds no birth month or country. It isn't exported, and it stays when the owner deletes
  their data.

- **The marker:** `consent_gates(account_id)` in the global `DIRECTORY`, routing only. Every
  family member gets one, the organizer and adults included, so a marker reveals no child.
  `credentialRoute` reads it in its one existing query.
- **Fail closed:**
  - A marker without a copy refuses.
  - Changes that can only tighten write the tighter copy _before_ their directory commit, then
    refresh it from the directory: a child joining, a consent to storing withdrawn, a member
    leaving or removed, a guardian's account deleted, a family ending.
  - A verified consent (the card check) loosens the copy only _after_ its commit.
  - If a copy write fails, the change stops before the directory changes.
- **Routes:**
  - `/v1/ingest` passes `gated` to `admit`, and the store decides.
  - `POST /v1/connections` reads the marker and asks the store.
  - `PUT /v1/connection/purchase` checks no consent, as before.
- **Transitional:** an account with a recorded child age and no marker still uses the directory
  check, as before. The backfill (step 3) gives every family member a marker and copy, with
  `refreshGates`, before the tables move. After that, `child_age_known` leaves `credentialRoute`.

**Before release (owner step):** production's `DIRECTORY` needs
`CREATE TABLE IF NOT EXISTS consent_gates(account_id TEXT PRIMARY KEY);` before any release that
contains this code; without it every upload fails. Staging applies `directory.sql` on every deploy
(ingest's #117).

Measured in the Node test world (`verify-consent-gate.js`): a refused child upload makes 1
directory query instead of 3. Adults outside a family are unchanged (1).

## Owner answers (23 December 2026)

1. US users' family and sharing details stored in the EU: **yes**.
2. The promise covers sign-in identity (`IDENTITY`: name and email): **yes** (step 6).
3. About 130 ms on each US read, after batching, within the round-trip limits above: **accepted**.
4. Production: the owner creates the EU D1 and its binding.
