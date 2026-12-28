// Sealed values (docs/cloud/series-index.md, "Sealed values"): a run of one keeps its small value
// sealed with the account's data key, so daily series read no files. Checks, on the real upload
// route, CloudStore and series route under Node (cloud-world.js):
// - every answer equals the old path (sealed values cleared, files read), for daily names,
//   raw metrics, record reads with times and offsets, night re-dating and undated runs;
// - re-sent days (newest wins), partial days, deletes by date and metric, "delete everything",
//   a refused upload over the storage quota;
// - privacy: no value is stored in plain text, a value moved to another run doesn't open there;
// - the backfill: plan (dry), fill (on), clear; and that a series read then opens no file.
// Synthetic accounts and fictional values only.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { sorted } from '../core/collections.js';
import {
  connect,
  env,
  manifestOf,
  regionOf,
  stores,
  storeOf,
  upload,
  visits,
  visitsManifest,
  workerModule,
} from './cloud-world.js';

const { cloudSharingRequest } = await workerModule('../worker/cloud/sharing-routes.js');
const { cloudAppRequest } = await workerModule('../worker/cloud/routes.js');

/** The store object itself (not the caller proxy), for its SQL. @param {string} account */
const rawStore = (account) =>
  /** @type {any} */ (stores.get(regionOf(account) === 'eu' ? `eu/${account}` : account));

/** @param {string} account @param {string} path */
async function get(account, path) {
  const response = await cloudSharingRequest(new Request(`https://cloud.test${path}`), env, {
    subject: `subject-${account}`,
    client: 'myselfmd-dashboard',
    country: 'US',
  });
  assert.ok(response);
  const text = await response.text();
  return { status: response.status, body: /** @type {any} */ (text ? JSON.parse(text) : null) };
}

/** Fictional values, chosen so no value string appears anywhere else in the store. */
const marker = (/** @type {number} */ day) => 81_000 + day * 7 + 0.25;

/**
 * A fictional Health.md day: common scalars (runs of one), a common array (one run) and a lossless
 * archive (array runs). `version` 6 files a night under the morning it ends.
 * @param {string} date @param {number} day @param {{version?:number, sleepHours?:boolean, steps?:number}} [options]
 */
function healthDay(date, day, { version = 8, sleepHours = false, steps } = {}) {
  return new TextEncoder().encode(
    JSON.stringify({
      schema: 'healthmd.health_data',
      schema_version: version,
      date,
      sleep: sleepHours ? { total_hours: 7.5 + day / 100 } : { totalDuration: marker(day) },
      activity: {
        steps: steps ?? 3000 + day,
        flights: day % 5,
        label: `walk-${day}`,
        nothing: null,
        samples: Array.from({ length: 40 }, (_, i) => ({ minute: i, count: (i * day) % 13 })),
      },
      vitals: { resting: { bpm: 50 + (day % 9) } },
      healthkit_record_archive: {
        schema: 'healthmd.healthkit_records',
        schema_version: 1,
        capture_status: 'complete',
        records: Array.from({ length: 30 }, (_, i) => ({
          start: `${date}T0${i % 10}:00:00+02:00`,
          end: `${date}T0${i % 10}:30:00-05:00`,
          selected_metric_ids: ['heart_rate'],
          value: 60 + i,
        })),
      },
    }),
  );
}

