// The write half of the per-series index (worker/cloud/series-index.js, docs/cloud/series-index.md):
// runs continue across staging batches, restaging is idempotent, redaction splits runs and keeps
// the survivors' ids, and every id recomputes from its run. Fictional records; in-memory SQLite.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { recordIdentity } from '../core/agent-data-records.js';

/** @param {string} path @returns {Promise<any>} */
const workerModule = (path) => import(new URL(path, import.meta.url).href);
const {
  backfillSeries,
  dropSeries,
  redactSeries,
  seriesBackfillPending,
  seriesBoundsMigration,
  seriesCheck,
  seriesMigration,
  stageSeries,
} = await workerModule('../worker/cloud/series-index.js');

const db = new DatabaseSync(':memory:');
const sql = {
  /** @param {string} query @param {Array<string|number|null>} bindings */
  exec(query, ...bindings) {
    if (bindings.length === 0 && /;\s*\S/.test(query.trim().replace(/;$/, ''))) {
      db.exec(query);
      return { toArray: () => [], one: () => undefined };
    }
    const rows = /** @type {any[]} */ (db.prepare(query).all(...bindings));
    return { toArray: () => rows, one: () => rows[0] };
  },
};
db.exec(`CREATE TABLE records(record_id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL,
  app TEXT, metric_ids TEXT, source_id TEXT, schema TEXT, schema_version INTEGER,
  detail_level TEXT, owner_date TEXT, start_time TEXT, end_time TEXT, capture_status TEXT,
  locator TEXT, byte_length INTEGER)`);
db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)');
sql.exec(seriesMigration);
sql.exec(seriesBoundsMigration);

/** @param {string} text */
const hex = (text) => createHash('sha256').update(text).digest('hex');
const hash = async (/** @type {string} */ text) => hex(text);
const metrics = ['sample.metric#/heart_rate'];

/** Staged records of one file, as routes.js mints them. @param {string} artifact @param {string} pointer @param {number[]} indices @param {{date?:string}} [options] */
const samples = (artifact, pointer, indices, { date = '2026-03-10' } = {}) =>
  indices.map((idx) => {
    const locator = { type: 'json_pointer', pointer: `${pointer}/${idx}` };
    return {
      record_id: hex(recordIdentity(artifact, /** @type {any} */ (locator), metrics)),
      locator,
      metric_ids: metrics,
      source_id: 'sample-watch',
      schema: 'sample.schema',
      schema_version: 1,
      detail_level: 'common',
      capture_status: 'complete',
      owner_date: date,
      start_time: `2026-03-10T00:${String(idx).padStart(2, '0')}:00Z`,
      end_time: `2026-03-10T00:${String(idx).padStart(2, '0')}:30Z`,
      byte_length: 20,
    };
  });
/** Stage like store.stageRecords: `records` rows and the series index together. @param {string} artifact @param {any[]} batch */
function stage(artifact, batch) {
  for (const record of batch) insertRecord(artifact, record);
  stageSeries(sql, artifact, 'sample_app', batch);
}
/** A `records` row as store.stageRecords writes it. @param {string} artifact @param {any} record */
function insertRecord(artifact, record) {
  db.prepare('INSERT OR IGNORE INTO records VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    record.record_id,
    artifact,
    'sample_app',
    JSON.stringify(record.metric_ids),
    record.source_id,
    record.schema,
    record.schema_version,
    record.detail_level,
    record.owner_date,
    record.start_time,
    record.end_time,
    record.capture_status,
    JSON.stringify(record.locator),
    record.byte_length,
  );
}
/** The record id of a run of one. @param {number} seriesId */
const lookupOf = (seriesId) =>
  db.prepare('SELECT record_id FROM record_lookup WHERE series_id=?').get(seriesId)?.record_id;
const runs = () =>
  /** @type {any[]} */ (db.prepare('SELECT * FROM series ORDER BY series_id').all());

