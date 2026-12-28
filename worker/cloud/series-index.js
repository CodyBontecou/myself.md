// Per-series record index, write half (docs/cloud/series-index.md). Consecutive array elements of
// one file that share every indexed field but their index are one `series` run; each sample keeps
// one `record_lookup` row for exact lookup by id. Written next to `records` until reads switch.
import { createHash } from 'node:crypto';
import { recordIdentity } from '../../core/agent-data-records.js';
import { sorted } from '../../core/collections.js';

/** @typedef {{exec: (query: string, ...bindings: Array<string|number|null|Uint8Array>) => {toArray(): Record<string, any>[], one(): Record<string, any>}}} SqlLike */
/** @typedef {import('./owner-index.js').StagedRecord} StagedRecord */

/** Store migration step (appended to store.js `migrations`). */
export const seriesMigration = `CREATE TABLE series(
     series_id INTEGER PRIMARY KEY, artifact_id TEXT NOT NULL, minting_artifact_id TEXT,
     app TEXT NOT NULL, metric_ids TEXT NOT NULL, source_id TEXT NOT NULL, schema TEXT NOT NULL,
     schema_version INTEGER, detail_level TEXT NOT NULL, capture_status TEXT NOT NULL,
     owner_date TEXT, pointer TEXT NOT NULL, idx_base INTEGER, count INTEGER NOT NULL,
     first_start TEXT, last_end TEXT, byte_length INTEGER NOT NULL);
   CREATE INDEX series_date ON series(owner_date, series_id);
   CREATE INDEX series_artifact ON series(artifact_id);
   CREATE TABLE record_lookup(
     record_id TEXT PRIMARY KEY, series_id INTEGER NOT NULL, idx INTEGER NOT NULL) WITHOUT ROWID;`;

/** The array pointer and index of an array element's locator, else null.
 * @param {StagedRecord['locator']} locator */
function element(locator) {
  if (locator.type !== 'json_pointer') return null;
  const match = /^(.*)\/(0|[1-9]\d*)$/.exec(locator.pointer);
  return match ? { pointer: String(match[1]), idx: Number(match[2]) } : null;
}

/** Fields every sample of a run shares. @param {string} app @param {StagedRecord} record */
const runKey = (app, record) =>
  JSON.stringify([
    app,
    record.metric_ids,
    record.source_id,
    record.schema,
    record.schema_version,
    record.detail_level,
    record.capture_status,
    record.owner_date,
  ]);

/** Later migration: a run of one with no minting file names its record (`record_id`), so reads go
 * from a run to its id without scanning `record_lookup`; and `first_start`/`last_end` bound every
 * start and end time of a run by instant. Existing runs are rebuilt by the backfill. */
export const seriesBoundsMigration = `ALTER TABLE series ADD COLUMN record_id TEXT;
   DELETE FROM record_lookup;
   DELETE FROM series;
   INSERT OR REPLACE INTO meta(key, value)
     SELECT 'series_backfill', '' WHERE EXISTS (SELECT 1 FROM records);`;

/** Record values up to this many bytes (their JSON) are sealed next to their run of one. */
export const sealedValueLimit = 1024;

/** Whether a staged record is a run of one on its own (not an array element): only those carry a
 * sealed value. @param {StagedRecord['locator']} locator */
export const runOfOne = (locator) => element(locator) === null;

/**
 * Sealed values (docs/cloud/series-index.md, "Sealed values"): a run of one may keep its small
 * value, encrypted like its file (crypto.js sealRecordValue), so reads needn't open the file.
 * Additive and idempotent, run on every wake like the other schema functions, so it doesn't take
 * a migration number: old code ignores the column, and NULL always means "read the file". Adding
 * it starts the backfill (`backfillSeriesValues`) for the runs already stored.
 * @param {SqlLike} sql
 */
