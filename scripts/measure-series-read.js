// Times Read API pages for a narrow share window over a long, dense history (docs/cloud/series-index.md:
// "measure narrow share windows over long history"). Node stands in for workerd as in
// verify-read-api-store.js. Fictional values only. Results go to .perf/ (gitignored).
//   node scripts/measure-series-read.js [days=180] [samples=1000]
import { mkdirSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { connect, manifestOf, storeOf, upload } from './cloud-world.js';

const days = Number(process.argv[2] ?? 180);
const samples = Number(process.argv[3] ?? 1000);
const owner = 'parent_a';
const viewer = {
  account: 'parent_b',
  principal: 'person',
  client: { kind: 'web', id: 'web-client', name: 'myself.md' },
};

/** A fictional dense day: `samples` placeholder activity samples. @param {string} date */
const denseDay = (date) =>
  new TextEncoder().encode(
    JSON.stringify({
      schema: 'healthmd.health_data',
      schema_version: 8,
      date,
      activity: { samples: Array.from({ length: samples }, (_, i) => ({ i, v: i % 7 })) },
      sleep: { total_hours: 7 },
    }),
  );
const dateAt = (/** @type {number} */ index) =>
  new Date(Date.UTC(2026, 0, 1) + index * 86_400_000).toISOString().slice(0, 10);

let started = performance.now();
const credential = await connect(owner, 'health_md');
for (let day = 0; day < days; day += 1) {
  const bytes = denseDay(dateAt(day));
  // oxlint-disable-next-line eslint/no-await-in-loop -- one store, uploads in order
  await upload(credential, manifestOf(bytes, dateAt(day)), bytes);
}
const uploadMs = performance.now() - started;
// Let the alarm finish any backfill, so both read paths see a settled store.
const store = /** @type {any} */ (storeOf(owner));
for (let step = 0; step < 10_000 && store.seriesBackfillPending?.(); step += 1)
  // oxlint-disable-next-line eslint/no-await-in-loop -- sequential alarm steps
  await store.alarm?.();

// The narrow window: a share of the last week only (`from` is a civil date; `until` is the
// share's expiry, not a data date).
const from = dateAt(days - 7);
const until = dateAt(days - 1);
await store.manageShares(
  { account: owner, principal: 'person' },
  {
    owner,
    type: 'save',
    intent: {
      audience: { type: 'person', account: 'parent_b' },
      what: { type: 'some', categories: ['activity'], metricIds: [] },
      sensitive: [],
      from,
      until: null,
      detail: 'full',
      bulkDownload: false,
    },
  },
);
await store.sharingCatalogChanged?.(owner);

// Rows the index hands back (what a Durable Object bills as rows read, roughly).
let rowsRead = 0;
const realExec = store.sql.exec.bind(store.sql);
store.sql.exec = (/** @type {string} */ query, /** @type {any[]} */ ...bindings) => {
  const cursor = realExec(query, ...bindings);
  const toArray = cursor.toArray.bind(cursor);
  cursor.toArray = () => {
    const rows = toArray();
    rowsRead += rows.length;
    return rows;
  };
  return cursor;
};
const all = { type: 'all_available' };
/** Every page of one operation, timed. @param {Record<string, unknown>} operation */
async function pages(operation) {
  /** @type {string|null} */
  let cursor = null;
  const result = {
    pages: 0,
    items: 0,
    ms: 0,
    index_ms: 0,
    r2_ms: 0,
    first_page_ms: 0,
    rows_read: 0,
    /** @type {number[]} */
    record_counts: [],
  };
  const rowsBefore = rowsRead;
  for (let page = 0; page < 10_000; page += 1) {
    const t = performance.now();
    const { response, timing } = /** @type {any} */ (
      // oxlint-disable-next-line eslint/no-await-in-loop -- ordered pages
      await store.readAs(viewer, {
        owner,
        query: {
          schema: 'healthmd.agent_data_query',
          schema_version: 1,
          operation,
          page: { max_items: 500, max_bytes: 1_048_576, cursor },
        },
      })
    );
    const ms = performance.now() - t;
    if (page === 0) result.first_page_ms = ms;
    result.ms += ms;
    result.index_ms += timing?.index_ms ?? 0;
    result.r2_ms += timing?.r2_ms ?? 0;
    result.pages += 1;
    result.items += response.items.length;
    for (const item of response.items)
      if (item.type === 'metric') result.record_counts.push(item.record_count);
    cursor = response.next_cursor;
    if (cursor === null) break;
  }
  result.rows_read = rowsRead - rowsBefore;
  for (const key of /** @type {const} */ (['ms', 'index_ms', 'r2_ms', 'first_page_ms']))
    result[key] = Math.round(result[key]);
  return result;
}
const recordsOp = (/** @type {any} */ dates) => ({
  type: 'records',
  metrics: all,
  sources: all,
  dates,
  times: all,
  detail_level: 'common',
});
started = performance.now();
const report = {
  days,
  samples_per_day: samples,
  window: { from, until },
  upload_ms: Math.round(uploadMs),
  records_all_dates: await pages(recordsOp(all)),
  records_window_dates: await pages(
    recordsOp({ type: 'exact', start_date: from, end_date: until }),
  ),
  catalog: await pages({ type: 'catalog' }),
};
console.log(JSON.stringify(report, null, 2));
mkdirSync(new URL('../.perf/', import.meta.url), { recursive: true });
writeFileSync(
  new URL(`../.perf/series-read-${days}x${samples}-${Date.now()}.json`, import.meta.url),
  JSON.stringify(report, null, 2),
);
