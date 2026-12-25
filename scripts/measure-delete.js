// How long deletes take in a heavy account, and how many database rows they write (measure-first).
// Runs on this computer only, in local workerd with the production entry point
// (isolation/local.js): a year of dense data on staging cost about $7 a run in Durable Object row
// writes, and there is no option to send it there. Synthetic data only.
//
// Uploads DAYS Health.md days that each carry a probe metric (`deleteTimingProbe`), deletes that
// metric (so every file is redacted), then deletes the days. With FINAL it only does that one
// delete, which wipes the account: `all`, Health.md with its devices disconnected, or the whole
// account, timed until its last stored file is gone. Results go to .perf/ and stdout.
//   npm run measure:delete                      54 days of 10 samples (needs `npm run dashboard:build`)
//   DAYS=365 SAMPLES=10000 [MONTH=1] [FINAL=all|app|account] npm run measure:delete
//
// Compare local runs with each other. Local times are not Cloudflare's: no network, no CPU limit
// and a local disk in place of R2. The rows are what Cloudflare would bill.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sorted } from '../core/collections.js';
import { localTarget } from './isolation/local.js';

const final = process.env.FINAL ?? 'dates';
assert.ok(['dates', 'all', 'app', 'account'].includes(final), 'FINAL is all, app or account');
const days = Number(process.env.DAYS ?? 54);
const samples = Number(process.env.SAMPLES ?? 10);
const run = `${Date.now().toString(36)}-${final}-${process.pid}`;
const probe = 'healthmd.health_data#/deleteTimingProbe/values';
assert.ok(days > 0 && days <= 365, 'DAYS is at most the year of history an account may upload');

/** @param {Uint8Array|string} value */
const sha = (value) => createHash('sha256').update(value).digest('hex');
const sleep = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));
// Ending yesterday: a new account takes one year of history.
const dates = Array.from({ length: days }, (_, index) =>
  new Date(Date.now() - (days - index) * 86_400_000).toISOString().slice(0, 10),
);

/** A fictional Health.md day: a few activity values and SAMPLES probe values. @param {string} date */
function day(date) {
  return new TextEncoder().encode(
    JSON.stringify({
      schema: 'healthmd.health_data',
      schema_version: 8,
      date,
      raw_capture_status: 'complete',
      activity: { steps: 1000, exercise_minutes: 10 },
      deleteTimingProbe: {
        run,
        values: Array.from({ length: samples }, (_, index) => index % 97),
      },
    }),
  );
}

/** What the Worker logged: the store's delete lines (counts and phase times) and the SQLite rows
 * it read and wrote. @param {string} log */
function readLog(log) {
  const rows = { read: 0, written: 0, db_bytes: 0 };
  /** @type {any[]} */
  const deletes = [];
  for (const line of log.split('\n')) {
    const trace = /\{"cost_trace":\{[^}]*\}\}/.exec(line);
    if (trace) {
      const counts = JSON.parse(trace[0]).cost_trace;
      rows.read += counts.read;
      rows.written += counts.written;
      rows.db_bytes = Math.max(rows.db_bytes, counts.db_bytes);
    }
    const timing = /(cloud delete[a-z ]*) (\{.*\})/.exec(line);
    if (timing) deletes.push({ line: timing[1], ...JSON.parse(String(timing[2])) });
  }
  return { rows, deletes };
}

