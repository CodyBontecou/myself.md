// The write half of the per-series index (worker/cloud/series-index.js, docs/cloud/series-index.md):
// runs continue across staging batches, restaging is idempotent, redaction splits runs and keeps
// the survivors' ids, and every id recomputes from its run. Fictional records; in-memory SQLite.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { recordIdentity } from '../core/agent-data-records.js';

/** @param {string} path @returns {Promise<any>} */
const workerModule = (path) => import(new URL(path, import.meta.url).href);
const { dropSeries, redactSeries, seriesCheck, seriesMigration, stageSeries } = await workerModule(
  '../worker/cloud/series-index.js',
);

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
db.exec(`CREATE TABLE records(record_id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL)`);
sql.exec(seriesMigration);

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
  for (const record of batch)
    db.prepare('INSERT OR IGNORE INTO records VALUES(?,?)').run(record.record_id, artifact);
  stageSeries(sql, artifact, 'sample_app', batch);
}
const runs = () => db.prepare('SELECT * FROM series ORDER BY series_id').all();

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

// Redaction removes samples 10–19 and 40: the run splits in three, ids keep recomputing.
const redacted = 'c'.repeat(64);
const removed = new Set([...all.slice(10, 20), all[40]].map((r) => r?.record_id));
const survivors = [...all, scalar].map((r) => r.record_id).filter((id) => !removed.has(id));
db.prepare(
  `UPDATE records SET artifact_id=? WHERE record_id IN (SELECT value FROM json_each(?))`,
).run(redacted, JSON.stringify(survivors));
db.prepare('DELETE FROM records WHERE artifact_id=?').run(file);
redactSeries(sql, file, redacted, survivors);
assert.deepEqual(
  runs()
    .filter((r) => r.artifact_id === redacted)
    .map((r) => [r.minting_artifact_id, r.idx_base, r.count]),
  [
    [file, 0, 10],
    [file, 20, 20],
    [file, 41, 9],
    [file, null, 1],
  ],
);
assert.equal(runs().filter((r) => r.artifact_id === file).length, 0);
assert.deepEqual((await seriesCheck(sql, hash)).problems, []);

// A wrong id or a missing lookup row is reported.
db.prepare('INSERT INTO records VALUES(?,?)').run('f'.repeat(64), redacted);
assert.deepEqual((await seriesCheck(sql, hash)).problems, [`${'f'.repeat(12)}: no lookup row`]);
db.prepare('DELETE FROM records WHERE record_id=?').run('f'.repeat(64));

// Dropping a file removes its runs and lookup rows.
db.prepare('DELETE FROM records WHERE artifact_id=?').run(redacted);
dropSeries(sql, redacted);
db.prepare('DELETE FROM records WHERE artifact_id=?').run(other);
dropSeries(sql, other);
assert.equal(db.prepare('SELECT COUNT(*) n FROM record_lookup').get()?.n, 0);
assert.equal(runs().length, 0);
console.log('series index write checks passed');