export function seriesValuesSchema(sql) {
  const columns = sql.exec('PRAGMA table_info(series)').toArray();
  if (!columns.length || columns.some((column) => column.name === 'sealed')) return;
  sql.exec('ALTER TABLE series ADD COLUMN sealed BLOB');
  sql.exec(
    `INSERT OR REPLACE INTO meta(key, value)
     SELECT 'series_values_backfill', '' WHERE EXISTS (SELECT 1 FROM series)`,
  );
}

/** The earlier (`sign` -1) or later (1) time by instant, keeping the original string. On a tie the
 * one already held stays. Times that don't parse compare as strings, as before.
 * @param {string|null} a @param {string|null} b @param {1|-1} sign */
function pick(a, b, sign) {
  if (a === null) return b;
  if (b === null) return a;
  const [ta, tb] = [Date.parse(a), Date.parse(b)];
  const later = Number.isNaN(ta) || Number.isNaN(tb) ? b > a : tb > ta;
  const earlier = Number.isNaN(ta) || Number.isNaN(tb) ? b < a : tb < ta;
  return (sign < 0 ? earlier : later) ? b : a;
}

/** A run's bounds widened by one sample: earliest and latest of every non-null start and end.
 * @param {{first:string|null, last:string|null}} bounds @param {{start_time:string|null, end_time:string|null}} sample */
const widen = (bounds, sample) => ({
  first: pick(pick(bounds.first, sample.start_time, -1), sample.end_time, -1),
  last: pick(pick(bounds.last, sample.start_time, 1), sample.end_time, 1),
});

/**
 * Index one staged batch of a new file (idempotent: samples already looked up are skipped). A run
 * continues the file's last run when the batch picks up where it ended. Every id here was minted
 * from `artifactId` (routes.js), so a run's ids are recomputable from it. With `minting` null
 * (ids that don't recompute from any file this store still knows, see backfillSeries) every record
 * is a run of one and its id lives only in `record_lookup`.
 * @param {SqlLike} sql @param {string} artifactId @param {string} app @param {readonly StagedRecord[]} records
 * @param {string|null} [minting]
 */
export function stageSeries(sql, artifactId, app, records, minting = artifactId) {
  /** @type {Set<string>} */
  const known = new Set();
  for (let at = 0; at < records.length; at += 100) {
    const ids = records.slice(at, at + 100).map((record) => record.record_id);
    for (const row of sql
      .exec(
        `SELECT record_id FROM record_lookup WHERE record_id IN (${ids.map(() => '?').join(',')})`,
        ...ids,
      )
      .toArray())
      known.add(String(row.record_id));
  }
  const last = sql
    .exec('SELECT * FROM series WHERE artifact_id=? ORDER BY series_id DESC LIMIT 1', artifactId)
    .toArray()[0];
  /** @type {{id:number|null, key:string, pointer:string, base:number|null, count:number, first:string|null, last:string|null, bytes:number, record:StagedRecord|null, samples:Array<{id:string, idx:number}>}|null} */
  let run = last
    ? {
        id: Number(last.series_id),
        key: JSON.stringify([
          String(last.app),
          JSON.parse(String(last.metric_ids)),
          String(last.source_id),
          String(last.schema),
          last.schema_version === null ? null : Number(last.schema_version),
          String(last.detail_level),
          String(last.capture_status),
          last.owner_date === null ? null : String(last.owner_date),
        ]),
        pointer: String(last.pointer),
        base: last.idx_base === null ? null : Number(last.idx_base),
        count: Number(last.count),
        first: last.first_start === null ? null : String(last.first_start),
        last: last.last_end === null ? null : String(last.last_end),
        bytes: Number(last.byte_length),
        record: null,
        samples: [],
      }
    : null;
  /** @type {NonNullable<typeof run>[]} */
  const runs = [];
  for (const record of records) {
    if (known.has(record.record_id)) {
      if (run) runs.push(run);
      run = null;
      continue;
    }
    known.add(record.record_id);
    const at = minting === null ? null : element(record.locator);
    const key = runKey(app, record);
    if (
      run &&
      at &&
      run.base !== null &&
      run.key === key &&
      run.pointer === at.pointer &&
      run.base + run.count === at.idx
    ) {
      run.count += 1;
      ({ first: run.first, last: run.last } = widen(run, record));
      run.bytes += record.byte_length;
      run.samples.push({ id: record.record_id, idx: at.idx });
      continue;
    }
    if (run) runs.push(run);
    run = {
      id: null,
      key,
      pointer: at ? at.pointer : JSON.stringify(record.locator),
      base: at ? at.idx : null,
      count: 1,
      ...widen({ first: null, last: null }, record),
      bytes: record.byte_length,
      record,
      samples: [{ id: record.record_id, idx: at ? at.idx : 0 }],
    };
  }
  if (run) runs.push(run);
  for (const item of runs) {
    if (item.samples.length === 0) continue;
    if (item.id === null) {
      const record = /** @type {StagedRecord} */ (item.record);
      item.id = Number(
        sql
          .exec(
            `INSERT INTO series(artifact_id,minting_artifact_id,app,metric_ids,source_id,schema,schema_version,detail_level,capture_status,owner_date,pointer,idx_base,count,first_start,last_end,byte_length,record_id,sealed)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING series_id`,
            artifactId,
            minting,
            app,
            JSON.stringify(record.metric_ids),
            record.source_id,
            record.schema,
            record.schema_version,
            record.detail_level,
            record.capture_status,
            record.owner_date,
            item.pointer,
            item.base,
            item.count,
            item.first,
            item.last,
            item.bytes,
            minting === null ? record.record_id : null,
            // Only a run of one keeps a value; an array run never does.
            item.base === null ? (record.sealed ?? null) : null,
          )
          .one().series_id,
      );
    } else
      sql.exec(
        'UPDATE series SET count=?, first_start=?, last_end=?, byte_length=? WHERE series_id=?',
        item.count,
        item.first,
        item.last,
        item.bytes,
        item.id,
      );
    for (const sample of item.samples)
      sql.exec('INSERT INTO record_lookup VALUES(?,?,?)', sample.id, item.id, sample.idx);
  }
}

