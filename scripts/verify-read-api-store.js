// Isolation checks for the Read API against the real CloudStore: ingest's own migrations, upload
// route, indexer, encryption and owner index (worker/cloud/store.js, routes.js, owner-index.js),
// with sharing's readAs and manageShares on top. Node stands in for workerd: SQLite backs the
// Durable Object storage and D1, a Map backs R2, and `cloudflare:workers` is a minimal stub.
// The scripted workerd suite (verify-cloud-app-api.js) covers the HTTP edges; this one covers who
// sees what. Synthetic accounts and fictional values only.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { sorted } from '../core/collections.js';

const stub =
  'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }';
// Synchronous hooks from Node 22.15; older Node 22 releases take the same resolver as a loader.
const hooks = /** @type {any} */ (nodeModule);
if (typeof hooks.registerHooks === 'function')
  hooks.registerHooks({
    resolve: (
      /** @type {string} */ specifier,
      /** @type {unknown} */ context,
      /** @type {Function} */ next,
    ) =>
      specifier === 'cloudflare:workers'
        ? { url: stub, shortCircuit: true }
        : next(specifier, context),
  });
else
  hooks.register(
    `data:text/javascript,${encodeURIComponent(`export async function resolve(specifier, context, next) {
      return specifier === 'cloudflare:workers' ? { url: ${JSON.stringify(stub)}, shortCircuit: true } : next(specifier, context);
    }`)}`,
  );
// Imported by URL: they're Worker modules, type-checked by the Worker config, not this one.
/** @param {string} path @returns {Promise<any>} */
const workerModule = (path) => import(new URL(path, import.meta.url).href);
const { CloudStore } = await workerModule('../worker/cloud/store.js');
const { cloudAppRequest } = await workerModule('../worker/cloud/routes.js');

// ---------------------------------------------------------------- runtime stand-ins

/** @param {DatabaseSync} db */
function sqlOf(db) {
  return {
    /** @param {string} query @param {Array<string|number|null>} bindings */
    exec(query, ...bindings) {
      if (bindings.length === 0 && /;\s*\S/.test(query.trim().replace(/;$/, ''))) {
        db.exec(query);
        return { toArray: () => [], one: () => undefined };
      }
      const rows = /** @type {any[]} */ (db.prepare(query).all(...bindings));
      return { toArray: () => rows, one: () => rows[0] };
    },
  };
}
/** @param {DatabaseSync} db */
function d1Of(db) {
  const d1 = {
    /** @param {string} query */
    prepare(query) {
      const statement = db.prepare(query);
      return {
        /** @param {any[]} values */
        bind: (...values) => ({
          first: async () => /** @type {any} */ (statement.get(...values)) ?? null,
          all: async () => ({ results: /** @type {any[]} */ (statement.all(...values)) }),
          run: async () => statement.run(...values),
        }),
      };
    },
    withSession: () => d1,
    /** @param {any[]} statements */
    batch: async (statements) => Promise.all(statements.map((s) => s.run())),
  };
  return d1;
}
/** An R2 bucket in memory; records what was written, to check nothing leaves encrypted. */
function bucket() {
  /** @type {Map<string, Uint8Array>} */
  const objects = new Map();
  return {
    objects,
    /** @param {string} key @param {Uint8Array|ArrayBuffer} value */
    async put(key, value) {
      objects.set(key, new Uint8Array(value instanceof Uint8Array ? value : new Uint8Array(value)));
    },
    /** @param {string} key */
    async get(key) {
      const value = objects.get(key);
      return value ? { arrayBuffer: async () => value.slice().buffer } : null;
    },
    /** @param {string|string[]} keys */
    async delete(keys) {
      for (const key of [keys].flat()) objects.delete(key);
    },
  };
}

