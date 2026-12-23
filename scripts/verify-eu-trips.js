// Directory round trips per request (docs/cloud/eu-directory-plan.md): the family and sharing
// tables move to an EU D1, where each sequential query from the US costs about 130 ms. This
// counts, per route, every directory call (a batch is one) and the calls that touch a moved
// table, and fails when a route's calls on moved tables pass its limit. Parallel calls are counted one by one, so the
// numbers are an upper bound. Synthetic accounts only.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { noticeVersion } from '../core/parental-notice.js';
import {
  connect,
  directoryDb,
  env,
  healthDay,
  manifestOf,
  upload,
  workerModule,
} from './cloud-world.js';

const { cloudSharingRequest } = await workerModule('../worker/cloud/sharing-routes.js');
const { cloudAppRequest } = await workerModule('../worker/cloud/routes.js');
const { regionOf, storeIn } = await workerModule('../worker/cloud/accounts.js');
const { refreshGates } = await workerModule('../worker/cloud/consent-gate.js');

const moved = new RegExp(
  `\\b(${[
    'cloud_profiles',
    'families',
    'family_names',
    'family_members',
    'family_invites',
    'minor_ages',
    'guardian_consents',
    'share_edges',
    'shared_hidden',
  ].join('|')})\\b`,
);

// ---------------------------------------------------------------- counting

const real = env.DIRECTORY;
let trips = 0;
let movedTrips = 0;
/** @param {string[]} queries */
const count = (queries) => {
  if (process.env.EU_TRIPS_LOG)
    console.log('   ', queries.map((q) => q.replace(/\s+/g, ' ').slice(0, 110)).join(' | '));
  trips += 1;
  if (queries.some((q) => moved.test(q))) movedTrips += 1;
};
const counting = {
  /** @param {string} query */
  prepare(query) {
    const statement = real.prepare(query);
    return {
      /** @param {any[]} values */
      bind(...values) {
        const bound = statement.bind(...values);
        return {
          query,
          bound,
          first: () => (count([query]), bound.first()),
          all: () => (count([query]), bound.all()),
          run: () => (count([query]), bound.run()),
        };
      },
    };
  },
  withSession: () => counting,
  /** @param {any[]} statements */
  batch(statements) {
    count(statements.map((s) => s.query));
    return real.batch(statements.map((s) => s.bound));
  },
};
env.DIRECTORY = counting;

/** @param {() => Promise<unknown>} action */
async function measure(action) {
  trips = 0;
  movedTrips = 0;
  await action();
  return { trips, moved: movedTrips };
}

// ---------------------------------------------------------------- calls

