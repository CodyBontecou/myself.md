// Times GET /api/cloud/series with sealed values (docs/cloud/series-index.md, "Sealed values")
// against the old path (sealed values cleared, every file fetched, decrypted and parsed), on files
// shaped like production's Health.md days: a few dozen common values plus a lossless archive, about
// 1.5 MB at the median and 11 MB at the 90th percentile. Node stands in for workerd as in
// cloud-world.js, so absolute times differ; the split (files, bytes, parse) is the point.
// Fictional values only. Results go to .perf/ (gitignored).
//   node scripts/measure-daily-series.js [days=30] [medianKB=1500] [largeKB=11000]
/* oxlint-disable no-await-in-loop -- uploads and runs are sequential on purpose */
import { mkdirSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { connect, env, manifestOf, stores, upload, workerModule } from './cloud-world.js';

const days = Number(process.argv[2] ?? 30);
const medianKB = Number(process.argv[3] ?? 1500);
const largeKB = Number(process.argv[4] ?? 11_000);
const owner = 'parent_a';
const { cloudSharingRequest } = await workerModule('../worker/cloud/sharing-routes.js');

/** A fictional day of about `kb` kilobytes. @param {string} date @param {number} day @param {number} kb */
function healthDay(date, day, kb) {
  const record = (/** @type {number} */ i) => ({
    start: `${date}T${String(i % 24).padStart(2, '0')}:00:00Z`,
    end: `${date}T${String(i % 24).padStart(2, '0')}:05:00Z`,
    selected_metric_ids: ['heart_rate'],
    metadata: { device: 'Synthetic', note: 'x'.repeat(2800) },
    value: 60 + (i % 40),
  });
  const count = Math.max(1, Math.round((kb * 1000) / 2950));
  return new TextEncoder().encode(
    JSON.stringify({
      schema: 'healthmd.health_data',
      schema_version: 8,
      date,
      sleep: { totalDuration: 25_000 + day, deep: 4000 + day, rem: 5000 + day },
      activity: { steps: 5000 + day, flights: day % 7, active: 300 + day },
      vitals: { resting: { bpm: 55 + (day % 9) }, hrv: { ms: 40 + (day % 11) } },
      heart: { samples: Array.from({ length: 200 }, (_, i) => ({ t: i, bpm: 60 + (i % 30) })) },
      healthkit_record_archive: {
        schema: 'healthmd.healthkit_records',
        schema_version: 1,
        capture_status: 'complete',
        records: Array.from({ length: count }, (_, i) => record(i)),
      },
    }),
  );
}
const dateAt = (/** @type {number} */ index) =>
  new Date(Date.UTC(2026, 0, 1) + index * 86_400_000).toISOString().slice(0, 10);

const credential = await connect(owner, 'health_md');
let storedBytes = 0;
let started = performance.now();
for (let day = 0; day < days; day += 1) {
  // About one day in ten is a large one, as on production (p90 ≈ 11 MB).
  const bytes = healthDay(dateAt(day), day, day % 10 === 9 ? largeKB : medianKB);
  storedBytes += bytes.length;
  await upload(credential, manifestOf(bytes, dateAt(day)), bytes);
}
const uploadMs = performance.now() - started;
const store = /** @type {any} */ (stores.get(owner));

/** One series request as the dashboard sends it, with the route's own timing line. */
async function series() {
  /** @type {any} */
  let logged = null;
  const log = console.log;
  console.log = (/** @type {unknown[]} */ ...args) => {
    if (args[0] === 'cloud series') logged = JSON.parse(String(args[1]));
    else log(...args);
  };
  const at = performance.now();
  try {
    const response = await cloudSharingRequest(
      new Request(
        `https://cloud.test/api/cloud/series?metric=health.sleep_minutes&start=${dateAt(0)}&end=${dateAt(days - 1)}`,
      ),
      env,
      { subject: `subject-${owner}`, client: 'myselfmd-dashboard', country: 'US' },
    );
    const body = await response?.text();
    return { ms: Math.round(performance.now() - at), bytes: body?.length ?? 0, logged };
  } finally {
    console.log = log;
  }
}

/** Cold (a fresh reader, as after a store wakes) then warm. @param {string} label */
async function runs(label) {
  const out = [];
  for (let run = 0; run < 3; run += 1) {
    if (run === 0) store.artifactReader = undefined;
    out.push({ run: run === 0 ? 'cold' : 'warm', ...(await series()) });
  }
  console.log(label, JSON.stringify(out.map((r) => [r.run, r.ms, r.logged?.files])));
  return out;
}

const sealedNow = await runs('sealed');
const held = store.sql
  .exec('SELECT series_id, sealed FROM series WHERE sealed IS NOT NULL')
  .toArray()
  .map((/** @type {any} */ row) => [row.series_id, row.sealed]);
store.sql.exec('UPDATE series SET sealed = NULL');
const old = await runs('old path');
for (const [id, sealed] of held)
  store.sql.exec('UPDATE series SET sealed = ? WHERE series_id = ?', sealed, id);
// Upload cost of sealing: one more median day, timed with and without the extra parse.
started = performance.now();
const extra = healthDay(dateAt(days), days, medianKB);
await upload(credential, manifestOf(extra, dateAt(days)), extra);
const oneUploadMs = performance.now() - started;

const result = {
  at: new Date().toISOString(),
  days,
  stored_bytes: storedBytes,
  upload_ms: Math.round(uploadMs),
  one_median_upload_ms: Math.round(oneUploadMs),
  sealed_runs: held.length,
  old_path: old,
  sealed: sealedNow,
};
mkdirSync('.perf', { recursive: true });
const file = `.perf/daily-series-${days}d-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
console.log(`wrote ${file}`);