const target = await localTarget(false, { COST_TRACE: '1' });
try {
  const { origin, readLog: workerLog, stored } = target;
  assert.ok(target.local && workerLog && stored, 'runs on this computer only');
  const person = `delete-timing-${run}`;
  const country = target.headers('US');
  /** @param {string} path @param {string} [method] @param {unknown} [body] @param {import('./isolation/local.js').ClientKind} [as] */
  const call = async (path, method = 'GET', body = undefined, as = 'web') => {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: {
        ...country,
        Authorization: `Bearer ${await target.token(person, as)}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, value: /** @type {any} */ (await response.json()) };
  };
  const connected = await call(
    '/v1/connections',
    'POST',
    {
      app: 'health_md',
      device: { id: 'delete-timing', name: 'Delete timing', platform: 'apple' },
      profile: { id: 'daily', name: 'Daily to myself.md', schedule: 'Every day at 07:00' },
      purchase: {
        store: 'test',
        product_id: 'com.codybontecou.obsidianhealth.unlock',
        reference: person,
        expires_at: null,
      },
    },
    'health_md',
  );
  assert.equal(connected.status, 201, JSON.stringify(connected.value));
  const credential = String(connected.value.upload_credential);

  let transient = 0;
  const uploadStart = Date.now();
  for (const date of dates) {
    const bytes = day(date);
    const manifest = {
      schema: 'healthmd.agent_data_ingest',
      schema_version: 1,
      artifact_kind: 'health_data_daily',
      platform: 'apple',
      artifact_schema: 'healthmd.health_data',
      artifact_schema_version: 8,
      owner_date: date,
      physical_format: 'json',
      media_type: 'application/json',
      byte_count: bytes.length,
      sha256: sha(bytes),
      completeness: { type: 'complete' },
    };
    const line = new TextEncoder().encode(`${JSON.stringify(manifest)}\n`);
    const body = new Uint8Array(line.length + bytes.length);
    body.set(line);
    body.set(bytes, line.length);
    // A `transient` rejection is retried, as the apps do (up to 5 tries, a few seconds apart).
    /** @type {any} */
    let answer;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential, like an app's run
      const response = await fetch(`${origin}/v1/ingest`, {
        method: 'POST',
        headers: {
          ...country,
          Authorization: `Bearer ${credential}`,
          'Content-Type': 'application/x-healthmd-agent-data-ingest',
        },
        body,
      });
      // oxlint-disable-next-line no-await-in-loop -- as above
      answer = await response.json();
      if (answer.rejection?.code !== 'transient') break;
      transient += 1;
      // oxlint-disable-next-line no-await-in-loop -- backing off
      await sleep(attempt * 2000);
    }
    assert.equal(answer.outcome, 'accepted', `${date}: ${JSON.stringify(answer)}`);
    const done = dates.indexOf(date) + 1;
    if (done % 50 === 0) console.error(`uploaded ${done} of ${days} days`);
  }
  const uploadMs = Date.now() - uploadStart;
  await sleep(500); // the last log lines
  const uploadRows = readLog(workerLog()).rows;

  /** @param {unknown} selection @param {Record<string, unknown>} [extra] */
  const remove = async (selection, extra = {}) => {
    const start = Date.now();
    const first = await call('/api/cloud/delete', 'POST', {
      selection,
      confirm: 'delete',
      ...extra,
    });
    let answer = first.value;
    const answered = Date.now() - start;
    // 202: the job runs on in the store's alarm; follow it until it ends (or 30 minutes pass).
    while (
      first.status === 202 &&
      answer.status !== 'completed' &&
      Date.now() - start < 30 * 60_000
    ) {
      // oxlint-disable-next-line no-await-in-loop -- polling, as the web dialog does
      await sleep(250);
      // oxlint-disable-next-line no-await-in-loop -- as above
      answer = (await call(`/api/cloud/jobs/${answer.job_id}`)).value;
    }
    return {
      status: first.status,
      answer_ms: answered,
      client_ms: Date.now() - start,
      result: answer.status ?? answer.error,
      reason: answer.reason,
      redacted: answer.redacted_artifacts,
      deleted: answer.deleted_artifacts,
    };
  };
  // MONTH=1: first delete the first 31 days by date (whole files, no redaction), then the metric
  // over the rest.
  const partial = final === 'dates';
  const monthDates = partial && process.env.MONTH === '1' ? sorted(dates).slice(0, 31) : [];
  const month = monthDates.length
    ? await remove({ type: 'dates', start_date: monthDates[0], end_date: monthDates.at(-1) })
    : null;
  const metric = partial ? await remove({ type: 'metrics', metric_ids: [probe] }) : null;
  /** @type {any} */
  let cleanup;
  /** @type {any} */
  let leftover = null;
  if (final === 'account') {
    // The account id (for its storage keys) comes from an export link.
    let job = (await call('/api/cloud/export', 'POST')).value;
    for (let attempt = 0; attempt < 1800 && job.status !== 'completed'; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- polling the export job
      await sleep(1000);
      // oxlint-disable-next-line no-await-in-loop -- as above
      job = (await call(`/api/cloud/jobs/${job.job_id}`)).value;
    }
    assert.equal(job.status, 'completed', JSON.stringify(job.status));
    const [, place, accountId] =
      /\/api\/cloud\/exports\/(us|eu)\/([A-Za-z0-9_-]+)\//.exec(job.parts[0].url) ?? [];
    const region = place === 'eu' ? 'eu' : 'us';
    const keys = dates.map((date) => `acct/${accountId}/${date}/${sha(day(date))}`);
    // The purge lists and removes keys in order, 1,000 a page: the export part sorts last.
    const last = `acct/${accountId}/exports/${job.job_id}/part-${job.parts.length}.zip`;
    assert.ok(await stored(region, last), 'the export part is stored');
    assert.ok(await stored(region, String(keys[0])), 'a day is stored');
    const start = Date.now();
    const deleted = await call('/api/cloud/account/delete', 'POST', {
      confirm: 'delete my account',
    });
    const answered = Date.now() - start;
    // oxlint-disable-next-line no-await-in-loop -- polling the bucket
    while ((await stored(region, last)) && Date.now() - start < 20 * 60_000) await sleep(250);
    const goneMs = Date.now() - start;
    const left = await Promise.all(keys.map((key) => stored(region, key)));
    leftover = left.filter(Boolean).length;
    cleanup = {
      status: deleted.status,
      state: deleted.value.state,
      answer_ms: answered,
      files_gone_ms: goneMs,
    };
  } else {
    cleanup = await remove(
      final === 'all'
        ? { type: 'all' }
        : final === 'app'
          ? { type: 'app', app: 'health_md' }
          : { type: 'dates', start_date: dates[0], end_date: dates.at(-1) },
      final === 'app' ? { disconnect: true } : {},
    );
    const after = (await call('/api/cloud/apps')).value;
    leftover = (after.apps ?? []).reduce(
      (/** @type {number} */ sum, /** @type {any} */ app) => sum + Number(app.artifacts ?? 0),
      0,
    );
  }
  await sleep(500); // the last log lines
  const { rows, deletes } = readLog(workerLog());
  const result = {
    run,
    days,
    samples,
    upload_ms: uploadMs,
    transient_retries: transient,
    month_delete: month,
    metric_delete: metric,
    final,
    cleanup_delete: cleanup,
    files_left: leftover,
    rows_written: { upload: uploadRows.written, deletes: rows.written - uploadRows.written },
    rows_read: rows.read,
    db_bytes: rows.db_bytes,
    // Durable Objects bill $1 per million rows written after the month's first 50 million.
    row_writes_in_cloud_usd: Number((rows.written / 1e6).toFixed(4)),
    store: deletes,
  };
  mkdirSync('.perf', { recursive: true });
  writeFileSync(join('.perf', `delete-timing-${run}.json`), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
  assert.ok(rows.written > 0, 'the Worker logged its row counts');
  if (final !== 'account') assert.ok(deletes.length, 'the Worker logged its delete steps');
  if (month) assert.equal(month.result, 'completed');
  if (metric) {
    assert.equal(metric.result, 'completed');
    assert.equal(
      metric.redacted,
      days - (month?.deleted ?? 0),
      'every uploaded day still stored was redacted',
    );
  }
  if (final !== 'account') assert.equal(cleanup.result, 'completed');
  assert.equal(leftover, 0, 'no file left');
} finally {
  await target.close();
}
