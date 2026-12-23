# myself.md Cloud: cost per active user

For setting the Plus price. Measured on staging on 22 December 2026, with synthetic data only
([staging.md](staging.md)). Prices are Cloudflare's published Workers Paid prices, checked the same
day. All figures are US dollars per person, Cloudflare costs only. App Store, Play and Stripe fees,
support, email and the $5 account base fee are not included.

## The short version

Updated 22 December 2026 with Health.md's measured days. The first version used a synthetic
Health.md day that turned out about 6× heavier than the default.

| Kind of user                                                                                        | Month 1 | Month 12 | Month 36 | One year of history sent at sign-up (once) |
| --------------------------------------------------------------------------------------------------- | ------: | -------: | -------: | -----------------------------------------: |
| Light: Health.md Summary (the default), a few places, phone screen time                             |   $0.03 |    $0.03 |    $0.05 |                                      $0.31 |
| Typical: Health.md Detailed time-series with a Watch, Whereday with routes, phone + Mac screen time |   $0.28 |    $0.38 |    $0.59 |                                      $3.34 |
| Heavy: Health.md **Lossless** with a Watch, travel days                                             |   $1.17 |    $1.64 |    $2.66 |                                     $13.74 |
| Extreme: Lossless with a daily workout and route, screen time "refresh today" every 2 h             |   $2.57 |    $3.62 |    $5.92 |                                     $30.04 |

- The cost is almost all one item: **writing the search index**. Every heart-rate sample, GPS point
  or app-usage entry becomes an indexed record, and each record costs 4 database row writes at
  $1 per million. That is over 90% of each month's cost. Requests, CPU, duration and uploads
  together cost under a cent a month even for an extreme user.
- Stored data grows the bill slowly. Each month of kept history adds about $0.001 (light), $0.009
  (typical), $0.04 (heavy) or $0.10 (extreme) to every later month.
- **Sending history at sign-up** indexes a year of records in one go: about $3 for a typical user
  and $14–30 for Lossless users.
- **Health.md's detail level decides most of it.** Summary indexes 13–79 records a day, Detailed
  time-series 666–1,387, and Lossless 5,800–10,800 records in 11–28 MB a day.

## Owner decisions, 23 December 2026

- **Lossless is offered** in the myself.md destination, and its bytes count against the storage
  quota. Heavy Lossless users will need Plus. The table above still applies; the quota, not a
  separate tier, is what limits Lossless.
- **History at sign-up is capped at one year** on the included plan (`includedHistoryDays`, a
  placeholder). More is a Plus feature. So the last column is the most an included user can cost
  at sign-up; a Plus user who sends more pays for it.
- **Only the latest upload of a day is kept.** An earlier partial's file and index rows are
  deleted when a newer upload of that day arrives. This frees storage and keeps the index from
  growing with each refresh. It does **not** lower the write bill: each partial is still indexed
  when it arrives, and deleting its rows is also billed as writes. Lever 2 below is the one that
  saves writes.
- **Per-series indexing is not decided.** The owner asked whether it reduces the accuracy of
  stored data. It doesn't: the uploaded files are stored byte for byte either way, and only how
  the search index finds records changes. Every record id and value read back must stay
  identical; that is sharing's first condition and its acceptance test (lever 1).

## What this means for the price

- At Health.md's default (Summary) or Detailed level, a user costs well under $0.50 a month after
  a year, and a year of history at sign-up costs $3 or less, so any likely Plus price covers it.
- **Lossless is the outlier.** It costs $1–4 a month and $14–30 for a year of history, and it uses
  up the storage quota (next section). Decided: offered, counted against the quota, so heavy users
  need Plus.
- Making the index cheaper (see "Levers") cuts every figure by about 4× (slim id rows) to 10–50×
  (per-series rows). It also lifts the index limit below.
- Either way:
  - cap the history sent at sign-up: done, one year on the included plan;
  - keep "refresh today" off by default for the myself.md destination. Health.md already defaults
    it off; screentime.md will support it.

## Limits, not only cost

Two 10 GB limits apply to each person:

