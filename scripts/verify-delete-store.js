// Deletes that redact files, against the real CloudStore in Node (scripts/cloud-world.js: SQLite
// for the Durable Object, a Map for R2). Checks what the parallel redaction promises: a memory
// budget by count and bytes (a large file runs alone), a passing R2 error retried, and after a
// failure every started redaction stopped and every copy it wrote queued as garbage, with the
// person's files unchanged. Synthetic accounts and fictional values only.
import assert from 'node:assert/strict';
import { sorted } from '../core/collections.js';
import { boundedPool, withRetries } from '../worker/cloud/bounded.js';
import {
  connect,
  env,
  healthDay,
  manifestOf,
  upload,
  visits,
  visitsManifest,
} from './cloud-world.js';

const MiB = 1024 * 1024;
const sleep = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));

// ---------------------------------------------------------------- the pool on its own

{
  let running = 0;
  let bytes = 0;
  let most = 0;
  let mostBytes = 0;
  const items = Array.from({ length: 20 }, (_, index) => ({ index, size: MiB }));
  const pool = await boundedPool(
    items,
    (item) => item.size,
    { count: 8, bytes: 8 * MiB },
    async (item) => {
      running += 1;
      bytes += item.size;
      most = Math.max(most, running);
      mostBytes = Math.max(mostBytes, bytes);
      await sleep(5);
      running -= 1;
      bytes -= item.size;
      return item.index;
    },
  );
  assert.equal(pool.failed, false);
  assert.deepEqual(
    sorted(
      pool.results.map((entry) => entry.result),
      (a, b) => a - b,
    ),
    [...items.keys()],
  );
  assert.equal(most, 8, 'at most 8 at once');
  assert.ok(mostBytes <= 8 * MiB, 'within the byte budget');
}
{
  // 3 + 3 MiB fit together; a 64 MiB file runs alone; nothing starts beside it.
  /** @type {string[]} */
  const log = [];
  const sizes = { a: 3, b: 3, big: 64, c: 3, d: 3 };
  await boundedPool(
    Object.keys(sizes),
    (name) => /** @type {any} */ (sizes)[name] * MiB,
    { count: 8, bytes: 8 * MiB },
    async (name) => {
      log.push(`start ${name}`);
      await sleep(5);
      log.push(`end ${name}`);
    },
  );
  const big = log.indexOf('start big');
  assert.deepEqual(log.slice(big, big + 2), ['start big', 'end big'], log.join(', '));
  assert.ok(log.indexOf('end a') < big && log.indexOf('end b') < big, 'the big file waits');
  assert.ok(log.indexOf('start a') < log.indexOf('end a'));
  assert.ok(log.indexOf('start b') < log.indexOf('end a'), 'small files overlap');
}
{
  // A failure: nothing new starts, and the call returns only after the running ones stop.
  /** @type {string[]} */
  const log = [];
  const pool = await boundedPool(
    [0, 1, 2, 3, 4, 5],
    () => MiB,
    { count: 3, bytes: 8 * MiB },
    async (index) => {
      log.push(`start ${index}`);
      await sleep(index === 1 ? 1 : 20);
      if (index === 1) throw new Error('synthetic storage failure');
      log.push(`end ${index}`);
      return index;
    },
  );
  assert.equal(pool.failed, true);
  assert.equal(/** @type {Error} */ (pool.error).message, 'synthetic storage failure');
  assert.deepEqual(log, ['start 0', 'start 1', 'start 2', 'end 0', 'end 2'], log.join(', '));
  assert.deepEqual(
    sorted(
      pool.results.map((entry) => entry.result),
      (a, b) => a - b,
    ),
    [0, 2],
  );
}
{
  let calls = 0;
  assert.equal(
    await withRetries(async () => {
      calls += 1;
      if (calls < 3) throw new Error('passing');
      return 'ok';
    }, 0),
    'ok',
  );
  calls = 0;
  await assert.rejects(
    withRetries(async () => {
      calls += 1;
      throw new Error('lasting');
    }, 0),
    /lasting/,
  );
  assert.equal(calls, 3);
}

// ---------------------------------------------------------------- the store

