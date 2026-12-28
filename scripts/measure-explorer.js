// Times the health explorer's daily read (docs/cloud/explorer.md) on a synthetic account: every
// metric, one file a day, from sealed values and from files. Fictional values only.
// Usage: node scripts/measure-explorer.js [days]; results go to .perf/ (gitignored).
import { mkdirSync, writeFileSync } from 'node:fs';
import { shiftDate } from '../core/daily-names.js';
import { explorerMetrics } from '../core/explorer-metrics.js';
import { connect, manifestOf, stores, storeOf, upload } from './cloud-world.js';

const count = Number(process.argv[2] ?? 200);
const today = new Date().toISOString().slice(0, 10);
const viewer = {
  account: 'parent_a',
  principal: 'person',
  client: { kind: 'web', id: 'w', name: 'w' },
};

/** @param {string} date @param {number} index */
function file(date, index) {
  /** @type {Record<string, any>} */
  const out = { schema: 'healthmd.health_data', schema_version: 8, date };
  for (const [at, { sources }] of explorerMetrics.entries()) {
    const path = String(sources[0]?.metric).split('#/')[1]?.split('/') ?? [];
    let node = out;
    for (const part of path.slice(0, -1)) node = node[part] ??= {};
    node[path.at(-1) ?? 'x'] = 100 + ((index * (at + 3)) % 37);
  }
  return new TextEncoder().encode(JSON.stringify(out));
}
const credential = await connect('parent_a', 'health_md');
for (let index = 0; index < count; index += 1) {
  const date = shiftDate(today, index - count);
  const bytes = file(date, index);
  // oxlint-disable-next-line no-await-in-loop -- uploads in order
  await upload(credential, manifestOf(bytes, date), bytes);
}
/** @type {Array<Record<string, unknown>>} */
const results = [];
/** @param {string} name @param {number} days @param {string[]} [metrics] */
async function time(name, days, metrics) {
  const times = [];
  let size = 0;
  for (let run = 0; run < 5; run += 1) {
    const from = performance.now();
    // oxlint-disable-next-line no-await-in-loop -- one at a time, to time each
    const answer = await storeOf('parent_a').explorer('daily', viewer, {
      start: shiftDate(today, -days),
      end: today,
      ...(metrics ? { metrics } : {}),
    });
    times.push(performance.now() - from);
    size = JSON.stringify(answer).length;
  }
  times.sort((a, b) => a - b);
  results.push({
    name,
    days,
    median_ms: Math.round(times[2] ?? 0),
    kilobytes: Math.round(size / 1024),
  });
}
const log = console.log;
console.log = () => {};
await time('all metrics', 60);
await time('all metrics', 150);
await time('all metrics', count);
await time(
  'four metrics',
  count,
  explorerMetrics.slice(0, 4).map(({ id }) => id),
);
/** @type {any} */ (stores.get('parent_a')).sql.exec('UPDATE series SET sealed = NULL');
await time('all metrics, from files', 24);
console.log = log;
console.table(results);
mkdirSync('.perf', { recursive: true });
writeFileSync(
  '.perf/explorer.json',
  JSON.stringify({ at: new Date().toISOString(), results }, null, 2),
);
