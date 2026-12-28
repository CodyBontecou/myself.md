// worker/identity-config-cache.js against a fake D1 binding (no network, no real data): the two
// configuration lookups are served from the cache, every other statement reaches the database,
// writes to a cached table clear it, empty answers aren't kept, and entries expire.
/* oxlint-disable no-await-in-loop -- each step runs after the last on purpose */
import assert from 'node:assert/strict';
import {
  CACHE_MS,
  clearIdentityConfigCache,
  withIdentityConfigCache,
} from '../worker/identity-config-cache.js';

const resourceSql =
  'select "primary".* from (select * from "oauthResource" where "oauthResource"."identifier" = ?) as "primary"';
const jwksSql = 'select "primary".* from (select * from "jwks" limit ?) as "primary"';
const sessionSql =
  'select "primary".* from (select * from "session" where "session"."token" = ? limit ?) as "primary"';

/** @type {string[]} */
let calls = [];
/** @type {Record<string, unknown[]>} */
let rows = {};
/** A fake D1 binding: answers from `rows` by SQL, records each statement that runs. */
const fake = /** @type {any} */ ({
  prepare(/** @type {string} */ sql) {
    /** @param {unknown[]} values */
    const statement = (values) => ({
      bind: (/** @type {unknown[]} */ ...next) => statement(next),
      all: async () => {
        calls.push(sql);
        return { results: structuredClone(rows[`${sql}|${values[0]}`] ?? rows[sql] ?? []) };
      },
      first: async () => {
        calls.push(sql);
        return structuredClone((rows[`${sql}|${values[0]}`] ?? rows[sql] ?? [])[0] ?? null);
      },
      run: async () => {
        calls.push(sql);
        return { success: true };
      },
      raw: async () => [],
    });
    return statement([]);
  },
  batch: async (/** @type {unknown[]} */ list) => {
    calls.push(`batch ${list.length}`);
    return [];
  },
  exec: async (/** @type {string} */ sql) => {
    calls.push(sql);
    return { count: 1 };
  },
  dump: async () => new ArrayBuffer(0),
});
const reset = () => {
  calls = [];
  rows = {};
  clearIdentityConfigCache();
};
const db = withIdentityConfigCache(fake);
const read = (/** @type {string} */ sql, /** @type {unknown[]} */ ...values) =>
  db
    .prepare(sql)
    .bind(...values)
    .all();

// The resource lookup: one database call for the same identifier, a second for another one.
reset();
rows[`${resourceSql}|https://a.test/mcp`] = [{ identifier: 'https://a.test/mcp', disabled: 0 }];
rows[`${resourceSql}|https://a.test/v1`] = [{ identifier: 'https://a.test/v1', disabled: 0 }];
for (let i = 0; i < 4; i += 1) await read(resourceSql, 'https://a.test/mcp', 1);
await read(resourceSql, 'https://a.test/v1', 1);
assert.equal(calls.length, 2, 'one call per identifier');
// A caller changing what it got doesn't change the cache.
const first = await read(resourceSql, 'https://a.test/mcp', 1);
/** @type {any} */ (first).results[0].disabled = 1;
assert.equal(
  /** @type {any} */ (await read(resourceSql, 'https://a.test/mcp', 1)).results[0].disabled,
  0,
);

// Signing keys likewise.
reset();
rows[jwksSql] = [{ id: 'k1', alg: 'EdDSA' }];
await read(jwksSql, 1);
await read(jwksSql, 1);
assert.equal(calls.length, 1, 'keys read once');

// An empty answer isn't kept (the provider inserts a missing resource, then reads it).
reset();
await read(resourceSql, 'https://a.test/new', 1);
rows[`${resourceSql}|https://a.test/new`] = [{ identifier: 'https://a.test/new' }];
assert.equal(
  /** @type {any} */ (await read(resourceSql, 'https://a.test/new', 1)).results.length,
  1,
);
assert.equal(calls.length, 2);

// Every other statement goes to the database every time: sessions, codes, clients.
reset();
rows[sessionSql] = [{ id: 's1' }];
for (let i = 0; i < 3; i += 1) await read(sessionSql, 'token', 1);
for (const sql of [
  'select "primary".* from (select * from "oauthClient" where "oauthClient"."clientId" = ? limit ?) as "primary"',
  'select "primary".* from (select * from "oauthClientResource" where "oauthClientResource"."clientId" = ?) as "primary"',
])
  for (let i = 0; i < 2; i += 1) await read(sql, 'x', 1);
assert.equal(calls.length, 7, 'nothing else cached');

// A write to a cached table clears the cache: a statement, a batch or exec.
for (const write of [
  () => db.prepare('insert into "jwks" ("id") values (?)').bind('k2').run(),
  () => db.batch([db.prepare('delete from "verification" where id = ?').bind('v')]),
  () => db.exec('UPDATE "oauthResource" SET "disabled"=1'),
]) {
  reset();
  rows[jwksSql] = [{ id: 'k1' }];
  await read(jwksSql, 1);
  await write();
  await read(jwksSql, 1);
  assert.equal(calls.filter((sql) => sql === jwksSql).length, 2, 'read again after a write');
}
// A write to another table leaves it.
reset();
rows[jwksSql] = [{ id: 'k1' }];
await read(jwksSql, 1);
await db.prepare('insert into "verification" ("id") values (?)').bind('v').run();
await read(jwksSql, 1);
assert.equal(calls.filter((sql) => sql === jwksSql).length, 1);

// Entries expire after CACHE_MS.
reset();
rows[jwksSql] = [{ id: 'k1' }];
const now = Date.now;
try {
  await read(jwksSql, 1);
  Date.now = () => now() + CACHE_MS + 1;
  await read(jwksSql, 1);
} finally {
  Date.now = now;
}
assert.equal(calls.length, 2, 'expired entry read again');

// Other properties pass through.
assert.equal(typeof db.dump, 'function');
console.log('identity config cache: resources and keys cached, everything else fresh');