/** @param {string} start @param {number} n */
const dates = (start, n) =>
  Array.from({ length: n }, (_, i) =>
    new Date(Date.parse(`${start}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10),
  );

/**
 * The answer the old path gives: every sealed value cleared for the duration (and the reader's
 * caches dropped), then put back exactly. @template T @param {string} account @param {() => Promise<T>} read
 */
async function oldPath(account, read) {
  const store = rawStore(account);
  const held = store.sql
    .exec('SELECT series_id, sealed FROM series WHERE sealed IS NOT NULL')
    .toArray()
    .map((/** @type {any} */ row) => [Number(row.series_id), row.sealed]);
  store.sql.exec('UPDATE series SET sealed = NULL');
  store.artifactReader = undefined;
  try {
    return await read();
  } finally {
    for (const [id, sealed] of held)
      store.sql.exec('UPDATE series SET sealed = ? WHERE series_id = ?', sealed, id);
    store.artifactReader = undefined;
  }
}

/** Both paths, which must agree; returns the new one and the files it read. @param {string} account @param {() => Promise<unknown>} read */
async function bothPaths(account, read) {
  const store = rawStore(account);
  store.artifactReader = undefined;
  const fresh = await read();
  const files = store.reader().stats.files;
  const sealed = store.reader().stats.sealed;
  const old = await oldPath(account, read);
  assert.deepEqual(fresh, old, 'the sealed answer equals the file answer');
  return { fresh, files, sealed };
}

/** Every record of a store through the Read API (all metrics, both detail levels), values included. @param {string} account */
async function allRecords(account) {
  const out = [];
  for (const detail of ['common', 'lossless']) {
    /** @type {string|null} */
    let cursor = null;
    for (let page = 0; page < 50; page += 1) {
      /** @type {{response: any}} */
      // oxlint-disable-next-line no-await-in-loop -- pages in order
      const { response } = await storeOf(account).readAs(
        {
          account,
          principal: 'person',
          client: { kind: 'web', id: 'web', name: 'myself.md' },
        },
        {
          owner: account,
          query: {
            schema: 'healthmd.agent_data_query',
            schema_version: 1,
            operation: {
              type: 'records',
              metrics: { type: 'all_available' },
              sources: { type: 'all_available' },
              dates: { type: 'all_available' },
              times: { type: 'all_available' },
              detail_level: detail,
            },
            page: { max_items: 1000, max_bytes: 1_048_576, cursor },
          },
        },
      );
      out.push(...response.items);
      cursor = response.next_cursor;
      if (cursor === null) break;
    }
  }
  return out;
}

/** The store's whole SQLite as text, to look for plain values. @param {string} account */
function dump(account) {
  const { sql } = rawStore(account);
  let text = '';
  for (const { name } of sql
    .exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .toArray())
    for (const row of sql.exec(`SELECT * FROM "${name}"`).toArray())
      text += `${JSON.stringify(row, (_, value) =>
        value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : value,
      )}\n`;
  return text;
}

const owner = 'parent_a';
const days = dates('2026-03-01', 30);
/** The day at an index (always present). @param {number} index */
const dayAt = (index) => /** @type {string} */ (days[index]);
const health = await connect(owner, 'health_md');
for (const [index, date] of days.entries()) {
  // A schema version 6 day (night filed under its morning) and an hours-only day among them.
  const bytes = healthDay(date, index, {
    version: index === 10 ? 6 : 8,
    sleepHours: index === 12,
  });
  // oxlint-disable-next-line no-await-in-loop -- uploads in order
  await upload(health, manifestOf(bytes, date), bytes);
}
// Whereday visits: NDJSON, runs of one with times in other offsets.
const whereday = await connect(owner, 'whereday');
for (const date of days.slice(0, 5)) {
  const bytes = visits(date);
  // oxlint-disable-next-line no-await-in-loop -- uploads in order
  await upload(whereday, visitsManifest(bytes, date), bytes);
}

// A raw snapshot (NDJSON): every record is a run of one with its own times, in other offsets
// (dated by the instant's UTC day), one with an end only, and one with no time (undated).
{
  /** @type {Array<Record<string, unknown>>} */
  const lines = [
    { kind: 'header', header: { schema: 'healthmd.raw-snapshot', version: 1, snapshotId: 's1' } },
    {
      kind: 'record',
      record: {
        wireType: 'hr',
        startTime: '2026-03-03T23:30:00-05:00',
        endTime: '2026-03-04T05:10:00+01:00',
        v: 71,
      },
    },
    { kind: 'record', record: { wireType: 'hr', startTime: '2026-03-04T00:15:00+09:00', v: 72 } },
    { kind: 'record', record: { wireType: 'note', endTime: '2026-03-04T12:00:00Z', text: 'n' } },
    { kind: 'record', record: { wireType: 'note', text: 'undated' } },
  ];
  lines.push({
    kind: 'manifest',
    manifest: {
      schema: 'healthmd.raw-snapshot.manifest',
      version: 1,
      status: 'COMPLETE',
      snapshotId: 's1',
      recordCount: 4,
    },
  });
  const bytes = new TextEncoder().encode(lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
  await upload(
    health,
    manifestOf(bytes, dayAt(3), {
      artifact_kind: 'raw_snapshot',
      artifact_schema: 'healthmd.raw-snapshot',
      artifact_schema_version: 1,
      physical_format: 'ndjson',
      media_type: 'application/x-ndjson',
    }),
    bytes,
  );
}

const sealedRuns = () =>
  Number(
    rawStore(owner).sql.exec('SELECT COUNT(*) n FROM series WHERE sealed IS NOT NULL').one().n,
  );
assert.ok(sealedRuns() >= 30 * 5, `uploads seal their small runs of one (${sealedRuns()})`);
assert.equal(
  Number(
    rawStore(owner)
      .sql.exec('SELECT COUNT(*) n FROM series WHERE sealed IS NOT NULL AND idx_base IS NOT NULL')
      .one().n,
  ),
  0,
  'array runs carry no value',
);

// ---------------------------------------------------------------- the same answers

const sleepPath = `/api/cloud/series?metric=health.sleep_minutes&start=${dayAt(0)}&end=${dayAt(29)}`;
{
  const { fresh, files, sealed } = await bothPaths(owner, () => get(owner, sleepPath));
  const body = /** @type {any} */ (fresh).body;
  // The v6 day (index 10) files its night under the morning, so it moves to the evening before
  // (index 9, which has its own night): index 10's evening has none.
  assert.equal(body.series[0].days.length, 29);
  assert.ok(!body.series[0].days.some((/** @type {any} */ d) => d.date === dayAt(10)));
  assert.equal(files, 0, 'a daily series opens no file');
  assert.ok(sealed >= 29);
}
for (const path of [
  `/api/cloud/series?metric=health.steps&start=${dayAt(3)}&end=${dayAt(20)}`,
  `/api/cloud/series?metric=${encodeURIComponent('healthmd.health_data#/vitals/resting/bpm')}&start=${dayAt(0)}&end=${dayAt(29)}`,
  `/api/cloud/series?metric=${encodeURIComponent('healthmd.health_data#/activity/label')}&start=${dayAt(0)}&end=${dayAt(2)}`,
  `/api/cloud/series?metric=health.sleep_minutes&start=2025-01-01&end=2025-01-31`,
])
  // oxlint-disable-next-line no-await-in-loop -- one after the other
  await bothPaths(owner, () => get(owner, path));
assert.equal(
  (
    await get(
      owner,
      `/api/cloud/series?metric=${encodeURIComponent('healthmd.health_data#/activity/label')}&start=${dayAt(0)}&end=${dayAt(2)}`,
    )
  ).status,
  400,
  'text values are still not a daily number',
);
// Every record, common and lossless, with its times (offsets kept as sent) and value.
{
  const { fresh } = await bothPaths(owner, () => allRecords(owner));
  const records = /** @type {any[]} */ (fresh);
  assert.ok(records.length > 30 * 70, `all records read (${records.length})`);
  const raw = records.filter((r) => r.source_id === 'healthmd.raw-snapshot');
  assert.equal(raw.length, 4, 'the snapshot reads whole');
  assert.ok(
    raw.some((r) => r.start_time && r.end_time),
    'with times',
  );
  assert.ok(
    raw.some((r) => r.start_time === null && r.end_time),
    'an end only',
  );
  assert.ok(
    raw.some((r) => r.owner_date === null),
    'undated',
  );
}

// ---------------------------------------------------------------- re-sent and partial days

{
  const date = dayAt(5);
  // A partial upload of a new day, then the complete one: the newest wins.
  const partial = healthDay('2026-04-02', 99, { steps: 111 });
  await upload(
    health,
    manifestOf(partial, '2026-04-02', {
      completeness: { type: 'partial', finalized: true, covered_owner_dates: ['2026-04-02'] },
    }),
    partial,
  );
  const complete = healthDay('2026-04-02', 99, { steps: 222 });
  await upload(health, manifestOf(complete, '2026-04-02'), complete);
  // A day sent again with a different value.
  const again = healthDay(date, 5, { steps: 999_555 });
  await upload(health, manifestOf(again, date), again);
  const { fresh } = await bothPaths(owner, () =>
    get(owner, `/api/cloud/series?metric=health.steps&start=${date}&end=2026-04-02`),
  );
  const steps = /** @type {any} */ (fresh).body.series[0].days;
  assert.equal(steps.find((/** @type {any} */ d) => d.date === date).value, 999_555);
  assert.equal(steps.find((/** @type {any} */ d) => d.date === '2026-04-02').value, 222);
}

// ---------------------------------------------------------------- privacy

{
  const text = dump(owner);
  for (const [index] of days.entries())
    if (index !== 12)
      assert.ok(!text.includes(String(marker(index))), `no plain value in the store (${index})`);
  // A sealed value moved to another run doesn't open there: that run reads its file instead.
  const { sql } = rawStore(owner);
  const [a, b] = sql
    .exec(
      `SELECT series_id, sealed FROM series WHERE sealed IS NOT NULL AND metric_ids LIKE '%activity/steps%' ORDER BY series_id LIMIT 2`,
    )
    .toArray();
  sql.exec('UPDATE series SET sealed = ? WHERE series_id = ?', a.sealed, b.series_id);
  const path = `/api/cloud/series?metric=health.steps&start=${dayAt(0)}&end=${dayAt(29)}`;
  rawStore(owner).artifactReader = undefined;
  const swapped = await get(owner, path);
  assert.equal(
    rawStore(owner).reader().stats.files,
    1,
    'the moved value is refused, its file read',
  );
  sql.exec('UPDATE series SET sealed = ? WHERE series_id = ?', b.sealed, b.series_id);
  rawStore(owner).artifactReader = undefined;
  assert.deepEqual(swapped, await get(owner, path), 'and the answer is still the right one');
}

// ---------------------------------------------------------------- deletes

{
  const store = storeOf(owner);
  // A date range: its runs and sealed values go.
  const done = await store.deleteData(
    { type: 'dates', start: dayAt(20), end: dayAt(24) },
    owner,
    Date.now(),
  );
  assert.equal(done.status, 'completed');
  const left = Number(
    rawStore(owner)
      .sql.exec(
        'SELECT COUNT(*) n FROM series WHERE owner_date BETWEEN ? AND ?',
        dayAt(20),
        dayAt(24),
      )
      .one().n,
  );
  assert.equal(left, 0, 'no run of a deleted day is left, sealed or not');
  // One metric: files are redacted, their runs rebuilt without sealed values; the rest reads
  // from the redacted file and still matches.
  const sleep = await store.deleteData(
    { type: 'metrics', metricIds: ['healthmd.health_data#/sleep/totalDuration'] },
    owner,
    Date.now(),
  );
  assert.equal(sleep.status, 'completed');
  const { fresh } = await bothPaths(owner, () => get(owner, sleepPath));
  assert.deepEqual(
    /** @type {any} */ (fresh).body.series[0].days.map((/** @type {any} */ d) => d.date),
    [dayAt(12)],
    'only the hours-only night is left',
  );
  assert.equal(
    Number(
      rawStore(owner)
        .sql.exec(`SELECT COUNT(*) n FROM series WHERE metric_ids LIKE '%sleep/totalDuration%'`)
        .one().n,
    ),
    0,
    'no run of the deleted metric is left, so none of its sealed values',
  );
  await bothPaths(owner, () =>
    get(owner, `/api/cloud/series?metric=health.steps&start=${dayAt(0)}&end=${dayAt(29)}`),
  );
  await bothPaths(owner, () => allRecords(owner));
}
{
  // Delete everything: nothing sealed is left.
  const other = 'stranger_g';
  const credential = await connect(other, 'health_md');
  for (const [index, date] of days.slice(0, 3).entries()) {
    const bytes = healthDay(date, index);
    // oxlint-disable-next-line no-await-in-loop -- uploads in order
    await upload(credential, manifestOf(bytes, date), bytes);
  }
  assert.ok(
    Number(
      rawStore(other).sql.exec('SELECT COUNT(*) n FROM series WHERE sealed IS NOT NULL').one().n,
    ),
  );
  const all = await storeOf(other).deleteData({ type: 'all' }, other, Date.now());
  assert.equal(all.status, 'completed');
  assert.equal(
    Number(rawStore(other).sql.exec('SELECT COUNT(*) n FROM series').one().n),
    0,
    'delete everything clears the index and its sealed values',
  );
  const empty = await get(
    other,
    `/api/cloud/series?metric=health.sleep_minutes&start=${dayAt(0)}&end=${dayAt(2)}`,
  );
  assert.deepEqual(empty.body.series[0].days, []);
}

// ---------------------------------------------------------------- storage quota

{
  const account = 'friend_e'; // EU region: its own bucket
  const credential = await connect(account, 'health_md');
  const first = healthDay(dayAt(0), 0);
  await upload(credential, manifestOf(first, dayAt(0)), first);
  env.CLOUD_TEST_QUOTA_BYTES = String(first.length + 10);
  try {
    const second = healthDay(dayAt(1), 1);
    const line = new TextEncoder().encode(`${JSON.stringify(manifestOf(second, dayAt(1)))}\n`);
    const response = await cloudAppRequest(
      new Request('http://cloud.test/v1/ingest', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${credential}`,
          'Content-Type': 'application/x-healthmd-agent-data-ingest',
        },
        body: Buffer.concat([line, second]),
      }),
      env,
    );
    assert.notEqual((await response?.json())?.outcome, 'accepted', 'over the quota: refused');
  } finally {
    delete env.CLOUD_TEST_QUOTA_BYTES;
  }
  const { fresh } = await bothPaths(account, () =>
    get(account, `/api/cloud/series?metric=health.sleep_minutes&start=${dayAt(0)}&end=${dayAt(2)}`),
  );
  assert.deepEqual(
    /** @type {any} */ (fresh).body.series[0].days.map((/** @type {any} */ d) => d.date),
    [dayAt(0)],
    'the refused day is not read, sealed or not',
  );
  assert.equal(
    Number(
      rawStore(account)
        .sql.exec('SELECT COUNT(*) n FROM series WHERE owner_date = ?', dayAt(1))
        .one().n,
    ),
    0,
    'the refused upload left no runs',
  );
}

