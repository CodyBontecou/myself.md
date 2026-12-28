# Per-series record index (interface)

Status: proposal for review by sharing. Owner decision, 23 December 2026: build the full version,
gated on sharing's five conditions and its tests. Measure narrow share windows over long history
before switching, and put the before/after numbers in the PR.

Today every record (sample) is one row in `records`: four row writes per sample (table, primary
key, `records_artifact`, `records_date`). A Health.md Detailed day is about 700–1,400 samples, and
Lossless about 6,000–11,000. Most samples are elements of a metric array in one file, and they share
everything but their position and times. This proposal stores those arrays once.

## Who builds what

- **Ingest (write half):** the tables below, the upload path, redaction splitting, migration of the
  existing `records` rows, and write-cost numbers. Conditions 1, 2 and 5.
- **Sharing (read half):** scan order and cursors in `read.js`, catalog and artifact counts with
  partial-series expansion, `getRecord` through `locate`, `read-api.md`, the narrow-window page
  timing, and the acceptance gate. Conditions 3 and 4.
- Ingest lands first. Reads keep using `records` until sharing's PR switches them, and both stay
  written until then (dual-write). Sharing's read switch moves every read to the series index;
  ingest's follow-up then stops writing `records` and drops it, so each number belongs to one
  change. The read half is described in [read-api.md](read-api.md) (owner index), with its
  before and after numbers.

## Tables (store migration)

```sql
-- One row per run: consecutive array elements of one file that share every indexed field except
-- their index and times. A record that isn't an array element is a run of one (idx_base NULL).
CREATE TABLE series(
  series_id INTEGER PRIMARY KEY,         -- rowid: one write per run
  artifact_id TEXT NOT NULL,             -- the stored file now (changes on redaction)
  minting_artifact_id TEXT NOT NULL,     -- the file whose id the record ids were minted from
  app TEXT NOT NULL, metric_ids TEXT NOT NULL, source_id TEXT NOT NULL, schema TEXT NOT NULL,
  schema_version INTEGER, detail_level TEXT NOT NULL, capture_status TEXT NOT NULL,
  owner_date TEXT,
  pointer TEXT NOT NULL,                 -- JSON pointer of the array, or the record's own locator JSON
  idx_base INTEGER,                      -- first array index in this run; NULL for a run of one
  count INTEGER NOT NULL,                -- elements in the run (idx_base … idx_base+count-1)
  first_start TEXT, last_end TEXT,       -- earliest / latest of every start_time and end_time
                                         -- of the run's samples, by instant (original string)
  byte_length INTEGER NOT NULL,          -- sum over the run
  record_id TEXT);                       -- a run of one with no minting file: its record id
CREATE INDEX series_date ON series(owner_date, series_id);
CREATE INDEX series_artifact ON series(artifact_id);

-- Exact lookup by record id (condition 2): one write per sample, no secondary index.
CREATE TABLE record_lookup(
  record_id TEXT PRIMARY KEY, series_id INTEGER NOT NULL, idx INTEGER NOT NULL) WITHOUT ROWID;
```

`artifact_metrics` is unchanged: it is already per file.

Write cost per sample: 1 (`record_lookup`) instead of 4, plus 3 writes per run. A Detailed day of
~1,000 samples in ~40 runs is ~1,120 writes instead of ~4,000 (−72%). The PR will measure it on
staging with `staging-cost.js`, before and after.

## Conditions this half meets

1. **Ids stay byte-identical.** A sample's id is
   `recordIdentity(minting_artifact_id, {type:'json_pointer', pointer: pointer + '/' + idx}, metric_ids)`,
   exactly as minted today. Redaction keeps `minting_artifact_id` and changes only `artifact_id`. It
   already nulls values in place (core/artifact-redaction.js), so indices never shift.
   Runs are formed only when every sample's stored id equals that formula. Anything else stays a run
   of one with its id in `record_lookup`. The migration checks this for every row, and the verify
   script checks that each sample's recomputed id equals today's `records.record_id`.
2. **Exact lookup.** `record_lookup` maps id → (series, idx). `locate` gives back the same row
   shape as `records` today.
3. **Deletes keep surviving ids.** A redaction removes the deleted samples' `record_lookup` rows
   and splits each affected run around the removed indices. The new runs keep
   `minting_artifact_id`, `pointer` and the surviving indices. A run whose samples are all deleted
   goes. Whole-file deletes remove the file's runs and their lookup rows.

## Store methods (owner-index.js)

```js
/** Runs in (owner_date, series_id) order, visible (authoritative) only, after a cursor position.
 * @param {SqlStorage} sql @param {RecordRequest|null} filter
 * @param {{owner_date:string|null, series_id:number, idx:number}|null} after
 * @param {number} limit runs, not samples
 * @returns {{runs: SeriesRun[], next: {owner_date, series_id, idx}|null}} */
export function scanSeries(sql, filter, after, limit)

/** The samples of a run as today's record rows, ids computed (async: SHA-256).
 * Times come from the run's file only when the caller passes its text (condition 4: per-sample
 * visibility for partly covered runs). @param {SeriesRun} run @param {{from?:number, text?:string}} [opts]
 * @returns {Promise<IndexedRecord[]>} */
export async function expandRun(run, opts)

/** Exact lookup (condition 2), visible only. @param {SqlStorage} sql @param {string} recordId
 * @returns {IndexedRecord|null} same shape as getRecord today */
export function locate(sql, recordId)

/** Which of these ids exist and are visible (replaces existing()). */
export function existing(sql, recordIds)
```