const directoryDb = new DatabaseSync(':memory:');
directoryDb.exec(readFileSync(new URL('../worker/directory.sql', import.meta.url), 'utf8'));
/** @type {Map<string, any>} */
const stores = new Map();
/** @type {Record<string, any>} */
const env = {
  DIRECTORY: d1Of(directoryDb),
  CLOUD_US: bucket(),
  CLOUD_EU: bucket(),
  CLOUD_MASTER_KEY: randomBytes(32).toString('hex'),
  CLOUD_READ_SECRET: 'synthetic-read-secret',
  IDENTITY_SECRET: 'synthetic-identity-secret',
  ALLOW_HTTP_DEV: '1',
  CLOUD_STORES: {
    /** @param {string} name */
    getByName(name) {
      let store = stores.get(name);
      if (!store) {
        const db = new DatabaseSync(':memory:');
        store = new CloudStore(
          /** @type {any} */ ({
            storage: {
              sql: sqlOf(db),
              /** @template T @param {() => T} action */
              transactionSync(action) {
                db.exec('SAVEPOINT tx');
                try {
                  const result = action();
                  db.exec('RELEASE tx');
                  return result;
                } catch (error) {
                  db.exec('ROLLBACK TO tx');
                  db.exec('RELEASE tx');
                  throw error;
                }
              },
            },
            blockConcurrencyWhile: (/** @type {() => unknown} */ action) => action(),
          }),
          /** @type {any} */ (env),
        );
        stores.set(name, store);
      }
      return store;
    },
  },
};

// ---------------------------------------------------------------- the synthetic world

/** account → [family, guardian, consent reached, region]
 * @type {Record<string, [string|null, string|null, number, 'us'|'eu']>} */
const people = {
  parent_a: ['fam1', null, 1, 'us'],
  parent_b: ['fam1', null, 1, 'us'],
  teen_c: ['fam1', 'parent_a', 1, 'us'],
  child_d: ['fam1', 'parent_a', 0, 'us'],
  friend_e: ['fam2', null, 1, 'eu'],
  stranger_g: [null, null, 1, 'us'],
};
directoryDb.exec("INSERT INTO families VALUES('fam1','parent_a',0),('fam2','friend_e',0)");
for (const [account, [family, guardian, consent, region]] of Object.entries(people)) {
  directoryDb
    .prepare('INSERT INTO cloud_accounts VALUES(?,?,?,0)')
    .run(account, `subject-${account}`, region);
  if (family)
    directoryDb
      .prepare('INSERT INTO family_members VALUES(?,?,?,?,?,0)')
      .run(account, family, 'member', guardian, consent);
}
/** @param {string} account */
const regionOf = (account) => /** @type {any} */ (people)[account][3];
/** @param {string} account */
const storeOf = (account) =>
  env.CLOUD_STORES.getByName(regionOf(account) === 'eu' ? `eu/${account}` : account);