// ---------------------------------------------------------------- the backfill

{
  const store = rawStore(owner);
  const { sql } = store;
  const sealedBefore = sealedRuns();
  const answer = await get(
    owner,
    `/api/cloud/series?metric=health.steps&start=${dayAt(0)}&end=${dayAt(29)}`,
  );
  // As stored before sealed values: every value NULL, the backfill pending.
  sql.exec('UPDATE series SET sealed = NULL');
  sql.exec("INSERT OR REPLACE INTO meta(key, value) VALUES('series_values_backfill', '')");
  store.artifactReader = undefined;
  const { seriesValuesPlan, backfillSeriesValues } = await workerModule(
    '../worker/cloud/owner-index.js',
  );
  const { sealedValueLimit } = await workerModule('../worker/cloud/series-index.js');
  const plan = seriesValuesPlan(sql, sealedValueLimit);
  assert.ok(plan.files >= 25 && plan.runs >= sealedBefore && plan.bytes > 0, JSON.stringify(plan));
  // off and dry change nothing.
  for (const mode of ['off', 'dry']) {
    env.SERIES_VALUES_BACKFILL = mode;
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await store.alarm();
    assert.equal(sealedRuns(), 0, `${mode}: nothing written`);
  }
  // on: a small budget per alarm, so it takes several steps.
  env.SERIES_VALUES_BACKFILL = 'on';
  let steps = 0;
  const { seriesValuesPending } = await workerModule('../worker/cloud/owner-index.js');
  while (seriesValuesPending(sql)) {
    // oxlint-disable-next-line no-await-in-loop -- alarm steps in order
    await backfillSeriesValues(
      sql,
      store.reader(),
      async (
        /** @type {string} */ locator,
        /** @type {string} */ artifactId,
        /** @type {Uint8Array} */ bytes,
      ) => {
        const { key, accountId } = await store.reader().dataKey();
        const { sealRecordValue } = await workerModule('../worker/cloud/crypto.js');
        return sealRecordValue(key, accountId, artifactId, locator, bytes);
      },
      sealedValueLimit,
      0,
    );
    steps += 1;
    assert.ok(steps < 1000);
  }
  assert.ok(steps >= plan.files, `one file per step at budget 0 (${steps} steps)`);
  // The redacted files (the metric delete) get sealed values too: as many runs as before or more.
  assert.ok(sealedRuns() >= sealedBefore, `${sealedRuns()} >= ${sealedBefore}`);
  store.artifactReader = undefined;
  assert.deepEqual(
    await get(owner, `/api/cloud/series?metric=health.steps&start=${dayAt(0)}&end=${dayAt(29)}`),
    answer,
  );
  assert.equal(store.reader().stats.files, 0, 'after the backfill a series opens no file');
  assert.equal(
    sql.exec("SELECT COUNT(*) n FROM meta WHERE key='series_values_try'").one().n,
    0,
    'no file left marked',
  );
  await bothPaths(owner, () => allRecords(owner));
  const full = sealedRuns();
  {
    // A step that never finished (the store reset reading a file): that file is skipped next time.
    const first = String(
      sql
        .exec(
          `SELECT artifact_id FROM series WHERE idx_base IS NULL AND sealed IS NOT NULL ORDER BY artifact_id LIMIT 1`,
        )
        .one().artifact_id,
    );
    sql.exec('UPDATE series SET sealed = NULL WHERE artifact_id = ?', first);
    sql.exec("INSERT OR REPLACE INTO meta(key, value) VALUES('series_values_backfill', '')");
    sql.exec("INSERT OR REPLACE INTO meta(key, value) VALUES('series_values_try', ?)", first);
    const { sealRecordValue } = await workerModule('../worker/cloud/crypto.js');
    const step = await backfillSeriesValues(
      sql,
      store.reader(),
      async (
        /** @type {string} */ locator,
        /** @type {string} */ artifactId,
        /** @type {Uint8Array} */ bytes,
      ) => {
        const { key, accountId } = await store.reader().dataKey();
        return sealRecordValue(key, accountId, artifactId, locator, bytes);
      },
      sealedValueLimit,
    );
    assert.equal(step.skipped, 1, 'the marked file is skipped');
    assert.equal(step.pending, false);
    assert.equal(
      Number(
        sql
          .exec('SELECT COUNT(*) n FROM series WHERE artifact_id = ? AND sealed IS NOT NULL', first)
          .one().n,
      ),
      0,
      'and left to its file',
    );
    store.artifactReader = undefined;
    assert.deepEqual(
      await get(owner, `/api/cloud/series?metric=health.steps&start=${dayAt(0)}&end=${dayAt(29)}`),
      answer,
    );
  }
  // The alarm runs it too (mode on), and a store with nothing left stops.
  sql.exec(
    'UPDATE series SET sealed = NULL WHERE series_id IN (SELECT series_id FROM series WHERE sealed IS NOT NULL LIMIT 3)',
  );
  sql.exec("INSERT OR REPLACE INTO meta(key, value) VALUES('series_values_backfill', '')");
  for (let step = 0; step < 100 && seriesValuesPending(sql); step += 1)
    // oxlint-disable-next-line no-await-in-loop -- alarm steps in order
    await store.alarm();
  assert.equal(seriesValuesPending(sql), false);
  assert.equal(sealedRuns(), full, 'the alarm sealed every cleared run again');
  // clear: the rollback empties every sealed value; reads use the files and still agree.
  env.SERIES_VALUES_BACKFILL = 'clear';
  store.migrate();
  assert.equal(sealedRuns(), 0, 'clear empties them');
  assert.equal(seriesValuesPending(sql), false);
  delete env.SERIES_VALUES_BACKFILL;
  store.artifactReader = undefined;
  assert.deepEqual(
    await get(owner, `/api/cloud/series?metric=health.steps&start=${dayAt(0)}&end=${dayAt(29)}`),
    answer,
  );
}