// 50 samples in two batches make one run; a scalar record is a run of one.
const file = 'a'.repeat(64);
const all = samples(
  file,
  '/metrics/heart_rate',
  Array.from({ length: 50 }, (_, i) => i),
);
stage(file, all.slice(0, 30));
stage(file, all.slice(30));
const scalar = {
  ...samples(file, '/activity', [0])[0],
  locator: { type: 'json_pointer', pointer: '/activity/steps' },
};
scalar.record_id = hex(recordIdentity(file, /** @type {any} */ (scalar.locator), metrics));
stage(file, [scalar]);
assert.deepEqual(
  runs().map((r) => [r.idx_base, r.count]),
  [
    [0, 50],
    [null, 1],
  ],
);
assert.equal(runs()[0]?.first_start, '2026-03-10T00:00:00Z');
assert.equal(runs()[0]?.last_end, '2026-03-10T00:49:30Z');
assert.equal(runs()[0]?.byte_length, 1000);

// Restaging the same batch writes nothing.
stage(file, all.slice(0, 30));
assert.equal(runs().length, 2);
assert.equal(db.prepare('SELECT COUNT(*) n FROM record_lookup').get()?.n, 51);
assert.deepEqual((await seriesCheck(sql, hash)).problems, []);

// A gap, another date or another metric starts a new run.
const other = 'b'.repeat(64);
stage(other, [
  ...samples(other, '/x', [0, 1, 3]),
  ...samples(other, '/x', [4], { date: '2026-03-11' }),
]);
assert.deepEqual(
  runs()
    .filter((r) => r.artifact_id === other)
    .map((r) => [r.idx_base, r.count]),
  [
    [0, 2],
    [3, 1],
    [4, 1],
  ],
);

// Bounds cover every start and end time by instant: an end with no start counts, and offsets are
// compared as times, not strings. On a tie the first string seen stays.
const timed = '9'.repeat(64);
const times = [
  ['2026-03-10T00:30:00Z', '2026-03-10T02:30:00+02:00'],
  [null, '2026-03-10T01:00:00+02:00'],
  ['2026-03-10T00:40:00Z', '2026-03-10T00:50:00Z'],
  [null, '2026-03-10T02:50:00+02:00'],
];
stage(
  timed,
  samples(timed, '/t', [0, 1, 2, 3]).map((record, index) =>
    Object.assign(record, {
      start_time: times[index]?.[0] ?? null,
      end_time: times[index]?.[1] ?? null,
    }),
  ),
);
assert.deepEqual(
  runs()
    .filter((r) => r.artifact_id === timed)
    .map((r) => [r.count, r.first_start, r.last_end, r.record_id]),
  [[4, '2026-03-10T01:00:00+02:00', '2026-03-10T00:50:00Z', null]],
);
db.prepare('DELETE FROM records WHERE artifact_id=?').run(timed);
dropSeries(sql, timed);

// Redaction removes samples 10–19 and 40: the run splits in three, ids keep recomputing.
const redacted = 'c'.repeat(64);
const removed = new Set([...all.slice(10, 20), all[40]].map((r) => r?.record_id));
const survivors = [...all, scalar].map((r) => r.record_id).filter((id) => !removed.has(id));
db.prepare(
  `UPDATE records SET artifact_id=? WHERE record_id IN (SELECT value FROM json_each(?))`,
).run(redacted, JSON.stringify(survivors));
db.prepare('DELETE FROM records WHERE artifact_id=?').run(file);
redactSeries(
  sql,
  file,
  redacted,
  survivors,
  new Map([...all, scalar].map((record) => [record.record_id, record])),
);
assert.deepEqual(
  runs()
    .filter((r) => r.artifact_id === redacted)
    .map((r) => [r.minting_artifact_id, r.idx_base, r.count, r.first_start, r.last_end]),
  [
    [file, 0, 10, '2026-03-10T00:00:00Z', '2026-03-10T00:09:30Z'],
    [file, 20, 20, '2026-03-10T00:20:00Z', '2026-03-10T00:39:30Z'],
    [file, 41, 9, '2026-03-10T00:41:00Z', '2026-03-10T00:49:30Z'],
    [file, null, 1, scalar.start_time, scalar.end_time],
  ],
  'each piece is bounded by its own samples',
);
assert.equal(runs().filter((r) => r.artifact_id === file).length, 0);
assert.deepEqual((await seriesCheck(sql, hash)).problems, []);