const account = 'stranger_g';
const store = /** @type {any} */ (env.CLOUD_STORES.getByName(account));
const sql = store.sql;
const r2 = /** @type {any} */ (env.CLOUD_US);
const sleepMetric = 'healthmd.health_data#/sleep/total_hours';
const credential = await connect(account, 'health_md');
/** Recent fictional days (inside the history limit), `from` days back. @param {number} from @param {number} count */
const days = (from, count) =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.now() - (from + index) * 86_400_000).toISOString().slice(0, 10),
  );
/** @param {string[]} dates */
async function uploadDays(dates) {
  for (const date of dates) {
    const bytes = healthDay(date);
    // oxlint-disable-next-line no-await-in-loop -- sequential uploads, like an app
    await upload(credential, manifestOf(bytes, date), bytes);
  }
}
await uploadDays(days(10, 12));
/** Files and their R2 keys for a range of days.
 * @param {string[]} dates @returns {{sha256:string, key:string}[]} */
const filesOf = (dates) =>
  sql
    .exec(
      `SELECT DISTINCT b.sha256, b.r2_key FROM blobs b JOIN revisions v ON v.sha256 = b.sha256
       WHERE v.owner_date IN (SELECT value FROM json_each(?)) ORDER BY b.sha256`,
      JSON.stringify(dates),
    )
    .toArray()
    .map((/** @type {any} */ row) => ({ sha256: String(row.sha256), key: String(row.r2_key) }));
/** Whether a file still has the sleep metric. @param {string} sha256 */
const hasSleep = (sha256) =>
  sql
    .exec('SELECT 1 FROM artifact_metrics WHERE artifact_id=? AND metric_id=?', sha256, sleepMetric)
    .toArray().length > 0;
const garbage = () =>
  new Set(
    sql
      .exec('SELECT r2_key FROM object_garbage')
      .toArray()
      .map((/** @type {any} */ row) => String(row.r2_key)),
  );

const realPut = r2.put.bind(r2);
const realGet = r2.get.bind(r2);
/** @type {(key: string) => boolean} */
let failPut = () => false;
/** @type {string[]} */
const written = [];
let getsRunning = 0;
let mostGets = 0;
r2.put = async (/** @type {string} */ key, /** @type {any} */ value) => {
  if (failPut(key)) throw new Error('synthetic R2 failure');
  written.push(key);
  return realPut(key, value);
};
r2.get = async (/** @type {string} */ key) => {
  getsRunning += 1;
  mostGets = Math.max(mostGets, getsRunning);
  await sleep(2);
  getsRunning -= 1;
  return realGet(key);
};