// ---------------------------------------------------------------- a failed write, the state, a retry

{
  // 2026-12-28 on production, one backfill step threw from SqlStorage.exec and the next step
  // skipped that file. Now a failed file is recorded and the step goes on; the state names it; and
  // SERIES_VALUES_RETRY seals that one file again and leaves every other file as it is.
  const store = rawStore(owner);
  const { sql } = store;
  const ownerIndex = await workerModule('../worker/cloud/owner-index.js');
  const { sealedValueLimit } = await workerModule('../worker/cloud/series-index.js');
  const answer = await get(
    owner,
    `/api/cloud/series?metric=health.steps&start=${dayAt(0)}&end=${dayAt(29)}`,
  );
  const files = sql
    .exec(
      `SELECT artifact_id FROM series WHERE idx_base IS NULL GROUP BY artifact_id ORDER BY artifact_id`,
    )
    .toArray()
    .map((/** @type {any} */ row) => String(row.artifact_id));
  const [failing, , gap] = /** @type {[string, string, string]} */ (files);
  const sealedIn = (/** @type {string} */ id) =>
    Number(
      sql
        .exec('SELECT COUNT(*) n FROM series WHERE artifact_id = ? AND sealed IS NOT NULL', id)
        .one().n,
    );
  const exec = sql.exec;
  sql.exec = (/** @type {string} */ query, /** @type {any[]} */ ...bindings) => {
    if (query.trimStart().startsWith('UPDATE series SET sealed') && bindings[2] === failing)
      throw new Error('SQLITE_NOMEM: synthetic failure');
    return exec.call(sql, query, ...bindings);
  };
  env.SERIES_VALUES_BACKFILL = 'on';
  sql.exec("INSERT OR REPLACE INTO meta(key, value) VALUES('series_values_backfill', '')");
  /** @type {string[]} */
  const logged = [];
  const log = console.log;
  console.log = (/** @type {unknown[]} */ ...args) => {
    if (String(args[0]).startsWith('cloud series values')) logged.push(`${args[0]} ${args[1]}`);
  };
  try {
    for (let step = 0; step < 100 && ownerIndex.seriesValuesPending(sql); step += 1)
      // oxlint-disable-next-line no-await-in-loop -- alarm steps in order
      await store.alarm();
  } finally {
    sql.exec = exec;
  }
  assert.equal(ownerIndex.seriesValuesPending(sql), false, 'the step went on past the failure');
  assert.equal(sealedIn(failing), 0, 'the failing file stays on the file path');
  assert.ok(sealedIn(gap) > 0, 'the files after it are sealed');
  assert.ok(
    logged.some((line) => line.includes('SQLITE_NOMEM: synthetic failure')),
    'the error is logged in full (name and message)',
  );
  assert.deepEqual(
    ownerIndex.seriesValuesState(sql, sealedValueLimit).failed,
    [failing],
    'and the file is recorded',
  );
  // A file left unsealed some other way (a step lost mid-way) is not a failure.
  sql.exec('UPDATE series SET sealed = NULL WHERE artifact_id = ?', gap);
  const state = ownerIndex.seriesValuesState(sql, sealedValueLimit);
  assert.equal(state.unsealed_files, 2);
  assert.deepEqual(
    state.files.map((/** @type {any} */ f) => f.artifact_id),
    sorted([failing, gap]),
  );
  assert.ok(state.files.every((/** @type {any} */ f) => f.owner_date && f.unsealed_runs > 0));
  assert.deepEqual(state.failed, [failing]);
  env.SERIES_VALUES_BACKFILL = 'on';
  // A retry of a file that isn't stored, or a malformed id, is never due.
  for (const id of ['0'.repeat(64), 'not-an-id']) {
    env.SERIES_VALUES_RETRY = id;
    assert.equal(store.valuesRetryDue(), false, id);
  }
  // The retry: that one file, once.
  env.SERIES_VALUES_RETRY = failing;
  assert.equal(store.valuesDue(), true);
  const before = new Map(files.map((/** @type {string} */ id) => [id, sealedIn(id)]));
  await store.alarm();
  console.log = log;
  assert.ok(
    logged.some(
      (line) => line.startsWith('cloud series values retry') && line.includes('"error":null'),
    ),
    logged.join('\n'),
  );
  assert.ok(sealedIn(failing) > 0, 'the retried file is sealed');
  for (const id of files)
    if (id !== failing) assert.equal(sealedIn(id), before.get(id), 'every other file is untouched');
  assert.equal(sealedIn(gap), 0, 'including the other unsealed one');
  assert.deepEqual(ownerIndex.seriesValuesState(sql, sealedValueLimit).failed, []);
  assert.equal(store.valuesRetryDue(), false, 'a retry runs once');
  assert.equal(store.valuesDue(), false);
  // A retry that resets is caught like a backfill step: marked, then recorded, not looped.
  sql.exec('UPDATE series SET sealed = NULL WHERE artifact_id = ?', failing);
  sql.exec("DELETE FROM meta WHERE key='series_values_retried'");
  sql.exec("INSERT OR REPLACE INTO meta(key, value) VALUES('series_values_try', ?)", failing);
  const reset = await ownerIndex.retrySeriesValues(
    sql,
    store.reader(),
    async () => new Uint8Array(),
    sealedValueLimit,
    failing,
  );
  assert.match(String(reset.error), /^reset/);
  assert.deepEqual(ownerIndex.seriesValuesState(sql, sealedValueLimit).failed, [failing]);
  assert.equal(store.valuesRetryDue(), false);
  delete env.SERIES_VALUES_RETRY;
  delete env.SERIES_VALUES_BACKFILL;
  store.artifactReader = undefined;
  assert.deepEqual(
    await get(owner, `/api/cloud/series?metric=health.steps&start=${dayAt(0)}&end=${dayAt(29)}`),
    answer,
    'the answers stay the same throughout',
  );
}

console.log(
  'series values: same answers as the files, re-sends, partial days, deletes, quota, privacy, backfill, failures and retry pass',
);