/** Remove a file's runs and their lookup rows, each run by id or by the scan (`byIdFactor`).
 * @param {SqlLike} sql @param {string} artifactId @param {number} [scanFactor] tests pass 0 */
export function dropSeries(sql, artifactId, scanFactor = byIdFactor) {
  const stored = storedSamples(sql);
  for (const row of sql.exec('SELECT * FROM series WHERE artifact_id=?', artifactId).toArray()) {
    const seriesId = Number(row.series_id);
    if (stored < scanFactor * Number(row.count)) {
      sql.exec('DELETE FROM record_lookup WHERE series_id=?', seriesId);
      continue;
    }
    let removed = 0;
    const samples = runSamples(row);
    // 99 ids and the series id: a Durable Object statement takes at most 100 bound values.
    for (let at = 0; at < samples.length; at += 99) {
      const batch = samples.slice(at, at + 99).map((sample) => sample.id);
      removed += sql
        .exec(
          `DELETE FROM record_lookup WHERE series_id=? AND record_id IN (${batch.map(() => '?').join(',')}) RETURNING 1`,
          seriesId,
          ...batch,
        )
        .toArray().length;
    }
    // Ids that don't account for the run: the rest of its rows go by the scan.
    if (removed < Number(row.count))
      sql.exec('DELETE FROM record_lookup WHERE series_id=?', seriesId);
  }
  sql.exec('DELETE FROM series WHERE artifact_id=?', artifactId);
}

/**
 * Finding a run's lookup rows: `record_lookup` has no index on series_id (one write per sample on
 * upload), so `WHERE series_id=?` reads every sample stored, while going by recomputed id costs a
 * statement per 99 samples. On staging (a Durable Object) the scan cost about 0.3 µs per sample
 * stored and ids about 50 µs per sample of the run, so a run goes by id only when everything
 * stored is at least this many times its size.
 */
const byIdFactor = 100;

