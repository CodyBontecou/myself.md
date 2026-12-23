// Late phone use through the Read API (worker/cloud/read.js lateUseAs): an evening is shown only to
// viewers who may read the screen time records it is computed from, on the series route and its
// MCP tool alike, and the read is in the owner's access log. Fictional records only.
import assert from 'node:assert/strict';
import {
  connect,
  directoryDb,
  env,
  storeOf,
  upload,
  visitsManifest,
  workerModule,
} from './cloud-world.js';

const { cloudSharingRequest } = await workerModule('../worker/cloud/sharing-routes.js');
const metric = 'screentime.late_phone_minutes';
const days = ['2026-03-10', '2026-03-11', '2026-03-12'];

/** @param {string} account @param {string} method @param {string} path @param {unknown} [body] @param {string} [client] */
async function call(account, method, path, body, client = 'myselfmd-dashboard') {
  const response = await cloudSharingRequest(
    new Request(`https://cloud.test${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
    { subject: `subject-${account}`, client, country: 'US' },
  );
  assert.ok(response, `${method} ${path} is routed`);
  const text = await response.text();
  return { status: response.status, body: /** @type {any} */ (text ? JSON.parse(text) : null) };
}

// One phone: every day 30 minutes at 23:00 and 20 minutes at 01:00 (UTC).
/** @param {string} date */
const screenDay = (date) =>
  new TextEncoder().encode(
    JSON.stringify({
      format: 'screentime.md.device-day.v1',
      device: { id: 'd', name: 'Synthetic phone', platform: 'apple', kind: 'phone' },
      date,
      timezone: 'Etc/UTC',
      partial: false,
      records: [
        ['01', 20],
        ['23', 30],
      ].map(([hour, minutes]) => ({
        type: 'applications',
        source: 'native-usage',
        start: `${date}T${hour}:00:00Z`,
        end: `${date}T${hour}:59:00Z`,
        native: {
          identifier: 'com.example.synthetic',
          displayName: 'Synthetic App',
          durationMs: Number(minutes) * 60_000,
        },
      })),
    }),
  );
const phone = await connect('parent_a', 'screentime_md');
for (const date of days) {
  const bytes = screenDay(date);
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered uploads to one store
  await upload(
    phone,
    {
      ...visitsManifest(bytes, date),
      artifact_kind: 'screentime_device_day',
      artifact_schema: 'screentime.md.device-day',
    },
    bytes,
  );
}
// The store's alarm recomputes the queued evenings (cloud-world records alarms, doesn't run them).
await /** @type {any} */ (storeOf('parent_a')).alarm();
directoryDb
  .prepare('INSERT OR REPLACE INTO cloud_profiles VALUES(?,?,0)')
  .run('parent_a', 'Jordan');

const range = `start=${days[0]}&end=${days[2]}`;
/** @param {string} viewer @param {string|null} owner @param {string} [client] */
const series = async (viewer, owner, client) =>
  (
    await call(
      viewer,
      'GET',
      `/api/cloud/series?metric=${metric}&${range}${owner ? `&owner=${owner}` : ''}`,
      undefined,
      client,
    )
  ).body;

// The owner: each evening's 23:00 plus the next morning's 01:00; the last waits for its morning.
const own = await series('parent_a', null);
assert.equal(own.metric_id, metric);
assert.deepEqual(own.series[0].days, [
  { date: '2026-03-10', value: 50, provisional: false },
  { date: '2026-03-11', value: 50, provisional: false },
  { date: '2026-03-12', value: 30, provisional: true },
]);

/** @param {Record<string, unknown>} change */
const share = async (change) => {
  const saved = await call('parent_a', 'PUT', '/api/cloud/shares', {
    intent: {
      audience: { type: 'family' },
      what: { type: 'some', categories: ['screen_time'], metric_ids: [] },
      sensitive: [],
      from: null,
      until: null,
      detail: 'summary',
      bulk_download: false,
      ...change,
    },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
};
const jordanForRiley = async () =>
  (await call('parent_b', 'GET', '/api/cloud/shared-with-me')).body.owners[0]?.person.id;

// Before any share, Riley gets nothing (and has no handle for Jordan as a sharer yet).
assert.equal(await jordanForRiley(), undefined);

// Screen time shared with the family: Riley and Riley's assistant see the same evenings.
await share({});
const jordan = await jordanForRiley();
assert.ok(jordan);
const riley = await series('parent_b', jordan);
assert.deepEqual(riley.series[0].days, own.series[0].days);
assert.deepEqual(
  (await series('parent_b', jordan, 'claude-ai')).series[0].days,
  riley.series[0].days,
);
// Kit is 10: Kit's assistant reads nothing, not even shared data.
const jordanForKit = (await call('child_d', 'GET', '/api/cloud/shared-with-me')).body.owners[0]
  ?.person.id;
assert.ok(jordanForKit);
assert.deepEqual((await series('child_d', jordanForKit, 'claude-ai')).series[0].days, []);

// Only from the 11th: the evening of the 10th needs the 10th's records, so it is hidden.
await share({ from: '2026-03-11' });
assert.deepEqual(
  (await series('parent_b', jordan)).series[0].days.map((/** @type {any} */ d) => d.date),
  ['2026-03-11', '2026-03-12'],
);

// Sleep only: no screen time, no late phone use.
await share({ what: { type: 'some', categories: ['sleep'], metric_ids: [] } });
assert.deepEqual((await series('parent_b', jordan)).series[0].days, []);

// The owner sees who looked: Riley's reads, as screen time, never the values.
const log = (await call('parent_a', 'GET', '/api/cloud/access-log')).body.entries;
assert.ok(
  log.some(
    (/** @type {any} */ e) =>
      e.categories.includes('screen_time') && !JSON.stringify(e).includes('"value"'),
  ),
  JSON.stringify(log),
);

console.log(
  'late phone use read: owner, shares, from, other categories, assistants, children and access log passed',
);
