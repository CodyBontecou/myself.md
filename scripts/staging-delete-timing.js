// How long a partial delete takes on staging, and where the time goes (measure-first). Synthetic
// data only, in the shared reviewer account, on dates in 1998 (reserved for measurements):
// uploads DAYS Health.md days that each carry a probe metric (`deleteTimingProbe`) no real upload
// has, deletes that metric (so every file is redacted and nothing else of the account is touched),
// then deletes this run's days. `wrangler tail` records the store's `cloud delete` line (counts
// and phase times only). Results go to .perf/ and stdout; no values or credentials are printed.
//   DAYS=54 SAMPLES=10 [MONTH=1] node scripts/staging-delete-timing.js
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sorted } from '../core/collections.js';
import { signIn } from './staging-e2e.js';

const config = resolve('wrangler.staging.jsonc');
const staging = JSON.parse(
  readFileSync(config, 'utf8')
    .replaceAll(/^\s*\/\/.*$/gm, '')
    .replaceAll(/,(\s*[}\]])/g, '$1'),
);
const origin = String(staging.vars.PUBLIC_URL);
const issuer = String(staging.vars.OAUTH_ISSUER);
const password = JSON.parse(readFileSync('.local/staging/reviewer.json', 'utf8')).password;
const target = { origin, issuer, password };
const days = Number(process.env.DAYS ?? 54);
const samples = Number(process.env.SAMPLES ?? 10);
const run = Date.now().toString(36);
const probe = 'healthmd.health_data#/deleteTimingProbe/values';
assert.ok(days > 0 && days <= 365, 'DAYS fits in 1998');

/** @param {Uint8Array|string} value */
const sha = (value) => createHash('sha256').update(value).digest('hex');
const sleep = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));
// Dates differ per run: deleted bytes stay deleted (tombstones), so a re-sent day measures nothing.
const firstDay = Number.parseInt(sha(run).slice(0, 8), 16) % 365;
const dates = Array.from({ length: days }, (_, index) =>
  new Date(Date.UTC(1998, 0, 1 + ((firstDay + index) % 365))).toISOString().slice(0, 10),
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
      // The run id makes the bytes new: a day deleted by an earlier run stays deleted (tombstoned)
      // and the same bytes sent again would be accepted without being stored.
      deleteTimingProbe: {
        run,
        values: Array.from({ length: samples }, (_, index) => index % 97),
      },
    }),
  );
}

// ---------------------------------------------------------------- tail: the store's delete line

const tail = spawn(
  resolve('node_modules/.bin/wrangler'),
  ['tail', '--config', config, '--format', 'json'],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
let tailOutput = '';
tail.stdout.on('data', (chunk) => (tailOutput += String(chunk)));
let tailErrors = '';
tail.stderr.on('data', (chunk) => (tailErrors += String(chunk)));

// ---------------------------------------------------------------- workload

await sleep(8000); // tail connects
const phone = await signIn(target, {
  client: 'healthmd-phone',
  redirect: 'healthmd://myself-md/oauth',
  scope: 'myselfmd.connect',
});
const connected = await fetch(`${origin}/v1/connections`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    app: 'health_md',
    device: { id: 'delete-timing', name: 'Delete timing', platform: 'apple' },
    profile: { id: 'daily', name: 'Daily to myself.md', schedule: 'Every day at 07:00' },
    purchase: {
      store: 'test',
      product_id: 'com.codybontecou.obsidianhealth.unlock',
      reference: `delete-timing-${run}`,
      expires_at: null,
    },
  }),
});
const connection = /** @type {any} */ (await connected.json());
assert.equal(connected.status, 201, JSON.stringify(connection));
const credential = String(connection.upload_credential);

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
}
const uploadMs = Date.now() - uploadStart;

const web = await signIn(target, {
  client: 'myselfmd-dashboard',
  redirect: `${origin}/dashboard/callback`,
  scope: 'openid profile email myselfmd offline_access',
});
/** @param {unknown} selection @param {Record<string, unknown>} [extra] */
const remove = async (selection, extra = {}) => {
  const start = Date.now();
  const response = await fetch(`${origin}/api/cloud/delete`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${web}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ selection, confirm: 'delete', ...extra }),
  });
  let answer = /** @type {any} */ (await response.json());
  const answered = Date.now() - start;
  // 202: the job runs on in the store's alarm; follow it until it ends (or 30 minutes pass).
  let polls = 0;
  while (response.status === 202 && answer.status !== 'completed' && polls < 360) {
    polls += 1;
    // oxlint-disable-next-line no-await-in-loop -- polling, as the web dialog does
    await sleep(5000);
    // oxlint-disable-next-line no-await-in-loop -- as above
    const job = await fetch(`${origin}/api/cloud/jobs/${answer.job_id}`, {
      headers: { Authorization: `Bearer ${web}` },
    });
    // oxlint-disable-next-line no-await-in-loop -- as above
    answer = await job.json();
  }
  return {
    status: response.status,
    answer_ms: answered,
    client_ms: Date.now() - start,
    result: answer.status ?? answer.error,
    reason: answer.reason,
    redacted: answer.redacted_artifacts,
    deleted: answer.deleted_artifacts,
  };
};
// MONTH=1: first delete this run's first 31 days by date (whole files, no redaction), then the
// metric over the rest.
const monthDates = process.env.MONTH === '1' ? sorted(dates).slice(0, 31) : [];
const month = monthDates.length
  ? await remove({
      type: 'dates',
      start_date: monthDates[0],
      end_date: monthDates.at(-1),
    })
  : null;
const metric = await remove({ type: 'metrics', metric_ids: [probe] });
// FINAL=app: the last delete (which also cleans up) is Health.md's data in 1998; otherwise the
// year by date. Both remove the whole 1998 run and nothing else of the shared reviewer account
// (no `all`, no disconnecting its other devices: those need an account of their own).
const final = process.env.FINAL ?? 'dates';
const year = { start_date: '1998-01-01', end_date: '1998-12-31' };
const cleanup = await remove(
  final === 'app' ? { type: 'app', app: 'health_md', ...year } : { type: 'dates', ...year },
);
await fetch(`${origin}/v1/connection`, {
  method: 'DELETE',
  headers: { Authorization: `Bearer ${credential}` },
});
await sleep(15000); // late tail events
tail.kill();
// The store's line: ["cloud delete", "<json>"] (or "cloud delete failed") in the event's logs.
const deleteLines = [
  ...tailOutput.matchAll(/"cloud delete( failed)?",\s*"((?:[^"\\]|\\.)*)"/g),
].map((match) =>
  Object.assign({ failed: Boolean(match[1]) }, JSON.parse(JSON.parse(`"${match[2]}"`))),
);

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
  store: deleteLines,
};
mkdirSync('.perf', { recursive: true });
writeFileSync(join('.perf', `delete-timing-${run}.json`), `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
if (!deleteLines.length) console.error(`no delete lines in the tail: ${tailErrors.slice(0, 300)}`);
assert.equal(metric.result, 'completed');
if (month) assert.equal(month.result, 'completed');
assert.equal(
  metric.redacted,
  days - (month?.deleted ?? 0),
  'every uploaded day still stored was redacted',
);
assert.equal(cleanup.result, 'completed');