/** Samples stored, from the runs (no scan of record_lookup). @param {SqlLike} sql */
function storedSamples(sql) {
  return Number(sql.exec('SELECT coalesce(sum(count), 0) n FROM series').one().n);
}
/**
 * A run's samples, ids recomputed from the run alone (no file read): a minting file, pointer and
 * index give each id, the way `expand` does; a run of one without a minting file names its id.
 * @param {Record<string, any>} row a `series` row
 * @returns {Array<{id:string, idx:number}>}
 */
function runSamples(row) {
  if (row.minting_artifact_id === null)
    return row.record_id === null
      ? []
      : [{ id: String(row.record_id), idx: Number(row.idx_base ?? 0) }];
  const metricIds = JSON.parse(String(row.metric_ids));
  const first = row.idx_base === null ? 0 : Number(row.idx_base);
  /** @type {Array<{id:string, idx:number}>} */
  const out = [];
  for (let idx = first; idx < first + Number(row.count); idx += 1) {
    /** @type {import('../../core/agent-data-records.js').RecordLocator} */
    const locator =
      row.idx_base === null
        ? JSON.parse(String(row.pointer))
        : { type: 'json_pointer', pointer: `${row.pointer}/${idx}` };
    const id = createHash('sha256')
      .update(recordIdentity(String(row.minting_artifact_id), locator, metricIds))
      .digest('hex');
    out.push({ id, idx });
  }
  return out;
}

/**
 * A run's lookup rows. `record_lookup` has no index on series_id (one write per sample on upload),
 * so `WHERE series_id=?` reads every sample the person has stored: with a year of detailed data
 * that is about a second per run. The ids are recomputed from the run (`runSamples`) and checked
 * by primary key instead; only if they don't account for every row does the run fall back to the
 * scan, so a run written some other way still comes out whole.
 * @param {SqlLike} sql @param {Record<string, any>} row a `series` row
 * @param {number} stored samples stored (`storedSamples`) @param {number} scanFactor
 * @returns {Array<{id:string, idx:number}>}
 */
function lookupSamples(sql, row, stored, scanFactor) {
  const seriesId = Number(row.series_id);
  const computed = stored < scanFactor * Number(row.count) ? [] : runSamples(row);
  let found = 0;
  // 99 ids and the series id: a Durable Object statement takes at most 100 bound values.
  for (let at = 0; at < computed.length; at += 99) {
    const batch = computed.slice(at, at + 99).map((sample) => sample.id);
    found += sql
      .exec(
        `SELECT 1 FROM record_lookup WHERE series_id=? AND record_id IN (${batch.map(() => '?').join(',')})`,
        seriesId,
        ...batch,
      )
      .toArray().length;
  }
  if (computed.length && found === computed.length && found === Number(row.count)) return computed;
  return sql
    .exec('SELECT record_id, idx FROM record_lookup WHERE series_id=? ORDER BY idx', seriesId)
    .toArray()
    .map((sample) => ({ id: String(sample.record_id), idx: Number(sample.idx) }));
}

/** Delete lookup rows by record id, 100 at a time. @param {SqlLike} sql @param {readonly string[]} ids */
function deleteLookup(sql, ids) {
  for (let at = 0; at < ids.length; at += 100) {
    const batch = ids.slice(at, at + 100);
    sql.exec(
      `DELETE FROM record_lookup WHERE record_id IN (${batch.map(() => '?').join(',')})`,
      ...batch,
    );
  }
}

/**
 * A redaction: the surviving samples move to the redacted file, every other sample's lookup row
 * goes, and each run splits around the removed indices. New runs keep the minting file and
 * pointer, so the survivors' ids still recompute. Runs of one keep their row and its `record_id`.
 * Each piece's bounds come from its own samples' times (`times`, by record id).
 * @param {SqlLike} sql @param {string} artifactId @param {string} redactedId @param {readonly string[]} survivors
 * @param {ReadonlyMap<string, {start_time:string|null, end_time:string|null}>} times
 * @param {ReadonlyMap<number, ReadonlyArray<{id:string, idx:number}>>} [known] each run's samples
 *   in index order, when the caller has them (the redaction expanded the file): lookup rows are
 *   then changed by record id without recomputing them (`lookupSamples` otherwise).
 * @param {number} [scanFactor] see `byIdFactor` (tests pass 0 to always go by id)
 */
