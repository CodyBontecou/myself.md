# myself.md Cloud: cost per active user

For setting the Plus price. Measured on staging on 22 December 2026, with synthetic data only
([staging.md](staging.md)). Prices are Cloudflare's published Workers Paid prices, checked the same
day. All figures are US dollars per person, Cloudflare costs only. App Store, Play and Stripe fees,
support, email and the $5 account base fee are not included.

## The short version

| Kind of user                                                                   | Month 1 | Month 12 | Month 36 | One year of history sent at sign-up (once) |
| ------------------------------------------------------------------------------ | ------: | -------: | -------: | -----------------------------------------: |
| Light: phone-only Health.md, a few places, phone screen time                   |   $0.10 |    $0.13 |    $0.20 |                                      $1.17 |
| Typical: Health.md with a Watch, Whereday with routes, phone + Mac screen time |   $0.70 |    $0.94 |    $1.46 |                                      $8.20 |
| Heavy: workouts and high-rate heart rate, travel, "refresh today" on           |   $4.18 |    $5.64 |    $8.81 |                                     $49.25 |

- The cost is almost all one item: **writing the search index**. Every heart-rate sample, GPS point
  or app-usage entry becomes an indexed record, and each record costs 4 database row writes
  at $1 per million. That is about 99% of each month's cost. Requests, CPU, duration, file
  storage and uploads together cost under a cent a month even for a heavy user.
- Stored data grows the bill slowly. Each month of kept history adds about $0.003 (light), $0.02
  (typical) or $0.13 (heavy) to every later month. The index takes about 4–5 times the space of the
  uploaded files, and it is billed at $0.20/GB-month against R2's $0.0185.
- **Sending history at sign-up is expensive.** A year of history indexes a year of records in one
  go: about $8 for a typical user and $49 for a heavy one.

## What this means for the price

- Today's design covers typical users at almost any Plus price (about $1 a month after a year). A
  heavy user costs $4–9 a month, and sending a heavy user's full history costs $49 once.
- **Recommended before launch:** make the index cheaper rather than pricing for it (see "Levers"
  below). With per-series instead of per-sample indexing, every figure above falls by roughly
  10–50×, and the Plus price can be set on other grounds.
- If the index stays as it is, set limits, not only a price:
  - cap the history sent at sign-up (for example one year), or meter it;
  - default "refresh today" off for the myself.md destination;
  - the included storage quota (10 GB of uploaded files today) doesn't limit the index.

## A hard limit, not only a cost

Each person's data lives in one Durable Object, and Cloudflare caps that at **10 GB**. Past it,
writes fail with "database or disk is full", although reading and deleting still work. The index
grows about 640 bytes per record:

| User    | Index growth per month | Reaches 10 GB after |
| ------- | ---------------------: | ------------------: |
| Light   |                  15 MB |           ~55 years |
| Typical |                 107 MB |          ~7.8 years |
| Heavy   |                 645 MB |          ~15 months |

A heavy user who sends several years of history at sign-up could reach it in the first month. This
needs the index change, or a split across several objects, before launch. Until then, uploads that
can't be indexed would show as failed runs.

## What was measured

`scripts/staging-cost.js` connected all three apps to the staging test account and uploaded
synthetic days at each size. Meanwhile `wrangler tail` recorded Cloudflare's own CPU and wall time
for every request and every call into the person's store. A staging-only counter (`COST_TRACE`)
logged the SQLite rows each call read and wrote, and the database size. Raw numbers are in `.perf/`
(not committed). `scripts/cost-model.js` turns them into the monthly figures above.

| Measured on staging               | Value                                                               |
| --------------------------------- | ------------------------------------------------------------------- |
| Rows written per indexed record   | 4.0 (record + its key + 2 indexes; 100,540 rows for 25,138 records) |
| Rows written per deleted record   | ~1.0 (99,119 rows for 98,646 records)                               |
| Index size per record             | 580–665 bytes (640 used)                                            |
| Worker CPU per upload             | 14 ms + 206 ms per MB uploaded; `known` check ~2 ms                 |
| Store CPU per record              | 0.044 ms                                                            |
| Store wall time (billed duration) | ~240 ms per upload + 0.11 ms per record                             |
| Calls into the store per upload   | 4 + one per 2,000 records                                           |
| Upload round trip (client, p50)   | 0.5 s (50 KB) · 1.8 s (500 KB) · 4.2 s (1.5 MB)                     |