/** @param {string} account @param {string} method @param {string} path @param {unknown} [body] */
async function call(account, method, path, body) {
  const response = await cloudSharingRequest(
    new Request(`https://cloud.test${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
    }),
    env,
    { subject: `subject-${account}`, client: 'myselfmd-dashboard', country: 'US' },
  );
  assert.ok(response, `${method} ${path} is routed`);
  const text = await response.text();
  const value = /** @type {any} */ (text ? JSON.parse(text) : null);
  assert.ok(response.status < 300, `${method} ${path}: ${response.status} ${text}`);
  return value;
}
const year = new Date().getUTCFullYear();
const intent = (/** @type {any} */ audience) => ({
  what: { type: 'some', categories: ['sleep'], metric_ids: [] },
  sensitive: [],
  from: null,
  until: null,
  detail: 'summary',
  bulk_download: false,
  audience,
});
const recordsQuery = {
  schema: 'healthmd.agent_data_query',
  schema_version: 1,
  operation: {
    type: 'records',
    metrics: { type: 'all_available' },
    sources: { type: 'all_available' },
    dates: { type: 'all_available' },
    times: { type: 'all_available' },
    detail_level: 'common',
  },
  page: { max_items: 100, max_bytes: 1_048_576, cursor: null },
};

// ---------------------------------------------------------------- the world

for (const [account, name] of /** @type {Array<[string, string]>} */ ([
  ['parent_a', 'Jordan'],
  ['parent_b', 'Riley'],
  ['teen_c', 'Sam'],
  ['child_d', 'Kit'],
]))
  // oxlint-disable-next-line no-await-in-loop -- ordered setup
  await call(account, 'PUT', '/api/cloud/profile', { name });
// Kit is 9, in the US: a guardian's consent is needed to store or share.
directoryDb.prepare('INSERT INTO minor_ages VALUES(?,?,?)').run('child_d', `${year - 9}-01`, 'US');
// Kit's store-held consent gate, as joining would have written it.
await refreshGates(env, { regionOf, storeIn }, ['child_d'], Date.now());
const jordanCredential = await connect('parent_a', 'health_md');
await upload(
  jordanCredential,
  manifestOf(healthDay('2026-03-15'), '2026-03-15'),
  healthDay('2026-03-15'),
);
await call('parent_a', 'PUT', '/api/cloud/shares', { intent: intent({ type: 'family' }) });
const kit = (await call('parent_a', 'GET', '/api/cloud/contacts')).people.find(
  (/** @type {any} */ p) => p.name === 'Kit',
).id;
const kitCredential = await connect('child_d', 'health_md');

// ---------------------------------------------------------------- the routes

/** [route, action, limit on trips to moved tables]: today's numbers, lowered as batching lands
 * to the plan's limits (read 1, uploads 0, pages 2). */
/** @type {Array<[string, () => Promise<unknown>, number]>} */
const routes = [
  [
    'POST /api/cloud/read',
    () => call('parent_b', 'POST', '/api/cloud/read', { owner: null, query: recordsQuery }),
    1,
  ],
  [
    '/v1/ingest (a child, refused)',
    async () => {
      const bytes = healthDay('2026-03-16');
      const line = Buffer.from(`${JSON.stringify(manifestOf(bytes, '2026-03-16'))}\n`);
      const response = await cloudAppRequest(
        new Request('http://cloud.test/v1/ingest', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${kitCredential}`,
            'Content-Type': 'application/x-healthmd-agent-data-ingest',
          },
          body: Buffer.concat([line, bytes]),
        }),
        env,
      );
      assert.equal(response?.status, 403);
    },
    // credentialRoute's transitional EXISTS(minor_ages); 0 once the backfill gives every family
    // member a gate copy (eu-directory-plan.md, step 3).
    1,
  ],
  ['GET /api/cloud/family', () => call('parent_a', 'GET', '/api/cloud/family'), 1],
  [
    'POST /api/cloud/family/consents',
    () =>
      call('parent_a', 'POST', '/api/cloud/family/consents', {
        child: kit,
        purpose: 'collection',
        notice_version: noticeVersion,
      }),
    8,
  ],
  [
    'POST /api/cloud/family/consents/withdraw',
    () =>
      call('parent_a', 'POST', '/api/cloud/family/consents/withdraw', {
        child: kit,
        purpose: 'collection',
      }),
    8,
  ],
  ['GET /api/cloud/shares', () => call('parent_a', 'GET', '/api/cloud/shares'), 2],
  [
    'PUT /api/cloud/shares',
    () => call('parent_a', 'PUT', '/api/cloud/shares', { intent: intent({ type: 'family' }) }),
    4,
  ],
  ['GET /api/cloud/contacts', () => call('parent_b', 'GET', '/api/cloud/contacts'), 1],
  ['GET /api/cloud/shared-with-me', () => call('parent_b', 'GET', '/api/cloud/shared-with-me'), 2],
  [
    'DELETE /api/cloud/family/members/:id',
    () => call('parent_a', 'DELETE', `/api/cloud/family/members/${kit}`),
    10,
  ],
];

/** @type {string[]} */
const lines = [];
/** @type {string[]} */
const over = [];
for (const [route, action, limit] of routes) {
  if (process.env.EU_TRIPS_LOG) console.log(route);
  // oxlint-disable-next-line no-await-in-loop -- one route at a time, so counts don't mix
  const measured = await measure(action);
  lines.push(
    `  ${route}: ${measured.trips} trips, ${measured.moved} on moved tables (limit ${limit})`,
  );
  if (measured.moved > limit) over.push(`${route}: ${measured.moved} > ${limit}`);
}
env.DIRECTORY = real;
console.log(`EU round trips per request:\n${lines.join('\n')}`);
assert.deepEqual(over, [], 'routes past their round-trip limit');
console.log('EU round trips: every route within its limit');
