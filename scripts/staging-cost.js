// Cost per active user, measured on staging (docs/cloud/cost-per-user.md). Synthetic data only.
// Uploads synthetic days for each app at several sizes while `wrangler tail` records Cloudflare's own
// per-invocation CPU and wall time and the store's COST_TRACE lines (SQLite rows read/written,
// database size). Each profile's averages per upload go to .perf/ and stdout; no values or
// credentials are printed. The test account is shared: everything uses dates in 1998 and is
// deleted at the end (that delete is measured too).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
const run = Date.now().toString(36);
/** Where this run's 1998 days start (see the upload loop). */
const firstDay =
  Number.parseInt(createHash('sha256').update(run).digest('hex').slice(0, 8), 16) % 365;

/** @param {Uint8Array|string} value */
const sha = (value) => createHash('sha256').update(value).digest('hex');
const encode = (/** @type {unknown} */ value) => new TextEncoder().encode(JSON.stringify(value));
/** @param {string} date @param {number} index @param {number} count */
const instant = (date, index, count) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + Math.floor((index * 86_400_000) / count))
    .toISOString()
    .replace('.000Z', 'Z');

// ---------------------------------------------------------------- synthetic artifacts
// Shapes follow each app's schema closely enough that indexing produces one record per sample,
// visit, point or usage record, at about the bytes per record the apps measured.

/** Health.md daily JSON: `records` samples spread over typical metric arrays (~115 B each).
 * @param {string} date @param {number} records */
function healthDay(date, records) {
  const metrics = [
    ['heart_rate', 'count/min', 0.3],
    ['active_energy', 'kcal', 0.35],
    ['steps', 'count', 0.2],
    ['basal_energy', 'kcal', 0.1],
    ['sleep_stages', 'stage', 0.05],
  ];
  /** @type {Record<string, unknown>} */
  const day = {
    schema: 'healthmd.health_data',
    schema_version: 8,
    date,
    raw_capture_status: 'complete',
    activity: { steps: 8000 + records, active_energy_kcal: 450, exercise_minutes: 32 },
  };
  for (const [name, unit, share] of metrics) {
    const count = Math.round(records * Number(share));
    day[String(name)] = {
      samples: Array.from({ length: count }, (_, index) => ({
        startDate: instant(date, index, count),
        endDate: instant(date, index + 1, count),
        value: Math.round(((index * 37) % 100) * 10) / 10 + 50,
        unit,
        source: 'Synthetic Watch',
      })),
    };
  }
  return encode(day);
}

/** Whereday visits day (~180 B per visit or place). @param {string} date @param {number} visits */
function visitsDay(date, visits) {
  const places = Math.max(1, Math.round(visits * 0.7));
  return encode({
    schema: 'whereday.visits',
    schema_version: 1,
    date,
    timezone: 'Etc/UTC',
    places: Array.from({ length: places }, (_, index) => ({
      id: `p${index}`,
      name: `Synthetic place ${index}`,
      kind: 'other',
      latitude: 10 + index / 1000,
      longitude: 20 + index / 1000,
      radius_meters: 150,
    })),
    visits: Array.from({ length: visits }, (_, index) => ({
      id: `v${index}`,
      place_id: `p${index % places}`,
      arrivedAt: instant(date, index, visits),
      departedAt: instant(date, index + 0.5, visits),
    })),
  });
}

/** Whereday GPS points day (~120 B per point). @param {string} date @param {number} points */
function pointsDay(date, points) {
  return encode({
    schema: 'whereday.points',
    schema_version: 1,
    date,
    timezone: 'Etc/UTC',
    totalPoints: points,
    points: Array.from({ length: points }, (_, index) => ({
      timestamp: instant(date, index, points),
      latitude: 10 + index / 100_000,
      longitude: 20 + index / 100_000,
      horizontalAccuracy: 12,
      altitude: 40,
      speed: 1.4,
    })),
  });
}

/** screentime.md device-day (~380 B per record, as the app measured). @param {string} date @param {number} records */
function screenDay(date, records) {
  return encode({
    format: 'screentime.md.device-day.v1',
    device: { id: 'synthetic-phone', name: 'Synthetic iPhone', platform: 'apple', kind: 'phone' },
    date,
    timezone: 'Etc/UTC',
    updatedAt: `${date}T23:59:00Z`,
    partial: false,
    records: Array.from({ length: records }, (_, index) => ({
      type: 'applications',
      source: 'ios-device-activity',
      start: instant(date, index, records),
      end: instant(date, index + 1, records),
      durationSeconds: 600 + (index % 30),
      pickups: index % 7,
      notifications: index % 5,
      category: 'productivity',
      native: {
        identifier: `com.example.synthetic.app${index % 60}`,
        displayName: `Synthetic App ${index % 60}`,
        bundleCategory: 'public.app-category.productivity',
      },
    })),
  });
}