export function redactSeries(
  sql,
  artifactId,
  redactedId,
  survivors,
  times,
  known,
  scanFactor = byIdFactor,
) {
  const keep = new Set(survivors);
  const stored = known ? 0 : storedSamples(sql);
  const runs = sql.exec('SELECT * FROM series WHERE artifact_id=?', artifactId).toArray();
  for (const row of runs) {
    const seriesId = Number(row.series_id);
    const given = known?.get(seriesId);
    const samples = given ? [...given] : lookupSamples(sql, row, stored, scanFactor);
    deleteLookup(
      sql,
      samples.filter((sample) => !keep.has(sample.id)).map((sample) => sample.id),
    );
    sql.exec('DELETE FROM series WHERE series_id=?', seriesId);
    /** @type {Array<Array<{id:string, idx:number}>>} */
    const pieces = [];
    for (const sample of samples) {
      if (!keep.has(sample.id)) continue;
      const piece = pieces.at(-1);
      const previous = piece?.at(-1);
      if (piece && previous && previous.idx + 1 === sample.idx) piece.push(sample);
      else pieces.push([sample]);
    }
    for (const piece of pieces) {
      const share = piece.length / Math.max(samples.length, 1);
      const bounds = piece.reduce(
        (held, sample) => widen(held, times.get(sample.id) ?? { start_time: null, end_time: null }),
        /** @type {{first:string|null, last:string|null}} */ ({ first: null, last: null }),
      );
      const created = Number(
        sql
          .exec(
            `INSERT INTO series(artifact_id,minting_artifact_id,app,metric_ids,source_id,schema,schema_version,detail_level,capture_status,owner_date,pointer,idx_base,count,first_start,last_end,byte_length,record_id)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING series_id`,
            redactedId,
            row.minting_artifact_id,
            row.app,
            row.metric_ids,
            row.source_id,
            row.schema,
            row.schema_version,
            row.detail_level,
            row.capture_status,
            row.owner_date,
            row.pointer,
            row.idx_base === null ? null : (piece[0]?.idx ?? 0),
            piece.length,
            bounds.first,
            bounds.last,
            // A piece's own size needs its bytes; a share of the run's stands in.
            Math.round(Number(row.byte_length) * share),
            row.minting_artifact_id === null ? (piece[0]?.id ?? null) : null,
          )
          .one().series_id,
      );
      // 99 ids and the new series id per statement (at most 100 bound values). Not json_each: on
      // a Durable Object that ran out of memory (SQLITE_NOMEM) in a month's delete.
      for (let at = 0; at < piece.length; at += 99) {
        const batch = piece.slice(at, at + 99).map((sample) => sample.id);
        sql.exec(
          `UPDATE record_lookup SET series_id=? WHERE record_id IN (${batch.map(() => '?').join(',')})`,
          created,
          ...batch,
        );
      }
    }
  }
}

/**
 * Fixture check of conditions 1, 2 and 5, from the index alone: every lookup row sits in a run of
 * its file at an index inside the run, its id recomputes from the run (or is the run's stored id),
 * each run has exactly `count` lookup rows, and each stored file's runs add up to its record count.
 * @param {SqlLike} sql @param {(text: string) => Promise<string>} sha256Hex
 */