/** @param {Uint8Array} bytes */
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** Connect an app for an account and return its upload credential. @param {string} account @param {'health_md'|'whereday'|'screentime_md'} app */
async function connect(account, app) {
  const credential = `mup_${randomBytes(32).toString('base64url').slice(0, 43)}`;
  const hash = sha(new TextEncoder().encode(credential));
  const { connectionId } = await storeOf(account).connectApp({
    accountId: account,
    region: regionOf(account),
    app,
    device: { id: `${account}-device`, name: 'Synthetic device', platform: 'ios' },
    profile: { id: 'p1', name: 'Default', schedule: 'daily' },
    credentialHash: hash,
    now: Date.now(),
  });
  directoryDb
    .prepare('INSERT INTO cloud_credentials VALUES(?,?,?,?)')
    .run(hash, account, connectionId, app);
  directoryDb
    .prepare('INSERT OR IGNORE INTO cloud_purchases VALUES(?,?,?,?,NULL,?,NULL,0,0)')
    .run('test', `${account}-${app}`, account, app, 'subscription');
  return credential;
}
/** Upload through the real route. @param {string} credential @param {object} manifest @param {Uint8Array} bytes */
async function upload(credential, manifest, bytes) {
  const line = new TextEncoder().encode(`${JSON.stringify(manifest)}\n`);
  const response = await cloudAppRequest(
    new Request('http://cloud.test/v1/ingest', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credential}`,
        'Content-Type': 'application/x-healthmd-agent-data-ingest',
      },
      body: Buffer.concat([line, bytes]),
    }),
    /** @type {any} */ (env),
  );
  const value = /** @type {any} */ (await response?.json());
  assert.equal(response?.status, 200, JSON.stringify(value));
  assert.equal(value.outcome, 'accepted', JSON.stringify(value));
}
/** A fictional Health.md day: values are placeholders, not anyone's data. @param {string} date */
const healthDay = (date) =>
  new TextEncoder().encode(
    JSON.stringify({
      schema: 'healthmd.health_data',
      schema_version: 8,
      date,
      activity: { steps: 1234 },
      sleep: { total_hours: 7 },
    }),
  );
/** @param {Uint8Array} bytes @param {string} date @param {Record<string, unknown>} change */
const manifestOf = (bytes, date, change = {}) => ({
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
  ...change,
});
/** @param {string} date */
const visits = (date) =>
  new TextEncoder().encode(
    JSON.stringify({
      schema: 'whereday.visits',
      schema_version: 1,
      date,
      timezone: 'Etc/UTC',
      places: [
        {
          id: 'p1',
          name: 'Fixture Cafe',
          kind: 'cafe',
          latitude: 0,
          longitude: 0,
          radius_meters: 150,
        },
      ],
      visits: [
        {
          id: 'v1',
          place_id: 'p1',
          arrivedAt: `${date}T09:00:00Z`,
          departedAt: `${date}T10:00:00Z`,
        },
      ],
    }),
  );
/** @param {Uint8Array} bytes @param {string} date */
const visitsManifest = (bytes, date) =>
  manifestOf(bytes, date, {
    schema: 'myselfmd.app_data_ingest',
    artifact_kind: 'whereday_visits_daily',
    artifact_schema: 'whereday.visits',
    artifact_schema_version: 1,
  });

// ---------------------------------------------------------------- reading

/** @param {string} account @param {'person'|'agent'} principal @param {'web'|'mcp'} kind */
const viewer = (account, principal = 'person', kind = 'web') => ({
  account,
  principal,
  client: {
    kind,
    id: `${kind}-client`,
    name: kind === 'mcp' ? 'Synthetic assistant' : 'myself.md',
  },
});
const all = { type: 'all_available' };
/** @param {'common'|'lossless'} detail */
const records = (detail) => ({
  type: 'records',
  metrics: all,
  sources: all,
  dates: all,
  times: all,
  detail_level: detail,
});
/** Every item for one operation, following cursors. @param {string} owner @param {any} who @param {Record<string, unknown>} operation @param {number} pageSize */
async function read(owner, who, operation, pageSize = 1000) {
  /** @type {any[]} */
  const items = [];
  /** @type {string|null} */
  let cursor = null;
  for (let page = 0; page < 1000; page += 1) {
    const { response } = /** @type {any} */ (
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: one store, ordered reads
      await storeOf(owner).readAs(who, {
        owner,
        query: {
          schema: 'healthmd.agent_data_query',
          schema_version: 1,
          operation,
          page: { max_items: pageSize, max_bytes: 1_048_576, cursor },
        },
      })
    );
    items.push(...response.items);
    cursor = response.next_cursor;
    if (cursor === null) return items;
  }
  throw new Error('paging did not end');
}
/** Metric ids readable as `detail` level records. @param {string} owner @param {any} who */
async function metrics(owner, who, detail = /** @type {'common'|'lossless'} */ ('common')) {
  const items = await read(owner, who, records(detail), 2);
  return sorted([...new Set(items.flatMap((i) => i.metric_ids))]);
}
/** @param {string} owner @param {string} actor @param {Record<string, unknown>} action */
const manage = (owner, actor, action) =>
  storeOf(owner).manageShares({ account: actor, principal: 'person' }, { owner, ...action });
/** @param {Record<string, unknown>} change */
const intent = (change) => ({
  audience: { type: 'person', account: 'parent_b' },
  what: { type: 'some', categories: ['sleep'], metricIds: [] },
  sensitive: [],
  from: null,
  until: null,
  detail: 'summary',
  bulkDownload: false,
  ...change,
});

// ---------------------------------------------------------------- 1. a share made before the data

// parent_a shares sleep with parent_b before uploading anything: it shares nothing yet.
await manage('parent_a', 'parent_a', { type: 'save', intent: intent({}) });
let state = /** @type {any} */ (await manage('parent_a', 'parent_a', { type: 'list' }));
assert.equal(state.shares[0].pending, true);
assert.deepEqual(await metrics('parent_a', viewer('parent_b')), []);

const health = await connect('parent_a', 'health_md');
const day = healthDay('2026-03-15');
await upload(health, manifestOf(day, '2026-03-15'), day);
await upload(health, manifestOf(healthDay('2026-03-16'), '2026-03-16'), healthDay('2026-03-16'));
const wd = await connect('parent_a', 'whereday');
await upload(wd, visitsManifest(visits('2026-03-15'), '2026-03-15'), visits('2026-03-15'));

// Ingest told sharing the catalog changed: the share now covers the uploaded sleep records.
state = await manage('parent_a', 'parent_a', { type: 'list' });
assert.equal(state.shares[0].pending, false);
const ownerMetrics = await metrics('parent_a', viewer('parent_a'));
assert.ok(ownerMetrics.includes('healthmd.health_data#/sleep/total_hours'), ownerMetrics.join());
assert.ok(ownerMetrics.includes('healthmd.health_data#/activity/steps'));
assert.ok(ownerMetrics.includes('whereday.visits#visit'));
assert.deepEqual(await metrics('parent_a', viewer('parent_b')), [
  'healthmd.health_data#/sleep/total_hours',
]);
// Values are decrypted from R2 for an allowed record, and nothing in R2 is plaintext.
{
  const items = await read('parent_a', viewer('parent_b'), records('common'));
  assert.equal(items.length, 2);
  assert.ok(items.every((i) => i.inline === true && i.value === 7));
  for (const sealed of env.CLOUD_US.objects.values())
    assert.ok(!Buffer.from(sealed).toString('latin1').includes('total_hours'));
}

// ---------------------------------------------------------------- 2. strangers learn nothing

const empty = env.CLOUD_STORES.getByName('empty/parent_a');
for (const operation of [{ type: 'catalog' }, records('common'), { type: 'artifacts' }]) {
  for (const who of [viewer('stranger_g'), viewer('friend_e'), viewer('not_an_account')]) {
    const query = {
      schema: 'healthmd.agent_data_query',
      schema_version: 1,
      operation,
      page: { max_items: 10, max_bytes: 65_536, cursor: null },
    };
    const seen = /** @type {any} */ (
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: one store, ordered reads
      await storeOf('parent_a').readAs(who, { owner: 'parent_a', query })
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: one store, ordered reads
    const nothing = /** @type {any} */ (await empty.readAs(who, { owner: 'parent_a', query }));
    assert.deepEqual(seen.response, nothing.response, `${who.account} ${operation.type}`);
  }
}
// A record id the viewer may not read reads as absent.
{
  const steps = (await read('parent_a', viewer('parent_a'), records('common'))).find((i) =>
    i.metric_ids.includes('healthmd.health_data#/activity/steps'),
  );
  assert.deepEqual(
    await read('parent_a', viewer('parent_b'), { type: 'record_read', record_id: steps.record_id }),
    [],
  );
  assert.deepEqual(
    await read('parent_a', viewer('stranger_g'), {
      type: 'record_read',
      record_id: steps.record_id,
    }),
    [],
  );
  // The owner can read it whole, in chunks.
  const chunks = await read('parent_a', viewer('parent_a'), {
    type: 'record_read',
    record_id: steps.record_id,
  });
  assert.equal(JSON.parse(Buffer.from(chunks[0].data, 'base64url').toString()), 1234);
}

// ---------------------------------------------------------------- 3. agents, children, credentials

assert.deepEqual(await metrics('parent_a', viewer('parent_b', 'agent', 'mcp')), [
  'healthmd.health_data#/sleep/total_hours',
]);
await manage('parent_a', 'parent_a', {
  type: 'save',
  intent: intent({ audience: { type: 'family', familyId: 'fam1' }, what: { type: 'all' } }),
});
assert.ok(
  (await metrics('parent_a', viewer('child_d'))).includes('healthmd.health_data#/activity/steps'),
);
assert.deepEqual(
  await metrics('parent_a', viewer('child_d', 'agent', 'mcp')),
  [],
  'no assistants for children',
);
assert.ok((await metrics('parent_a', viewer('teen_c', 'agent', 'mcp'))).length > 0);
assert.ok(
  !(await metrics('parent_a', viewer('child_d'))).includes('whereday.visits#visit'),
  'location needs its own switch',
);
await assert.rejects(
  storeOf('parent_a').readAs(
    { ...viewer('parent_a'), principal: 'upload_token' },
    {
      owner: 'parent_a',
      query: {
        schema: 'healthmd.agent_data_query',
        schema_version: 1,
        operation: { type: 'catalog' },
        page: { max_items: 1, max_bytes: 1, cursor: null },
      },
    },
  ),
  (/** @type {any} */ error) => error.status === 403,
);

// Summary location: visits yes; Full detail is still the only way to raw points.
// Choosing None for the family removes that share; only the person share below counts.
await manage('parent_a', 'parent_a', {
  type: 'save',
  intent: intent({
    audience: { type: 'family', familyId: 'fam1' },
    what: { type: 'some', categories: [], metricIds: [] },
  }),
});
await manage('parent_a', 'parent_a', {
  type: 'save',
  intent: intent({
    what: { type: 'some', categories: [], metricIds: [] },
    sensitive: ['location'],
  }),
});
assert.deepEqual(await metrics('parent_a', viewer('parent_b')), [
  'whereday.visits#place',
  'whereday.visits#visit',
]);

// ---------------------------------------------------------------- 4. bulk artifacts

assert.deepEqual(await read('parent_a', viewer('parent_b'), { type: 'artifacts' }), []);
await manage('parent_a', 'parent_a', {
  type: 'save',
  intent: intent({
    what: { type: 'all' },
    sensitive: ['location'],
    detail: 'full',
    bulkDownload: true,
  }),
});
{
  const artifacts = await read('parent_a', viewer('parent_b'), { type: 'artifacts' }, 1);
  assert.equal(artifacts.length, 3);
  const dayArtifact = artifacts.find((a) => a.artifact_id === sha(day));
  assert.ok(dayArtifact);
  const chunks = await read(
    'parent_a',
    viewer('parent_b'),
    { type: 'artifact_read', artifact_id: sha(day) },
    1,
  );
  assert.deepEqual(
    Buffer.concat(chunks.map((c) => Buffer.from(c.data, 'base64url'))),
    Buffer.from(day),
  );
}

// ---------------------------------------------------------------- 5. stop sharing, the log, regions

await manage('parent_a', 'parent_a', { type: 'stop_all' });
for (const who of ['parent_b', 'teen_c', 'child_d'])
  // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: one store, ordered reads
  assert.deepEqual(await read('parent_a', viewer(who), { type: 'catalog' }), [], who);
{
  const log = /** @type {any} */ (await manage('parent_a', 'parent_a', { type: 'access_log' }))
    .entries;
  assert.ok(log.length > 0);
  assert.ok(
    log.every((/** @type {any} */ e) => !['parent_a', 'stranger_g', 'friend_e'].includes(e.viewer)),
  );
  assert.ok(
    log.some(
      (/** @type {any} */ e) => e.principal === 'agent' && e.clientName === 'Synthetic assistant',
    ),
  );
  const ownerStore = storeOf('parent_a');
  const raw = JSON.stringify(ownerStore.sql.exec('SELECT * FROM sharing_access_log').toArray());
  assert.ok(
    !raw.includes('1234') && !raw.includes('total_hours'),
    'no values or metric ids in the log',
  );
}
// An EU owner's store lives under the EU name and its bytes in the EU bucket only.
{
  const usBefore = env.CLOUD_US.objects.size;
  const euCredential = await connect('friend_e', 'health_md');
  await upload(
    euCredential,
    manifestOf(healthDay('2026-03-17'), '2026-03-17'),
    healthDay('2026-03-17'),
  );
  assert.equal(env.CLOUD_US.objects.size, usBefore);
  assert.equal(env.CLOUD_EU.objects.size, 1);
  assert.ok(stores.has('eu/friend_e') && !stores.has('friend_e'));
  assert.ok((await metrics('friend_e', viewer('friend_e'))).length > 0);
  assert.deepEqual(await metrics('friend_e', viewer('parent_a')), []);
  // A share across regions works; the owner's store answers from the owner's region.
  await manage('friend_e', 'friend_e', {
    type: 'save',
    intent: intent({ audience: { type: 'person', account: 'parent_a' } }),
  });
  assert.deepEqual(await metrics('friend_e', viewer('parent_a')), [
    'healthmd.health_data#/sleep/total_hours',
  ]);
  // A child in another family can't be reached by a share from it.
  await manage('friend_e', 'friend_e', {
    type: 'save',
    intent: intent({ audience: { type: 'person', account: 'child_d' } }),
  });
  assert.deepEqual(await metrics('friend_e', viewer('child_d')), []);
}

console.log(
  'read api on the real CloudStore: uploads, shares, strangers, agents, children, bulk, log and regions passed',
);