/** @type {Record<string, {app:'health_md'|'whereday'|'screentime_md', kind:string, platform:string, schema:string, artifactSchema:string|null, version:number}>} */
const kinds = {
  health: {
    app: 'health_md',
    kind: 'health_data_daily',
    platform: 'apple',
    schema: 'healthmd.agent_data_ingest',
    artifactSchema: 'healthmd.health_data',
    version: 8,
  },
  visits: {
    app: 'whereday',
    kind: 'whereday_visits_daily',
    platform: 'apple',
    schema: 'myselfmd.app_data_ingest',
    artifactSchema: 'whereday.visits',
    version: 1,
  },
  points: {
    app: 'whereday',
    kind: 'whereday_points_daily',
    platform: 'apple',
    schema: 'myselfmd.app_data_ingest',
    artifactSchema: 'whereday.points',
    version: 1,
  },
  screen: {
    app: 'screentime_md',
    kind: 'screentime_device_day',
    platform: 'apple',
    schema: 'myselfmd.app_data_ingest',
    artifactSchema: 'screentime.md.device-day',
    version: 1,
  },
};

/** Profiles: one per artifact size. `records` is the record count a day produces.
 * @type {{name:string, kind:keyof typeof kinds, records:number, days:number, build:(date:string, n:number)=>Uint8Array}[]} */
const profiles = [
  { name: 'health_phone_only', kind: 'health', records: 600, days: 8, build: healthDay },
  { name: 'health_phone_watch', kind: 'health', records: 4000, days: 6, build: healthDay },
  { name: 'health_heavy', kind: 'health', records: 12000, days: 4, build: healthDay },
  { name: 'whereday_visits_busy', kind: 'visits', records: 20, days: 8, build: visitsDay },
  { name: 'whereday_points_day', kind: 'points', records: 3000, days: 6, build: pointsDay },
  { name: 'screentime_light', kind: 'screen', records: 140, days: 8, build: screenDay },
  { name: 'screentime_heavy_phone', kind: 'screen', records: 300, days: 8, build: screenDay },
];
const only = process.argv[2]?.split(',');
const pace = Number(process.env.COST_PACE_MS ?? 0);

// ---------------------------------------------------------------- tail collection

/** @type {{at:number, raw:Record<string, any>}[]} */
const events = [];
const tail = spawn(
  resolve('node_modules/.bin/wrangler'),
  ['tail', '--config', config, '--format', 'json'],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
let buffer = '';
let depth = 0;
let inString = false;
let escaped = false;
let startIndex = -1;
tail.stdout.on('data', (chunk) => {
  const text = String(chunk);
  for (const char of text) {
    buffer += char;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') {
      if (depth === 0) startIndex = buffer.length - 1;
      depth++;
    } else if (char === '}') {
      depth--;
      if (depth === 0 && startIndex >= 0) {
        const raw = JSON.parse(buffer.slice(startIndex));
        events.push({ at: Number(raw.eventTimestamp ?? Date.now()), raw });
        buffer = '';
        startIndex = -1;
      }
    }
  }
});
let tailErrors = '';
tail.stderr.on('data', (chunk) => (tailErrors += String(chunk)));
const sleep = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));

// ---------------------------------------------------------------- workload

/** @param {string} token @param {'health_md'|'whereday'|'screentime_md'} app */
async function connect(token, app) {
  const products = {
    health_md: 'com.codybontecou.obsidianhealth.unlock',
    whereday: 'com.bontecou.isome.lifetime.individual',
    screentime_md: 'tech.isolated.screentime.lifetime',
  };
  const response = await fetch(`${origin}/v1/connections`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      app,
      device: { id: `cost-${app}`, name: 'Cost measurement', platform: 'apple' },
      profile: { id: 'daily', name: 'Daily to myself.md', schedule: 'Every day at 07:00' },
      purchase: {
        store: 'test',
        product_id: products[app],
        reference: `cost-${run}-${app}`,
        expires_at: null,
      },
    }),
  });
  const body = /** @type {any} */ (await response.json());
  assert.equal(response.status, 201, JSON.stringify(body));
  return String(body.upload_credential);
}