export async function seriesCheck(sql, sha256Hex) {
  const rows = sql
    .exec(
      `SELECT l.record_id, l.idx, s.series_id, s.minting_artifact_id, s.record_id run_record,
         s.pointer, s.idx_base, s.count, s.metric_ids
       FROM record_lookup l LEFT JOIN series s ON s.series_id = l.series_id`,
    )
    .toArray();
  /** @type {string[]} */
  const problems = [];
  const recomputed = await Promise.all(
    rows.map((row) => {
      if (row.series_id === null) return Promise.resolve(null);
      // A run of one with no minting file: its id is the stored one (backfillSeries).
      if (row.minting_artifact_id === null)
        return Promise.resolve(row.idx_base === null ? String(row.run_record) : null);
      const locator =
        row.idx_base === null
          ? JSON.parse(String(row.pointer))
          : { type: 'json_pointer', pointer: `${String(row.pointer)}/${Number(row.idx)}` };
      return sha256Hex(
        recordIdentity(
          String(row.minting_artifact_id),
          locator,
          JSON.parse(String(row.metric_ids)),
        ),
      );
    }),
  );
  rows.forEach((row, index) => {
    const id = String(row.record_id).slice(0, 12);
    const first = row.idx_base === null ? 0 : Number(row.idx_base);
    if (row.series_id === null) problems.push(`${id}: no run`);
    else if (Number(row.idx) < first || Number(row.idx) >= first + Number(row.count))
      problems.push(`${id}: outside its run`);
    else if (recomputed[index] !== row.record_id) problems.push(`${id}: id does not recompute`);
  });
  const miscounted = Number(
    sql
      .exec(
        `SELECT COUNT(*) n FROM series s
         WHERE s.count <> (SELECT COUNT(*) FROM record_lookup l WHERE l.series_id = s.series_id)`,
      )
      .one().n,
  );
  if (miscounted) problems.push(`${miscounted} runs whose samples don't match their count`);
  const files = Number(
    sql
      .exec(
        `SELECT COUNT(*) n FROM blobs b
         WHERE b.record_count <> (SELECT coalesce(SUM(count), 0) FROM series s WHERE s.artifact_id = b.sha256)`,
      )
      .one().n,
  );
  if (files) problems.push(`${files} files whose runs don't add up to their records`);
  const runs = Number(sql.exec('SELECT COUNT(*) n FROM series').one().n);
  return { records: rows.length, runs, problems: problems.slice(0, 20) };
}

/** Backfill (docs/cloud/series-index.md, migration): files indexed before the series index have
 * `records` rows only. Pending while meta `series_backfill` exists; its value is the last file done.
 * @param {SqlLike} sql */
export function seriesBackfillPending(sql) {
  return sql.exec("SELECT 1 FROM meta WHERE key='series_backfill'").toArray().length > 0;
}

/**
 * One backfill step: up to about `budget` records, file by file in id order. A file gets runs when
 * every record id recomputes from the file itself; otherwise (it was redacted before the series
 * index, so its minting file is gone) each record is a run of one with its stored id. Files that
 * already have runs (dual-written) are skipped. Call inside one transaction per step.
 * @param {SqlLike} sql @param {(text: string) => Promise<string>} sha256Hex @param {number} [budget]
 * @returns {Promise<{files:number, records:number, done:boolean}>}
 */
