// How long a partial delete takes on staging, and where the time goes (measure-first). Synthetic
// data only, in the shared reviewer account, on dates in 1998 (reserved for measurements):
// uploads DAYS Health.md days that each carry a probe metric (`deleteTimingProbe`) no real upload
// has, deletes that metric (so every file is redacted and nothing else of the account is touched),
// then deletes this run's days. `wrangler tail` records the store's `cloud delete` line (counts
// and phase times only). Results go to .perf/ and stdout; no values or credentials are printed.
//   DAYS=54 SAMPLES=10 [MONTH=1] [FINAL=app] node scripts/staging-delete-timing.js
// TESTER=tester-N FINAL=all|app|account: a synthetic tester instead (it must start empty), and only
// that one delete, which wipes it: `all`, Health.md with its devices disconnected, or the whole
// account, timed until its last R2 object is gone. Tester runs end by deleting the account.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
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
const tester = process.env.TESTER;
assert.ok(!tester || /^tester-([1-9]|1[0-2])$/.test(tester), 'TESTER is tester-1 … tester-12');
const password = tester
  ? String(JSON.parse(readFileSync('.local/staging/secrets.json', 'utf8')).SYNTHETIC_PASSWORD)
  : JSON.parse(readFileSync('.local/staging/reviewer.json', 'utf8')).password;
const target = { origin, issuer, password, ...(tester ? { username: tester } : {}) };
const final = process.env.FINAL ?? 'dates';
assert.ok(
  tester ? ['all', 'app', 'account'].includes(final) : ['dates', 'app'].includes(final),
  'all and account only on a tester',
);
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
const dashboard = {
  client: 'myselfmd-dashboard',
  redirect: `${origin}/dashboard/callback`,
  scope: 'openid profile email myselfmd offline_access',
};
/** @param {string} token @param {string} path @param {string} [method] @param {unknown} [body] */
const call = async (token, path, method = 'GET', body = undefined) => {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, value: /** @type {any} */ (await response.json()) };
};
if (tester) {
  const before = await call(await signIn(target, dashboard), '/api/cloud/apps');
  assert.equal(before.value.account, null, `${tester} starts with no account`);
}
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

let web = await signIn(target, dashboard);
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
    // A long job outlasts the sign-in: sign in again and keep following it.
    if (job.status === 401) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      web = await signIn(target, dashboard);
      continue;
    }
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
const month =
  monthDates.length && !tester
    ? await remove({
        type: 'dates',
        start_date: monthDates[0],
        end_date: monthDates.at(-1),
      })
    : null;