/** @param {string} credential @param {keyof typeof kinds} kindName @param {string} date @param {Uint8Array} bytes */
async function upload(credential, kindName, date, bytes) {
  const kind = kinds[kindName];
  if (!kind) throw new Error(kindName);
  const manifest = {
    schema: kind.schema,
    schema_version: 1,
    artifact_kind: kind.kind,
    platform: kind.platform,
    ...(kind.artifactSchema ? { artifact_schema: kind.artifactSchema } : {}),
    artifact_schema_version: kind.version,
    owner_date: date,
    physical_format: 'json',
    media_type: 'application/json',
    byte_count: bytes.length,
    sha256: sha(bytes),
    completeness: { type: 'complete' },
  };
  // As the apps do: ask whether the day is already stored, then send it.
  const known = await fetch(`${origin}/v1/ingest/known`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [{ artifact_kind: kind.kind, owner_date: date, sha256: sha(bytes) }],
    }),
  });
  assert.equal(known.status, 200);
  // Known bytes (stored, or deleted by an earlier run) are accepted without being stored, so they
  // would measure nothing.
  assert.deepEqual(await known.json(), { known: [false] }, `${kindName} ${date} is new`);
  const line = new TextEncoder().encode(`${JSON.stringify(manifest)}\n`);
  const body = new Uint8Array(line.length + bytes.length);
  body.set(line);
  body.set(bytes, line.length);
  const started = performance.now();
  const response = await fetch(`${origin}/v1/ingest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${credential}`,
      'Content-Type': 'application/x-healthmd-agent-data-ingest',
    },
    body,
  });
  const receipt = /** @type {any} */ (await response.json());
  assert.equal(receipt.outcome, 'accepted', JSON.stringify(receipt).slice(0, 300));
  return { ms: performance.now() - started, timing: response.headers.get('server-timing') ?? '' };
}

/** @param {{at:number, raw:Record<string, any>}[]} slice */
function summarize(slice) {
  let workerCpu = 0;
  let workerWall = 0;
  let workerInvocations = 0;
  let storeCpu = 0;
  let storeWall = 0;
  let storeInvocations = 0;
  let rowsRead = 0;
  let rowsWritten = 0;
  let dbBytes = 0;
  for (const { raw } of slice) {
    const durable = raw.executionModel === 'durableObject' || raw.entrypoint === 'CloudStore';
    if (durable) {
      storeInvocations++;
      storeCpu += Number(raw.cpuTime ?? 0);
      storeWall += Number(raw.wallTime ?? 0);
    } else {
      workerInvocations++;
      workerCpu += Number(raw.cpuTime ?? 0);
      workerWall += Number(raw.wallTime ?? 0);
    }
    for (const log of raw.logs ?? []) {
      for (const message of log.message ?? []) {
        if (typeof message !== 'string' || !message.includes('cost_trace')) continue;
        const trace = JSON.parse(message).cost_trace;
        rowsRead += trace.read;
        rowsWritten += trace.written;
        dbBytes = Math.max(dbBytes, trace.db_bytes);
      }
    }
  }
  return {
    workerInvocations,
    workerCpu,
    workerWall,
    storeInvocations,
    storeCpu,
    storeWall,
    rowsRead,
    rowsWritten,
    dbBytes,
  };
}

await sleep(8000); // tail connects
const tokens = {
  health_md: await signIn(target, {
    client: 'healthmd-phone',
    redirect: 'healthmd://myself-md/oauth',
    scope: 'myselfmd.connect',
  }),
  whereday: await signIn(target, {
    client: 'whereday-phone',
    redirect: 'whereday://myself-md/oauth',
    scope: 'myselfmd.connect',
  }),
  screentime_md: await signIn(target, {
    client: 'screentime-phone',
    redirect: 'screentimemd://myself-md/oauth',
    scope: 'myselfmd.connect',
  }),
};
/** @type {Record<string, string>} */
const credentials = {};
for (const app of /** @type {const} */ (['health_md', 'whereday', 'screentime_md'])) {
  // oxlint-disable-next-line no-await-in-loop -- one connection at a time keeps the tail windows clean
  credentials[app] = await connect(tokens[app], app);
}
await sleep(3000);