export async function backfillSeries(sql, sha256Hex, budget = 2000) {
  const cursor = sql.exec("SELECT value FROM meta WHERE key='series_backfill'").toArray()[0];
  if (!cursor) return { files: 0, records: 0, done: true };
  let after = String(cursor.value);
  let files = 0;
  let records = 0;
  /** @type {Array<{artifactId:string, app:string, rows:StagedRecord[], minting:string|null}>} */
  const plans = [];
  for (;;) {
    const next = sql
      .exec(
        'SELECT artifact_id FROM records WHERE artifact_id > ? ORDER BY artifact_id LIMIT 1',
        after,
      )
      .toArray()[0];
    if (!next) break;
    const artifactId = String(next.artifact_id);
    after = artifactId;
    if (sql.exec('SELECT 1 FROM series WHERE artifact_id=? LIMIT 1', artifactId).toArray().length)
      continue;
    // Deletes no longer touch `records`: a file that's gone keeps its rows until the table goes.
    if (!sql.exec('SELECT 1 FROM blobs WHERE sha256=?', artifactId).toArray().length) continue;
    const rows = sql
      .exec('SELECT * FROM records WHERE artifact_id=?', artifactId)
      .toArray()
      .map((row) => ({
        record_id: String(row.record_id),
        locator: JSON.parse(String(row.locator)),
        metric_ids: JSON.parse(String(row.metric_ids)),
        source_id: String(row.source_id),
        schema: String(row.schema),
        schema_version: row.schema_version === null ? null : Number(row.schema_version),
        detail_level: String(row.detail_level),
        capture_status: String(row.capture_status),
        owner_date: row.owner_date === null ? null : String(row.owner_date),
        start_time: row.start_time === null ? null : String(row.start_time),
        end_time: row.end_time === null ? null : String(row.end_time),
        byte_length: Number(row.byte_length),
        app: String(row.app),
      }));
    plans.push({
      artifactId,
      app: rows[0]?.app ?? '',
      rows: /** @type {StagedRecord[]} */ (/** @type {unknown} */ (inDocumentOrder(rows))),
      minting: artifactId,
    });
    files += 1;
    records += rows.length;
    if (records >= budget) break;
  }
  for (const plan of plans) {
    // oxlint-disable-next-line no-await-in-loop -- a step's files, hashed one after another
    const ids = await Promise.all(
      plan.rows.map((row) =>
        sha256Hex(recordIdentity(plan.artifactId, row.locator, row.metric_ids)),
      ),
    );
    if (ids.some((id, index) => id !== plan.rows[index]?.record_id)) plan.minting = null;
  }
  // No await from here on: the store commits these writes together. Re-read each file, since a
  // delete may have run while ids were hashed.
  for (const plan of plans) {
    if (
      sql.exec('SELECT 1 FROM series WHERE artifact_id=? LIMIT 1', plan.artifactId).toArray().length
    )
      continue;
    const still = new Set(
      sql
        .exec('SELECT record_id FROM records WHERE artifact_id=?', plan.artifactId)
        .toArray()
        .map((row) => String(row.record_id)),
    );
    const rows = plan.rows.filter((row) => still.has(row.record_id));
    if (rows.length) stageSeries(sql, plan.artifactId, plan.app, rows, plan.minting);
  }
  const more = sql
    .exec('SELECT 1 FROM records WHERE artifact_id > ? LIMIT 1', after)
    .toArray().length;
  if (more) sql.exec("UPDATE meta SET value=? WHERE key='series_backfill'", after);
  else {
    sql.exec("DELETE FROM meta WHERE key='series_backfill'");
    dropRecordsTable(sql);
  }
  return { files, records, done: !more };
}

/** The `records` table, once nothing needs it: no backfill is pending (series-index.md). Reads
 * and writes use the series index only; the table stayed for the backfill. Safe to repeat.
 * @param {SqlLike} sql */
export function dropRecordsTable(sql) {
  if (seriesBackfillPending(sql)) return;
  sql.exec(
    'DROP INDEX IF EXISTS records_artifact; DROP INDEX IF EXISTS records_date; DROP TABLE IF EXISTS records;',
  );
}

/** Where a record sorts: array elements by pointer then index, other records after by locator.
 * @param {{locator:{type:string, pointer?:string, line?:number}}} row */
function documentKey(row) {
  const at = row.locator.type === 'json_pointer' ? element(/** @type {any} */ (row.locator)) : null;
  return at
    ? { pointer: at.pointer, idx: at.idx }
    : { pointer: JSON.stringify(row.locator), idx: -1 };
}

/** Array elements by pointer then numeric index, so consecutive elements form runs.
 * @template {{locator:{type:string, pointer?:string, line?:number}}} T @param {T[]} rows */
function inDocumentOrder(rows) {
  return sorted(
    rows.map((row) => ({ row, at: documentKey(row) })),
    (a, b) =>
      a.at.pointer < b.at.pointer ? -1 : a.at.pointer > b.at.pointer ? 1 : a.at.idx - b.at.idx,
  ).map((item) => item.row);
}