1. **The included storage quota** (10 GB of uploaded bytes; `includedQuotaBytes`, not yet
   announced). When it fills, uploads fail as "storage full".
2. **Cloudflare's 10 GB cap per Durable Object**, which holds the person's index. Past it,
   writes fail ("database or disk is full"), although reading and deleting still work. The index
   grows about 640 bytes per record.

| User    | Uploaded per month |  Quota full after | Index per month | Index cap reached after |
| ------- | -----------------: | ----------------: | --------------: | ----------------------: |
| Light   |             1.7 MB | hundreds of years |          3.4 MB |       hundreds of years |
| Typical |              14 MB |         ~60 years |           43 MB |               ~19 years |
| Heavy   |             362 MB |        ~28 months |          180 MB |              ~56 months |
| Extreme |             941 MB |        ~11 months |          392 MB |              ~26 months |

A Lossless user's year of history at sign-up (the included limit) uses about 4–10 GB, most or all
of the quota. Decided: that's the point where they need Plus. The index change would keep the
Durable Object cap out of reach.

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

Bytes per record, from each app's own synthetic days: Health.md 95–100 B (Summary, Detailed) and
about 2 KB (Lossless, which also carries each HealthKit record's source and a query manifest),
Whereday visits ~190 B, Whereday GPS points ~190 B, screentime.md ~380 B.

Usage profiles, from the app sessions (22 December 2026):

- Health.md (measured by the Health.md session with the app's real export path and synthetic
  HealthKit data at estimated daily volumes): each finished day is uploaded once.
  - Phone only: Summary 1.3 KB / 13 records; Lossless 1.5 MB / 638 records.
  - Phone + Watch: Summary 5.4 KB / 78; Detailed 64 KB / 666; Lossless 11.3 MB / 5,781.
  - With a 1-hour run and route: Detailed 135 KB / 1,387; Lossless 28.3 MB / 10,824.
  - "Today refresh" is off by default. When it's on, today is re-sent every 3–12 hours.
- Whereday: visits 2–7 KB a day and GPS points 60–1,500 a day (12–288 KB), each sent twice a day
  (partial, then complete). Measured with Whereday's real artifact builder.
- screentime.md: one upload a day per device, 140–500 records. "Refresh today" adds up to 12
  partial uploads a day; it's off by default and not yet decided for this destination.

Each upload of a day is indexed in full when it arrives, even when it only completes an earlier
partial upload, so a day sent twice costs twice in writes. Since 23 December only the latest
upload of a day is kept: earlier partials are deleted, so storage and index size count each day
once.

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
   **Being built (owner decision, 23 December):** the full version, as runs plus one lookup row
   per sample (docs/cloud/series-index.md). It is the same write cost as the middle option and keeps
   exact lookup. Measured on staging at f41b39c, while it is written next to `records`, with the
   same seven profiles (98,480 records):

   |                               | Before | Now (both written) | After the read switch (estimate) |
   | ----------------------------- | ------ | ------------------ | -------------------------------- |
   | Row writes per record         | 4.0    | 4.92               | ~0.9 (−77%)                      |
   | Row writes per deleted record | ~1.0   | 2.0                | ~1.0                             |

   The estimate subtracts the measured 4.0 writes per `records` row. The cost model drops by the
   same share once sharing switches reads and `records` stops being written. Until then, writes
   are about 23% higher.

2. **Don't re-index a day that only completed.** A partial-then-complete upload indexes the day
   twice. Since 23 December the partial's rows are deleted afterwards, which saves space but not
   writes. Updating only the records that changed (most of a completed day matches its partial)
   would roughly halve Whereday and "refresh today" write costs.
3. **Fewer indexes on the record table.** Making it `WITHOUT ROWID` drops one write per record
   (4 → 3, -25%). Dropping an index that the read API can do without drops another. Small and
   self-contained; it needs a store migration.
4. **Compress before encrypting.** Uploaded files are stored at full size. Compressing would cut R2
   storage about 5–10×, but R2 is a small share today.

Reproduce: `COST_PACE_MS=6000 node scripts/staging-cost.js` (pacing keeps `wrangler tail` from
dropping events), then `node scripts/cost-model.js`.