/** @type {{name:string, start:number, end:number, uploads:number, bytes:number, records:number, clientMs:number[]}[]} */
const windows = [];
assert.ok(profiles.reduce((sum, profile) => sum + profile.days, 0) <= 365, 'one run fits in 1998');
let dayOffset = 0;
for (const profile of profiles) {
  if (only && !only.includes(profile.name)) continue;
  const kind = kinds[profile.kind];
  if (!kind) continue;
  const window = {
    name: profile.name,
    start: Date.now(),
    end: 0,
    uploads: 0,
    bytes: 0,
    records: profile.records,
    clientMs: /** @type {number[]} */ ([]),
  };
  for (let day = 0; day < profile.days; day++) {
    // Dates differ per run: bytes deleted by an earlier run stay deleted (tombstones), so the
    // same day re-sent is accepted without being stored and would measure nothing.
    const date = new Date(Date.UTC(1998, 0, 1 + ((firstDay + dayOffset++) % 365)))
      .toISOString()
      .slice(0, 10);
    const bytes = profile.build(date, profile.records);
    // oxlint-disable-next-line no-await-in-loop -- uploads are sequential, like an app's run
    const result = await upload(String(credentials[kind.app]), profile.kind, date, bytes);
    window.uploads++;
    window.bytes += bytes.length;
    window.clientMs.push(Math.round(result.ms));
    // Optional pacing so `wrangler tail` keeps every event (it drops some under bursts).
    // oxlint-disable-next-line no-await-in-loop -- deliberate pause between uploads
    if (pace) await sleep(pace);
  }
  window.end = Date.now();
  windows.push(window);
  // oxlint-disable-next-line no-await-in-loop -- separate the windows in the tail
  await sleep(4000);
}

// Clean up the shared account, and measure what deleting a month of history costs.
const web = await signIn(target, {
  client: 'myselfmd-dashboard',
  redirect: `${origin}/dashboard/callback`,
  scope: 'openid profile email myselfmd offline_access',
});
const deleteStart = Date.now();
const deleted = await fetch(`${origin}/api/cloud/delete`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${web}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    selection: { type: 'dates', start_date: '1998-01-01', end_date: '1998-12-31' },
    confirm: 'delete',
  }),
}).then((response) => response.json());
const deleteEnd = Date.now();
for (const app of Object.keys(credentials)) {
  // oxlint-disable-next-line no-await-in-loop -- tidy, sequential
  await fetch(`${origin}/v1/connection`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${credentials[app]}` },
  });
}
await sleep(15000); // late tail events
tail.kill();

const results = windows.map((window) => {
  const totals = summarize(
    events.filter((event) => event.at >= window.start && event.at <= window.end + 2000),
  );
  const per = (/** @type {number} */ value) => Math.round((value / window.uploads) * 10) / 10;
  // oxlint-disable-next-line no-array-sort -- sorts a fresh copy; ES2022 types have no toSorted.
  const sorted = [...window.clientMs].sort((a, b) => a - b);
  return {
    profile: window.name,
    uploads: window.uploads,
    records_per_upload: window.records,
    bytes_per_upload: Math.round(window.bytes / window.uploads),
    per_upload: {
      worker_invocations: per(totals.workerInvocations),
      worker_cpu_ms: per(totals.workerCpu),
      store_invocations: per(totals.storeInvocations),
      store_cpu_ms: per(totals.storeCpu),
      store_wall_ms: per(totals.storeWall),
      rows_read: per(totals.rowsRead),
      rows_written: per(totals.rowsWritten),
    },
    db_bytes_after: totals.dbBytes,
    client_ms_p50: sorted[Math.floor(sorted.length / 2)],
  };
});
const deletion = {
  removed: deleted,
  ...summarize(events.filter((event) => event.at >= deleteStart && event.at <= deleteEnd + 2000)),
};
const report = {
  run,
  origin,
  measured_at: new Date().toISOString(),
  events: events.length,
  results,
  deletion,
};
mkdirSync('.perf', { recursive: true });
const file = join('.perf', `cost-${run}.json`);
writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
writeFileSync(
  join('.perf', `cost-${run}-tail.json`),
  `${JSON.stringify(events.map((event) => event.raw))}\n`,
);
console.log(JSON.stringify(report, null, 2));
if (!events.length) console.error(`no tail events: ${tailErrors.slice(0, 500)}`);
console.log(`wrote ${file}`);
