// The store side of screentime.late_phone_minutes (worker/cloud/late-use-store.js): evenings are
// queued by changes to a phone's device-day partitions, recomputed from the authoritative stored
// files, summed across phones, and computers have no value. Fictional records; in-memory SQLite.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

/** @param {string} path @returns {Promise<any>} */
const workerModule = (path) => import(new URL(path, import.meta.url).href);
const { lateUseDays, lateUsePending, lateUseSchema, queueLateUse, refreshLateUse } =
  await workerModule('../worker/cloud/late-use-store.js');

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
db.exec(`CREATE TABLE revisions(connection_id TEXT, artifact_kind TEXT, owner_date TEXT,
  sha256 TEXT, authoritative INTEGER)`);
// What the reader's delete filter (delete-jobs.js fileHidden) names; no delete is waiting here.
const { deleteJobsMigration, deleteJobsStepMigration } = await workerModule(
  '../worker/cloud/delete-jobs.js',
);
db.exec(deleteJobsMigration);
db.exec(deleteJobsStepMigration);
db.exec(`CREATE TABLE blobs(sha256 TEXT PRIMARY KEY, first_seq INTEGER);
  CREATE TABLE series(artifact_id TEXT, owner_date TEXT, app TEXT, metric_ids TEXT);
  CREATE TABLE connections(id TEXT PRIMARY KEY, app TEXT)`);
lateUseSchema(sql);

/** @type {Map<string, Uint8Array>} */
const files = new Map();
let reads = 0;
/** @param {string} id */
const bytes = async (id) => {
  reads++;
  const file = files.get(id);
  if (!file) throw new Error('missing');
  return file;
};

/** One fictional app record. @param {string} start @param {string} end @param {number} minutes @param {string} [app] */
const usage = (start, end, minutes, app = 'com.sample.chat') => ({
  type: 'applications',
  source: 'native-usage',
  start,
  end,
  native: {
    identifier: app,
    displayName: app,
    durationMs: minutes * 60_000,
    granularity: 'hourly-aggregate',
    deviceName: 'Sample',
  },
});

/** Store a device-day file as the authoritative revision of its partition and queue it.
 * @param {string} connection @param {string} date @param {{kind?:string,partial?:boolean,records?:unknown[]}} [day] */
function put(connection, date, { kind = 'phone', partial = false, records = [] } = {}) {
  const id = `${connection}-${date}-${files.size}`;
  files.set(
    id,
    new TextEncoder().encode(
      JSON.stringify({ date, timezone: 'UTC', partial, device: { kind }, records }),
    ),
  );
  db.prepare(
    'UPDATE revisions SET authoritative=0 WHERE connection_id=? AND owner_date=? AND artifact_kind=?',
  ).run(connection, date, 'screentime_device_day');
  db.prepare('INSERT INTO revisions VALUES(?,?,?,?,1)').run(
    connection,
    'screentime_device_day',
    date,
    id,
  );
  assert.equal(queueLateUse(sql, connection, 'screentime_device_day', date), true);
}
/** Run alarm steps until nothing is queued. @returns {Promise<void>} */
const settle = async () => {
  if (!lateUsePending(sql)) return;
  await refreshLateUse(sql, bytes);
  return settle();
};

// Other kinds are not queued.
assert.equal(queueLateUse(sql, 'c', 'whereday_visits', '2026-03-10'), false);
assert.equal(lateUsePending(sql), false);

// A phone's evening with the next morning missing: provisional.
put('phone-a', '2026-03-10', {
  records: [usage('2026-03-10T23:00:00.000Z', '2026-03-11T00:00:00.000Z', 20)],
});
assert.deepEqual(lateUseDays(sql, '2026-03-01', '2026-03-31'), [], 'nothing before the alarm');
await settle();
assert.deepEqual(lateUseDays(sql, '2026-03-01', '2026-03-31'), [
  { date: '2026-03-10', value: 20, provisional: true },
]);

// The next morning arrives: its records count, and the evening is final. Its own evening
// (2026-03-11) has a file but nothing in the window: 0, provisional (03-12 missing).
put('phone-a', '2026-03-11', {
  records: [usage('2026-03-11T01:00:00.000Z', '2026-03-11T02:00:00.000Z', 15)],
});
await settle();
assert.deepEqual(lateUseDays(sql, '2026-03-10', '2026-03-11'), [
  { date: '2026-03-10', value: 35, provisional: false },
  { date: '2026-03-11', value: 0, provisional: true },
]);

// A second phone adds to the evening; a computer doesn't.
put('phone-b', '2026-03-10', {
  records: [usage('2026-03-10T23:30:00.000Z', '2026-03-10T23:40:00.000Z', 10, 'com.sample.video')],
});
put('phone-b', '2026-03-11');
put('mac', '2026-03-10', {
  kind: 'computer',
  records: [usage('2026-03-10T23:00:00.000Z', '2026-03-11T00:00:00.000Z', 50)],
});
put('mac', '2026-03-11');
await settle();
assert.deepEqual(lateUseDays(sql, '2026-03-10', '2026-03-10'), [
  { date: '2026-03-10', value: 45, provisional: false },
]);

// While an evening waits to be recomputed it reads as provisional.
queueLateUse(sql, 'phone-b', 'screentime_device_day', '2026-03-11');
assert.equal(lateUseDays(sql, '2026-03-10', '2026-03-10')[0]?.provisional, true);
await settle();

// An evening queued again while it was being read stays queued for the next step.
let raced = false;
const racing = async (/** @type {string} */ id) => {
  if (!raced) {
    raced = true;
    queueLateUse(sql, 'phone-a', 'screentime_device_day', '2026-03-11');
  }
  return bytes(id);
};
queueLateUse(sql, 'phone-a', 'screentime_device_day', '2026-03-11');
await refreshLateUse(sql, racing);
assert.equal(lateUsePending(sql), true, 'requeued during the read');
await settle();

// Deleting the evening's file removes the phone's value (no file: missing, not 0).
db.prepare('DELETE FROM revisions WHERE connection_id=? AND owner_date=?').run(
  'phone-a',
  '2026-03-10',
);
queueLateUse(sql, 'phone-a', 'screentime_device_day', '2026-03-10');
await settle();
assert.deepEqual(lateUseDays(sql, '2026-03-10', '2026-03-10'), [
  { date: '2026-03-10', value: 10, provisional: false },
]);

// An unreadable file counts as missing instead of failing the step.
db.prepare('INSERT INTO revisions VALUES(?,?,?,?,1)').run(
  'phone-c',
  'screentime_device_day',
  '2026-03-10',
  'gone',
);
queueLateUse(sql, 'phone-c', 'screentime_device_day', '2026-03-10');
await settle();
assert.equal(lateUseDays(sql, '2026-03-10', '2026-03-10')[0]?.value, 10);
assert.ok(reads > 0);
console.log('late phone use store checks passed');