const metric = tester ? null : await remove({ type: 'metrics', metric_ids: [probe] });
// The R2 bucket, read directly (wrangler can get but not list): is this key still stored?
const buckets = Object.fromEntries(
  staging.r2_buckets.map((/** @type {any} */ bucket) => [bucket.binding, bucket]),
);
/** @param {'us'|'eu'} region @param {string} key */
const stored = (region, key) => {
  const bucket = buckets[region === 'eu' ? 'CLOUD_EU' : 'CLOUD_US'];
  try {
    execFileSync(
      resolve('node_modules/.bin/wrangler'),
      [
        'r2',
        'object',
        'get',
        `${bucket.bucket_name}/${key}`,
        '--remote',
        '--pipe',
        ...(bucket.jurisdiction ? ['--jurisdiction', bucket.jurisdiction] : []),
        '--config',
        config,
      ],
      { stdio: ['ignore', 'ignore', 'ignore'] },
    );
    return true;
  } catch {
    return false;
  }
};
/** @type {any} */
let cleanup;
/** @type {any} */
let leftover = null;
if (final === 'account') {
  // The account id (for its R2 keys) from an export link, as the tester check does.
  /** @type {any} */
  let job = (await call(web, '/api/cloud/export', 'POST')).value;
  for (let attempt = 0; attempt < 600 && job.status !== 'completed'; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polling the export job
    await sleep(3000);
    // oxlint-disable-next-line no-await-in-loop -- as above
    job = (await call(web, `/api/cloud/jobs/${job.job_id}`)).value;
  }
  assert.equal(job.status, 'completed', JSON.stringify(job.status));
  const [, region, accountId] =
    /\/api\/cloud\/exports\/(us|eu)\/([A-Za-z0-9_-]+)\//.exec(job.parts[0].url) ?? [];
  const keys = dates.map((date) => `acct/${accountId}/${date}/${sha(day(date))}`);
  // The purge lists and removes keys in order, 1,000 a page: the export part sorts last.
  const last = `acct/${accountId}/exports/${job.job_id}/part-${job.parts.length}.zip`;
  assert.ok(stored(/** @type {'us'|'eu'} */ (region), last), 'the export part is stored');
  assert.ok(stored(/** @type {'us'|'eu'} */ (region), String(keys[0])), 'a day is stored');
  const start = Date.now();
  const deleted = await call(web, '/api/cloud/account/delete', 'POST', {
    confirm: 'delete my account',
  });
  const answered = Date.now() - start;
  let polls = 0;
  while (stored(/** @type {'us'|'eu'} */ (region), last) && polls < 600) {
    polls += 1;
    // oxlint-disable-next-line no-await-in-loop -- polling the bucket
    await sleep(2000);
  }
  const goneMs = Date.now() - start;
  // Every 20th day's file, the first and the last.
  const sample = keys.filter((_, index) => index % 20 === 0 || index === keys.length - 1);
  leftover = sample.filter((key) => stored(/** @type {'us'|'eu'} */ (region), key)).length;
  cleanup = {
    status: deleted.status,
    state: deleted.value.state,
    answer_ms: answered,
    r2_gone_ms: goneMs,
    sampled_keys: sample.length,
    sampled_left: leftover,
  };
} else {
  const year = { start_date: '1998-01-01', end_date: '1998-12-31' };
  cleanup = await remove(
    final === 'all'
      ? { type: 'all' }
      : final === 'app'
        ? { type: 'app', app: 'health_md', ...(tester ? {} : year) }
        : { type: 'dates', ...year },
    final === 'app' && tester ? { disconnect: true } : {},
  );
  const after = (await call(web, '/api/cloud/apps')).value;
  leftover = {
    artifacts: (after.apps ?? []).reduce(
      (/** @type {number} */ sum, /** @type {any} */ app) => sum + Number(app.artifacts ?? 0),
      0,
    ),
    used_bytes: after.plan?.used_bytes ?? null,
    delete_jobs: (after.delete_jobs ?? []).length,
  };
}
if (final !== 'account')
  await fetch(`${origin}/v1/connection`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${credential}` },
  });
// A tester leaves no account behind (the isolation suite signs it in again).
if (tester && final !== 'account') {
  const gone = await call(web, '/api/cloud/account/delete', 'POST', {
    confirm: 'delete my account',
  });
  assert.equal(gone.status, 202, JSON.stringify(gone.value));
}
await sleep(15000); // late tail events
tail.kill();
// The tail prints whole events as JSON objects one after another. Each store event's delete lines
// (counts and phase times only), with when it ran, its wall and CPU time, and its outcome; a reset
// (CPU or memory limit) shows as an event outcome or exception, not as a log line.
/** @param {string} text */
const events = (text) => {
  const found = [];
  let depth = 0;
  let from = -1;
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '\\') index += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') {
      if (depth === 0) from = index;
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          found.push(JSON.parse(text.slice(from, index + 1)));
        } catch {
          // a cut-off event at the end
        }
      }
    }
  }
  return found;
};
const deleteLines = [];
let resets = 0;
for (const event of events(tailOutput)) {
  const lines = (event.logs ?? []).filter(
    (/** @type {any} */ line) =>
      Array.isArray(line.message) && String(line.message[0]).startsWith('cloud delete'),
  );
  const failed = event.outcome !== 'ok' || (event.exceptions ?? []).length;
  if (failed && /limit|reset/i.test(JSON.stringify(event.exceptions ?? []) + event.outcome))
    resets += 1;
  for (const line of lines) {
    let detail = {};
    try {
      detail = JSON.parse(String(line.message[1]));
    } catch {
      // a line with no JSON part
    }
    deleteLines.push({
      line: String(line.message[0]),
      at: event.eventTimestamp,
      event: event.event?.request ? 'request' : 'alarm',
      wall_ms: event.wallTime,
      cpu_ms: event.cpuTime,
      outcome: event.outcome,
      ...detail,
    });
  }
}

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
  tester: tester ?? null,
  left_after: leftover,
  store: deleteLines,
  platform_resets: resets,
};
mkdirSync('.perf', { recursive: true });
writeFileSync(join('.perf', `delete-timing-${run}.json`), `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
if (!deleteLines.length) console.error(`no delete lines in the tail: ${tailErrors.slice(0, 300)}`);
if (metric) {
  assert.equal(metric.result, 'completed');
  assert.equal(
    metric.redacted,
    days - (month?.deleted ?? 0),
    'every uploaded day still stored was redacted',
  );
}
if (month) assert.equal(month.result, 'completed');
if (final === 'account') assert.equal(cleanup.sampled_left, 0, 'no sampled file left');
else assert.equal(cleanup.result, 'completed');