{
  // A passing R2 error on one write is retried; the delete completes, files at once.
  const first = days(10, 12);
  const before = filesOf(first);
  assert.equal(before.length, 12);
  let failures = 0;
  failPut = () => {
    if (failures > 0) return false;
    failures += 1;
    return true;
  };
  const done = await store.deleteData(
    { type: 'metrics', metricIds: [sleepMetric] },
    account,
    Date.now(),
  );
  assert.equal(done.status, 'completed');
  assert.equal(done.redacted_artifacts, 12);
  assert.equal(failures, 1, 'one write failed, and was retried');
  assert.ok(mostGets > 1 && mostGets <= 8, `reads overlap, at most 8 (${mostGets})`);
  const after = filesOf(first);
  assert.equal(after.length, 12);
  for (const file of after) {
    assert.equal(hasSleep(file.sha256), false);
    assert.ok(r2.objects.has(file.key), 'the new copy is stored');
  }
  assert.equal(new Set(after.map((file) => file.key)).size, 12, 'every copy has its own key');
  for (const file of before) assert.ok(garbage().has(file.key), 'old copies are queued');
}
{
  // A write that keeps failing: the delete fails, the other redactions stop, the copies they
  // wrote are queued (and belong to no file), and the person's files are unchanged.
  const second = days(40, 6);
  await uploadDays(second);
  const before = filesOf(second);
  assert.equal(before.length, 6);
  written.length = 0;
  let redactedWrites = 0;
  failPut = () => {
    redactedWrites += 1;
    return redactedWrites >= 3;
  };
  /** @type {string[]} */
  const logged = [];
  const consoleError = console.error;
  console.error = (...parts) => logged.push(parts.join(' '));
  /** @type {any} */
  let answer;
  try {
    answer = await store.deleteData(
      { type: 'metrics', metricIds: [sleepMetric] },
      account,
      Date.now(),
    );
  } finally {
    console.error = consoleError;
  }
  // The delete is kept and retried later (the data stays hidden meanwhile), not refused.
  assert.equal(answer.status, 'retrying');
  assert.equal(answer.reason, 'object_store_unavailable');
  // The log names a platform failure by a fixed reason, never by its message.
  const failed = logged.find((line) => line.startsWith('cloud delete failed'));
  assert.match(String(failed), /"error":"object_store_unavailable"/);
  assert.doesNotMatch(String(failed), /synthetic/);
  assert.ok(written.length >= 1, 'some copies were written before the failure');
  const queued = garbage();
  const referenced = new Set(
    sql
      .exec('SELECT r2_key FROM blobs')
      .toArray()
      .map((/** @type {any} */ row) => String(row.r2_key)),
  );
  for (const key of written) {
    assert.ok(queued.has(key), 'a written copy is queued as garbage');
    assert.ok(!referenced.has(key), 'and belongs to no file');
  }
  assert.deepEqual(filesOf(second), before, 'the files are unchanged');
  for (const file of before) assert.equal(hasSleep(file.sha256), true);
  // Storage works again: the same delete ("try again now") completes the same job, with new keys.
  failPut = () => false;
  const done = await store.deleteData(
    { type: 'metrics', metricIds: [sleepMetric] },
    account,
    Date.now(),
  );
  assert.equal(done.status, 'completed');
  assert.equal(done.job_id, answer.job_id, 'the same job');
  assert.equal(done.redacted_artifacts, 6);
  for (const file of filesOf(second)) {
    assert.equal(hasSleep(file.sha256), false);
    assert.ok(!queued.has(file.key), 'a committed copy is not one queued earlier');
  }
}