// A wrong id or a missing lookup row is reported.
insertRecord(redacted, { ...scalar, record_id: 'f'.repeat(64) });
assert.deepEqual((await seriesCheck(sql, hash)).problems, [`${'f'.repeat(12)}: no lookup row`]);
db.prepare('DELETE FROM records WHERE record_id=?').run('f'.repeat(64));

// Dropping a file removes its runs and lookup rows.
db.prepare('DELETE FROM records WHERE artifact_id=?').run(redacted);
dropSeries(sql, redacted);
db.prepare('DELETE FROM records WHERE artifact_id=?').run(other);
dropSeries(sql, other);
assert.equal(db.prepare('SELECT COUNT(*) n FROM record_lookup').get()?.n, 0);
assert.equal(runs().length, 0);
// Backfill: files with `records` rows only (indexed before the series index). A file minted from
// itself gets runs; one whose ids came from a file that's gone (redacted before) gets runs of one;
// a dual-written file is left alone. Small budget: several steps.
const old = 'd'.repeat(64);
const shuffled = samples(old, '/metrics/heart_rate', [5, 0, 3, 1, 4, 2]);
for (const record of shuffled) insertRecord(old, record);
const gone = 'e'.repeat(64);
const orphaned = '0'.repeat(64);
for (const record of samples(gone, '/x', [0, 1, 2])) insertRecord(orphaned, record);
const fresh = '1'.repeat(64);
stage(fresh, samples(fresh, '/y', [0, 1]));
db.exec("INSERT INTO meta VALUES('series_backfill', '')");
assert.equal(seriesBackfillPending(sql), true);
/** @returns {Promise<number>} */
const backfill = async () => {
  const step = await backfillSeries(sql, hash, 2);
  return step.done ? 1 : 1 + (await backfill());
};
assert.ok((await backfill()) >= 2, 'more than one step');
assert.equal(seriesBackfillPending(sql), false);
assert.deepEqual(
  runs().map((r) => [
    r.artifact_id.slice(0, 1),
    r.minting_artifact_id?.slice(0, 1) ?? null,
    r.idx_base,
    r.count,
    r.record_id === null ? null : r.record_id === lookupOf(r.series_id),
  ]),
  [
    ['1', '1', 0, 2, null],
    ['0', null, null, 1, true],
    ['0', null, null, 1, true],
    ['0', null, null, 1, true],
    ['d', 'd', 0, 6, null],
  ],
  'a run of one with no minting file names its record',
);
assert.deepEqual((await seriesCheck(sql, hash)).problems, []);
assert.deepEqual(await backfillSeries(sql, hash), { files: 0, records: 0, done: true });
// Redacting a file of runs of one: a surviving run keeps the record it names.
const orphanIds = runs()
  .filter((r) => r.artifact_id === orphaned)
  .map((r) => String(r.record_id));
const keptOrphan = orphanIds.slice(1);
const reorphaned = '2'.repeat(64);
redactSeries(sql, orphaned, reorphaned, keptOrphan, new Map());
assert.deepEqual(
  runs()
    .filter((r) => r.artifact_id === reorphaned)
    .map((r) => r.record_id),
  keptOrphan,
);

// The migration on a store that already has runs: they're dropped and rebuilt by the backfill.
const before = new DatabaseSync(':memory:');
before.exec(seriesMigration);
before.exec('CREATE TABLE records(record_id TEXT PRIMARY KEY)');
before.exec('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)');
before.exec("INSERT INTO records VALUES('r1')");
before.exec(
  "INSERT INTO series(artifact_id,app,metric_ids,source_id,schema,detail_level,capture_status,pointer,count,byte_length) VALUES('a','x','[]','s','s','d','c','/p',1,1)",
);
before.exec("INSERT INTO record_lookup VALUES('r1', 1, 0)");
before.exec(seriesBoundsMigration);
assert.deepEqual(
  [
    before.prepare('SELECT COUNT(*) n FROM series').get()?.n,
    before.prepare('SELECT COUNT(*) n FROM record_lookup').get()?.n,
    before.prepare("SELECT value FROM meta WHERE key='series_backfill'").get()?.value,
  ],
  [0, 0, ''],
);
console.log('series index write checks passed');
