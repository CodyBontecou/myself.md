// A synthetic myself.md Cloud for checks: ingest's real CloudStore and upload route under Node.
// SQLite backs the Durable Object storage and D1, a Map backs R2, and `cloudflare:workers` is a
// minimal stub. Synthetic accounts and fictional values only.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { DatabaseSync } from 'node:sqlite';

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
export const workerModule = (path) => import(new URL(path, import.meta.url).href);
const { CloudStore } = await workerModule('../worker/cloud/store.js');
const { cloudAppRequest } = await workerModule('../worker/cloud/routes.js');
const { refusalThrown } = await workerModule('../worker/cloud/sharing-store.js');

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
      return {
        toArray: () => rows,
        one: () => rows[0],
        [Symbol.iterator]: () => rows[Symbol.iterator](),
      };
    },
  };
}
/** @param {DatabaseSync} db */
export function d1Of(db) {
  const d1 = {
    /** @param {string} query */
    prepare(query) {
      const statement = db.prepare(query);
      return {
        /** @param {any[]} values */
        bind: (...values) => ({
          first: async () => /** @type {any} */ (statement.get(...values)) ?? null,
          all: async () => ({ results: /** @type {any[]} */ (statement.all(...values)) }),
          // Shaped like D1's result: { meta: { changes } }.
          run: async () => {
            const result = statement.run(...values);
            return { success: true, meta: { changes: Number(result.changes) } };
          },
          // In a batch, like D1: a query answers its rows, a write its changes.
          batched: async () =>
            statement.columns().length > 0
              ? { success: true, results: statement.all(...values), meta: { changes: 0 } }
              : {
                  success: true,
                  results: [],
                  meta: { changes: Number(statement.run(...values).changes) },
                },
        }),
      };
    },
    withSession: () => d1,
    /** @param {any[]} statements */
    batch: async (statements) => Promise.all(statements.map((s) => s.batched())),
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

export const directoryDb = new DatabaseSync(':memory:');
directoryDb.exec(readFileSync(new URL('../worker/directory.sql', import.meta.url), 'utf8'));
/** @type {Map<string, any>} */
export const stores = new Map();
/** @type {Record<string, any>} */
export const env = {
  DIRECTORY: d1Of(directoryDb),
  CLOUD_US: bucket(),
  CLOUD_EU: bucket(),
  CLOUD_MASTER_KEY: randomBytes(32).toString('hex'),
  CLOUD_READ_SECRET: 'synthetic-read-secret',
  IDENTITY_SECRET: 'synthetic-identity-secret',
  ALLOW_HTTP_DEV: '1',
  PUBLIC_URL: 'https://cloud.test',
  CLOUD_STORES: {
    /** @param {string} name */
    getByName(name) {
      let store = stores.get(name);
      if (!store) {
        const db = new DatabaseSync(':memory:');
        /** @type {number|null} */
        let alarm = null;
        /** @type {Map<string, unknown>} */
        const kvValues = new Map();
        const kv = {
          get: (/** @type {string} */ key) => kvValues.get(key),
          put: (/** @type {string} */ key, /** @type {unknown} */ value) => {
            kvValues.set(key, value);
          },
          delete: (/** @type {string} */ key) => kvValues.delete(key),
        };
        store = new CloudStore(
          /** @type {any} */ ({
            storage: {
              sql: sqlOf(db),
              // Alarms are recorded, not run: R2 cleanup after a delete is ingest's suite.
              getAlarm: () => alarm,
              setAlarm: (/** @type {number} */ at) => {
                alarm = at;
              },
              deleteAlarm: () => {
                alarm = null;
              },
              // Account deletion (ingest): a key-value side and dropping everything.
              kv,
              // Like Durable Object storage: deleteAll drops the SQLite tables and the kv side.
              deleteAll: async () => {
                for (const { name: table } of /** @type {Array<{name:string}>} */ (
                  db
                    .prepare(
                      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
                    )
                    .all()
                ))
                  db.exec(`DROP TABLE IF EXISTS "${table}"`);
                kvValues.clear();
              },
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
export const people = {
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
export const regionOf = (account) => /** @type {any} */ (people)[account][3];
/** @param {string} account */
export const storeOf = (account) =>
  callerSide(env.CLOUD_STORES.getByName(regionOf(account) === 'eu' ? `eu/${account}` : account));

/**
 * A store as a Worker caller uses it: the sharing RPC methods answer a refusal as data, which the
 * caller throws again (sharing-store.js refusalAsData / refusalThrown).
 * @param {any} store
 */
export function callerSide(store) {
  return new Proxy(store, {
    get(target, key) {
      if (key === 'readAs' || key === 'manageShares')
        return async (/** @type {unknown[]} */ ...args) =>
          refusalThrown(await target[key](...args));
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** @param {Uint8Array} bytes */
export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** Connect an app for an account and return its upload credential. @param {string} account @param {'health_md'|'whereday'|'screentime_md'} app */
export async function connect(account, app) {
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
export async function upload(credential, manifest, bytes) {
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
export const healthDay = (date) =>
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
export const manifestOf = (bytes, date, change = {}) => ({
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
export const visits = (date) =>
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
export const visitsManifest = (bytes, date) =>
  manifestOf(bytes, date, {
    schema: 'myselfmd.app_data_ingest',
    artifact_kind: 'whereday_visits_daily',
    artifact_schema: 'whereday.visits',
    artifact_schema_version: 1,
  });
