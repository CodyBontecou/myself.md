// A running export keeps the person's account files in chunks under the Durable Object row limit
// (worker/cloud/export.js startExport, storedAccount). They come back byte for byte, an emoji cut
// at a chunk boundary included. Fictional values; in-memory SQLite.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

/** @param {string} path @returns {Promise<any>} */
const workerModule = (path) => import(new URL(path, import.meta.url).href);
const { startExport, storedAccount } = await workerModule('../worker/cloud/export.js');

const db = new DatabaseSync(':memory:');
const sql = {
  /** @param {string} query @param {Array<string|number|null>} bindings */
  exec(query, ...bindings) {
    const rows = /** @type {any[]} */ (db.prepare(query).all(...bindings));
    return { toArray: () => rows, one: () => rows[0] };
  },
};
db.exec(`CREATE TABLE jobs(id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL,
  created INTEGER NOT NULL, updated INTEGER NOT NULL, detail TEXT)`);
db.exec(`CREATE TABLE export_state(job_id TEXT PRIMARY KEY, account_id TEXT NOT NULL,
  account_files TEXT)`);
db.exec(`CREATE TABLE export_account(job_id TEXT NOT NULL, seq INTEGER NOT NULL,
  chunk TEXT NOT NULL, PRIMARY KEY(job_id, seq))`);

const chunk = 512 * 1024;
const prefix = '{"devices.json":{"name":"';
// Put an emoji's first half on the last character of the first chunk, and more emoji across
// later boundaries.
const name = `${'a'.repeat(chunk - prefix.length - 1)}🙂${'b'.repeat(chunk - 3)}🧪 ${'c'.repeat(chunk)}🌙`;
const account = { 'devices.json': { name } };
assert.equal(JSON.stringify(account).charCodeAt(chunk - 1), '🙂'.charCodeAt(0));
const jobId = startExport(sql, 'job_chunks', 'acct_fixture', 0, account, true);
assert.ok(
  Number(db.prepare('SELECT COUNT(*) n FROM export_account').get()?.n) >= 3,
  'more than one chunk',
);
assert.deepEqual(storedAccount(sql, jobId), account, 'emoji survive the chunk boundaries');
for (const row of /** @type {any[]} */ (db.prepare('SELECT chunk FROM export_account').all()))
  assert.ok(!String(row.chunk).includes('\uFFFD'), 'no replacement characters');

// An export started before the chunked table reads its files from export_state.
db.exec(
  "INSERT INTO export_state(job_id, account_id, account_files) VALUES('job_old', 'a', '{\"x\":1}')",
);
assert.deepEqual(storedAccount(sql, 'job_old'), { x: 1 });
console.log('export account chunks passed');