const pending = () => sql.exec('SELECT r2_key FROM pending_writes').toArray().length;
assert.equal(pending(), 0, 'nothing pending after the deletes above');
const stepsMetric = 'healthmd.health_data#/activity/steps';
{
  // A write that stores the object but reports an error on every try: the delete fails, and the
  // copy it stored is queued (it was recorded before the write).
  const third = days(60, 3);
  await uploadDays(third);
  /** @type {string[]} */
  const stored = [];
  r2.put = async (/** @type {string} */ key, /** @type {any} */ value) => {
    await realPut(key, value);
    stored.push(key);
    throw new Error('synthetic R2 failure after storing');
  };
  const answer = await store.deleteData(
    { type: 'metrics', metricIds: [sleepMetric] },
    account,
    Date.now(),
  );
  assert.equal(answer.status, 'retrying');
  assert.ok(stored.length >= 1);
  const queued = garbage();
  for (const key of stored) assert.ok(queued.has(key), 'a copy stored by a failed write is queued');
  assert.equal(pending(), 0);
  r2.put = async (/** @type {string} */ key, /** @type {any} */ value) => realPut(key, value);
  const retried = await store.deleteData(
    { type: 'metrics', metricIds: [sleepMetric] },
    account,
    Date.now(),
  );
  assert.equal(retried.status, 'completed');
}
{
  // The commit transaction throws after every copy is written: the copies are queued.
  const fourth = days(70, 3);
  await uploadDays(fourth);
  /** @type {string[]} */
  const stored = [];
  let failCommit = false;
  r2.put = async (/** @type {string} */ key, /** @type {any} */ value) => {
    stored.push(key);
    failCommit = true;
    return realPut(key, value);
  };
  const transactionSync = store.ctx.storage.transactionSync;
  store.ctx.storage.transactionSync = (/** @type {() => unknown} */ action) => {
    if (failCommit) {
      failCommit = false;
      throw new Error('synthetic commit failure');
    }
    return transactionSync(action);
  };
  const answer = await store.deleteData(
    { type: 'metrics', metricIds: [stepsMetric] },
    account,
    Date.now(),
  );
  assert.equal(answer.status, 'retrying');
  store.ctx.storage.transactionSync = transactionSync;
  assert.ok(stored.length >= 1);
  const queued = garbage();
  for (const key of stored) assert.ok(queued.has(key), 'a copy no commit took is queued');
  assert.equal(pending(), 0);
  const retried = await store.deleteData(
    { type: 'metrics', metricIds: [stepsMetric] },
    account,
    Date.now(),
  );
  assert.equal(retried.status, 'completed');
}
{
  // A store that stopped mid-round leaves a recorded copy: the alarm queues and removes it when no
  // delete runs (a new delete would too).
  const key = 'acct/stranger_g/2000-01-01/left-behind.copy';
  await realPut(key, new Uint8Array([1, 2, 3]));
  sql.exec('INSERT INTO pending_writes(r2_key,started) VALUES(?,?)', key, Date.now());
  await store.alarm();
  assert.equal(pending(), 0);
  assert.equal(r2.objects.has(key), false, 'the alarm removed the left-behind copy');
}
{
  // Cleanup failing after a delete (setAlarm) doesn't change the delete's answer.
  const fifth = days(80, 2);
  await uploadDays(fifth);
  store.ctx.storage.deleteAlarm(); // so scheduleWork sets one
  let alarmTried = false;
  const setAlarm = store.ctx.storage.setAlarm;
  store.ctx.storage.setAlarm = () => {
    alarmTried = true;
    throw new Error('synthetic alarm failure');
  };
  const done = await store.deleteData(
    { type: 'metrics', metricIds: [sleepMetric] },
    account,
    Date.now(),
  );
  store.ctx.storage.setAlarm = setAlarm;
  assert.ok(alarmTried, 'the cleanup tried to set the alarm');
  assert.equal(done.status, 'completed');
}
{
  // Disconnect and delete one app: its devices are disconnected first (their uploads are refused
  // after), its data goes, the other app's devices and data stay; "may resend" looks only at the
  // app's own devices.
  const wheredayCredential = await connect(account, 'whereday');
  const [visitDay] = days(90, 1);
  const visitBytes = visits(String(visitDay));
  await upload(wheredayCredential, visitsManifest(visitBytes, String(visitDay)), visitBytes);
  const healthBefore = sql
    .exec(
      `SELECT COUNT(*) n FROM revisions v JOIN connections c ON c.id = v.connection_id WHERE c.app='health_md'`,
    )
    .one().n;
  assert.ok(Number(healthBefore) > 0);
  const done = await store.deleteData(
    { type: 'app', app: 'whereday', disconnect: true },
    account,
    Date.now(),
  );
  assert.equal(done.status, 'completed');
  assert.equal(done.disconnected_connections, 1);
  assert.ok(done.deleted_artifacts >= 1);
  assert.deepEqual(done.notes, [], 'Health.md still sends, but not this app');
  assert.equal(
    sql
      .exec("SELECT COUNT(*) n FROM connections WHERE app='whereday' AND disconnected_at IS NULL")
      .one().n,
    0,
  );
  assert.equal(
    sql
      .exec(
        "SELECT COUNT(*) n FROM credentials k JOIN connections c ON c.id = k.connection_id WHERE c.app='whereday' AND k.revoked=0",
      )
      .one().n,
    0,
  );
  const [nextDay] = days(91, 1);
  const nextBytes = visits(String(nextDay));
  await assert.rejects(
    upload(wheredayCredential, visitsManifest(nextBytes, String(nextDay)), nextBytes),
    /disconnected|unauthorized|40[13]/,
    'a disconnected app cannot upload',
  );
  assert.equal(
    sql
      .exec(
        `SELECT COUNT(*) n FROM revisions v JOIN connections c ON c.id = v.connection_id WHERE c.app='whereday'`,
      )
      .one().n,
    0,
  );
  assert.equal(
    sql
      .exec(
        `SELECT COUNT(*) n FROM revisions v JOIN connections c ON c.id = v.connection_id WHERE c.app='health_md'`,
      )
      .one().n,
    healthBefore,
    "the other app's data stays",
  );
  // Without disconnect, a connected app's delete warns that it may send the data again.
  const health = await store.deleteData(
    { type: 'app', app: 'health_md', start: days(80, 1)[0], end: days(80, 1)[0] },
    account,
    Date.now(),
  );
  assert.deepEqual(health.notes, ['may_resend', 'undated_kept']);
  assert.equal(health.disconnected_connections, undefined);
}
console.log(
  'delete store: budget, retries, failure cleanup, pending copies and app disconnect pass',
);