`SeriesRun` is the `series` row plus `idx_from` (where the cursor resumes inside the run).
Filter hints (metric, source, app, date range) apply to the run's columns. Time filters use
`first_start`/`last_end` to skip runs; partly covered runs are expanded and filtered per sample.

## Migration

Store migration 6 marks a store for backfill (meta `series_backfill`) when it has `records` rows.
The alarm then converts them file by file, in id order and about 2,000 records a step
(`backfillSeries`):

- A file whose every id recomputes from the file itself gets real runs.
- A file redacted before the series index has ids minted from a file that's gone. Each of its
  records becomes a run of one with `minting_artifact_id` NULL, and its stored id is the run's
  `record_id` (and its `record_lookup` row). Later redactions carry both forward.
- Files that already have runs (dual-written since #113) are skipped.
- Ids are hashed before the step's writes, and each file is re-read just before writing, so a
  delete that runs meanwhile leaves no orphan runs.

A store starts its backfill the first time it wakes after the deploy. Before sharing switches reads,
every store must be done, so the store sweep wakes inactive ones:

- `POST /v1/ops/store-sweep` (worker/cloud/store-sweep.js) wakes a page of stores in account id
  order and reports how many still have a backfill pending. It answers 404 unless
  `STORE_SWEEP_ENABLED=1` and the `Sweep <secret>` header matches `STORE_SWEEP_SECRET`. It returns
  counts only.
- `scripts/store-sweep.js` repeats whole passes until no store is pending. On staging, run
  `node scripts/staging.js sweep`; the secret is generated into `.local/staging/secrets.json`.
- On production it's an owner step: set the variable and the secret, run the script with
  `STORE_SWEEP_ORIGIN` and `STORE_SWEEP_SECRET`, then turn the variable off again.

## Agreed with sharing (review of this document)

- The cursor is `(owner_date, series_id, idx)`, with NULL `owner_date` ordered last. Any run split
  or drop bumps the store revision in the same transaction, so cursors from before it expire.
- `maxScan` counts runs read plus samples expanded.
- Share windows never force expansion. Only a time filter that cuts a run does.
- Per-sample times come from the file. Measure the R2 reads this costs before adding a
  `series.times` column.
- `locate` and `existing` keep today's row shape, and `existing` is one batched query.

## Bounds and runs of one (second migration)

Reads use `first_start`/`last_end` to skip runs that a time filter can't match, and the catalog's
coverage comes from them, so they must bound every time of the run:

- Each is the earliest (or latest) of all non-null `start_time` **and** `end_time` values of the
  run's samples, so a sample with only an end (or only a start) is inside them.
- Times are compared by instant (`Date.parse`), not as strings, because offsets differ
  (`2026-03-10T01:00:00+02:00` is before `2026-03-10T00:30:00Z`). The stored value is the extreme
  value's original string. On a tie the string seen first stays. Times that don't parse compare as
  strings.
- A redaction gives each piece the bounds of its own surviving samples (their times come from the
  redaction's read of the file's records), not the old run's.

A run of one with `minting_artifact_id` NULL also stores its record id in `series.record_id`, so a
read goes from the run to the id without scanning `record_lookup`. The column is NULL for every
other run, so ordinary uploads write nothing more.

`seriesBoundsMigration` adds the column, empties `series` and `record_lookup`, and starts the
backfill again, which rebuilds every run from `records` with the new rules. Runs only exist on
staging so far. Until the backfill finishes, reads still use `records`.

## Dropping `records`

Since sharing's read switch (#166) nothing reads `records`, and since this change nothing writes
it. The series index is the only record index:

- **Upload.** `stageRecords` writes runs only. `artifact_metrics` (the catalog) is summed from the
  file's runs: one row per metric × source × detail level, `SUM(count)` records.
- **Delete plan.** Every field a selection names (date, app, metric) is shared by all samples of a
  run, so a run goes whole: the plan is a list of runs per file, and a file goes whole when its
  runs cover its record count.
- **Redaction.** The file's records (ids, locators, times) come from its runs, expanded from the
  bytes the redaction decrypts anyway. Ids are recomputed (condition 1) or, for a run of one with
  no minting file, read from `series.record_id`.
- **Citations.** Insights whose cited records are gone are found through `record_lookup`.
- **Backfill first.** A delete on a store with a backfill pending finishes the backfill before it
  plans, because `records` is then the only copy of the unconverted files. The backfill skips a
  file with no blob: deletes no longer clear its `records` rows.
- **The table goes** (with `records_artifact` and `records_date`) when the backfill finishes, and
  on every store wake when no backfill is pending (`dropRecordsTable`). Old migrations still name
  the table: a new store creates it and drops it on its first wake.
- **Fixture check.** `seriesCheck` no longer compares with `records`: every lookup row sits inside
  its run and recomputes, every run has `count` lookup rows, and each file's runs add up to its
  `record_count`.

Measured on synthetic data (node:sqlite, in-memory; scratch scripts, not committed):

| Step                                | With `records`        | Series only           |
| ----------------------------------- | --------------------- | --------------------- |
| Stage a 50,000-sample file          | ~220 ms, 100,001 rows | ~142 ms, 50,001 rows  |
| Redaction input, 50,000-sample file | ~20 ms (read rows)    | ~420 ms (parse + ids) |

Trade-off: a partial delete of a large file costs more CPU (about 0.4 s per 50,000 samples, once
per affected file, inside the delete job), and every upload costs less and stores half the rows.
Uploads happen many times a day; partial deletes are rare.

## Sealed values

A daily series (`GET /api/cloud/series`, the dashboard's charts and `myselfmd_daily_series`) needs
one small number per day, but each number lives in a whole Health.md day file: 0.2–34 MB on
production, 1.6 MB at the median. Reading a 30-day series fetched, decrypted and parsed every one of
those files (about 130 MB for 30 days, both sleep sources reading the same files), which took about
4 s with 2.9 s of CPU on production, and a year ran out of time (503 after 51 s).

A run of one (a record that isn't an array element: a day total like `/sleep/totalDuration`) whose
value is at most 1,024 bytes of JSON now keeps that value next to its run, in `series.sealed`:

- **Encrypted like its file.** AES-256-GCM with the account's data key, associated data
  `myselfmd-cloud:record-value:v1:<account>:<file>:<locator>` (crypto.js `sealRecordValue`). It
  holds `{v, s, e}`: the value and the record's start and end times, exactly as the file read gives
  them. Nothing is stored in plain text that wasn't before, destroying the data key makes these
  unreadable with the files, and a value moved to another run doesn't open there.
- **Written on upload.** The Worker seals while it indexes the bytes it is about to encrypt
  (routes.js `stageIndex`); array runs never carry a value.
- **Read without the file.** `ArtifactReader.expand` answers a run of one from its sealed value;
  `value` returns it. NULL, or a value that doesn't open, reads the file as before, so every answer
  is the file's answer. Deletes and redactions still read the files they change.
- **Deleted with its run.** The value is a column of the run, so whatever removes a run (a delete, a
  redaction, delete everything, a refused upload's staged rows) removes it. A redaction's new runs
  start with NULL.
- **Additive.** `seriesValuesSchema` adds the column on wake (no migration number, so other
  migrations aren't reordered); old code ignores it, so `wrangler rollback` is safe.

**Backfill** (`backfillSeriesValues`, in the alarm): runs stored before this have NULL. Adding the
column marks the store (meta `series_values_backfill`, the last file done, in artifact id order).
The alarm reads one file at a time, as a read would, seals its runs of one, and moves on, about 2 s
per alarm. A file whose step never finished (the store reset while reading it) is skipped, so one
file can't stop it; it stays on the file path. `SERIES_VALUES_BACKFILL` decides:

| Value          | Effect                                                                                    |
| -------------- | ----------------------------------------------------------------------------------------- |
| `off` or unset | nothing (uploads still seal)                                                              |
| `dry`          | on wake, logs `cloud series values plan`: files, runs and stored bytes left; no file read |
| `on`           | the alarm fills them in, logging `cloud series values backfill` per step                  |
| `clear`        | on wake, empties every sealed value and stops (the rollback; reads use the files)         |

**Failures and retries** (2026-12-28: on production one step threw from `SqlStorage.exec` while
it held a 33 MB file's bytes, text and parse tree, and the next step skipped that file):

- A file is now read for the backfill without the reader's caches (`valuesForSeal`), and only the
  small sealed strings outlive its parse, so nothing large is held while the store writes.
- A file that can't be read or written no longer stops the step: its error (name and message,
  never values) goes in the step's log line, its id in meta `series_values_failed`, and the step
  goes on. A file the crash marker skips is recorded the same way.
- `dry` logs `cloud series values state` once the backfill is done: files and runs of one still
  unsealed, the failed ids, and the first unsealed files with their day, runs and size.
- `SERIES_VALUES_RETRY=<file id>` (with `on`) seals that one file's unsealed runs of one once
  (meta `series_values_retried`), logging `cloud series values retry`; no other file is read or
  written. A reset during the retry is caught by the same marker.

Every series request logs `cloud series` with counts and milliseconds only (runs scanned, files
read and their bytes, parse time, values answered sealed), never values.

Trade-offs: an upload parses its JSON once more to take the values (about 1 ms for 1.5 MB, 22 ms for
33 MB, next to 10–196 ms of indexing) and seals a few dozen of them; a store keeps about 60 bytes
more per run of one. Checked by `npm run verify:series-values` (synthetic data: the same answers as
the files for daily names, raw metrics and every record, re-sent and partial days, deletes by date,
metric and everything, a refused upload over the quota, no plain values, the backfill's modes).
Measured with `node scripts/measure-daily-series.js`.