Bytes per record, from each app's own synthetic days: Health.md ~127 B, Whereday visits ~190 B,
Whereday GPS points ~190 B, screentime.md ~380 B.

Usage profiles, from the app sessions (22 December 2026):

- Health.md: one day a day. Sizes are synthetic days at 600, 4,000 and 12,000 samples. _The
  Health.md session hasn't yet confirmed its upload frequency or sizes. If it uploads a partial and
  then a complete day, its share of the cost doubles._
- Whereday: visits 2–7 KB a day and GPS points 60–1,500 a day (12–288 KB), each sent twice a day
  (partial, then complete). Measured with Whereday's real artifact builder.
- screentime.md: one upload a day per device, 140–500 records. "Refresh today" adds up to 12
  partial uploads a day; it's off by default and not yet decided for this destination.

Each upload of a day is stored and indexed in full, even when it only completes an earlier partial
upload. History is kept, so a day sent twice costs twice.

## Prices used

| Item                    | Price                                                              | Included per month (whole account) |
| ----------------------- | ------------------------------------------------------------------ | ---------------------------------- |
| SQLite rows written     | $1.00 / million                                                    | 50 million                         |
| SQLite rows read        | $0.001 / million                                                   | 25 billion                         |
| SQLite stored data      | $0.20 / GB-month                                                   | 5 GB                               |
| Durable Object requests | $0.15 / million                                                    | 1 million                          |
| Durable Object duration | $12.50 / million GB-s (128 MB per object, wall time while working) | 400,000 GB-s                       |
| Worker requests         | $0.30 / million                                                    | 10 million                         |
| Worker CPU              | $0.02 / million ms                                                 | 30 million ms                      |
| R2 storage              | $0.0185 / GB-month (from 2027; $0.015 today)                       | 10 GB                              |
| R2 writes (Class A)     | $4.50 / million                                                    | 1 million                          |

Sources: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/),
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and
[limits](https://developers.cloudflare.com/durable-objects/platform/limits/),
[R2 pricing](https://developers.cloudflare.com/r2/pricing/).

The included amounts are shared by the whole account. 50 million row writes cover about 75 typical
users, so at any real scale the figures above are the marginal cost per person.

## Uncertain

- **SQLite storage billing.** Cloudflare's page still says it "will be enabled in January 2026".
  The figures assume it's billed. Without it the storage part becomes R2 only, about 5× cheaper,
  which changes little because storage is the smaller part.
- **EU storage.** Neither R2 page prices EU-jurisdiction buckets separately. The figures assume the
  same price.
- **Reading.** Not included: agents reading data and shares. Reads cost rows read ($0.001/million)
  and file reads, far below writes, but they aren't measured yet.
- **Synthetic shapes.** The workload matches the apps' record counts and bytes per record, not their
  exact JSON. Health.md's real days may index more or fewer records per KB.

## Levers, biggest first

1. **Index per series, not per sample** (owner decision, with sharing). Store one index row per
   metric array per day, and compute sample record ids when reading, as the contract already
   defines them. This removes most row writes and most of the index size: roughly 10–50× cheaper,
   and it fixes the 10 GB limit. It changes how the read API finds records, so it needs the sharing
   workstream.
   Sharing's review (22 December): it works for the read API on five conditions. Record ids
   must stay byte-identical, including after redactions. Lookup by id must stay exact. Scans
   change from id order to date order. Visibility is still checked per sample. Deletes must keep
   surviving ids. Sharing's existing tests are the acceptance gate.
   A middle option keeps exact lookup by id with one slim row per sample (id only, no extra
   indexes), next to the per-series rows. That's about 1 write per record instead of 4, so
   **~4× cheaper**, with a smaller change to the read API. To measure: a page of reads with a
   narrow share window over a heavy history, before and after, since unindexed samples are read
   from the stored files.
2. **Don't re-index a day that only completed.** A partial-then-complete upload indexes the day
   twice. Indexing only the final version, or replacing the partial's records, halves Whereday and
   "refresh today" costs.
3. **Fewer indexes on the record table.** Making it `WITHOUT ROWID` drops one write per record
   (4 → 3, -25%). Dropping an index that the read API can do without drops another. Small and
   self-contained; it needs a store migration.
4. **Compress before encrypting.** Uploaded files are stored at full size. Compressing would cut R2
   storage about 5–10×, but R2 is a small share today.

Reproduce: `COST_PACE_MS=6000 node scripts/staging-cost.js` (pacing keeps `wrangler tail` from
dropping events), then `node scripts/cost-model.js`.
