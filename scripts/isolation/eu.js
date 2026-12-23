// The EU promise covers account and family details as well as health data (owner decision,
// 2026-12-23): an EU account's sharing name, family membership, birth month, country and guardian
// consents must be in no database outside the EU jurisdiction. Nothing the Worker answers shows
// where a row sits, so this reads the staging databases themselves, looking only for this run's
// synthetic accounts. A row that only routes an account to its region is allowed.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const config = 'wrangler.staging.jsonc';
/** Columns that make a row a family or age detail, whatever its table is called. */
const detailColumns = new Set(['family_id', 'birth_month', 'country', 'guardian', 'purpose']);

/** @param {string[]} args @returns {Promise<any>} */
async function wrangler(args) {
  const { stdout } = await run(
    resolve('node_modules/.bin/wrangler'),
    [...args, '--config', config, '--json'],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  return JSON.parse(stdout.slice(stdout.search(/[[{]/)));
}
/** @param {string} database @param {string} sql @returns {Promise<any[]>} */
const select = async (database, sql) =>
  (await wrangler(['d1', 'execute', database, '--remote', '--command', sql]))[0].results;

/** Tables of `database` holding a sharing name, or an account in a row of family or age details.
 * @param {string} database @param {string[]} names @param {string[]} accounts */
async function holding(database, names, accounts) {
  const columns = await select(
    database,
    `SELECT m.name AS t, p.name AS c FROM sqlite_master m JOIN pragma_table_info(m.name) p
     WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '_cf_%'`,
  );
  /** @type {Map<string, string[]>} */
  const tables = new Map();
  for (const { t, c } of columns) tables.set(t, [...(tables.get(t) ?? []), c]);
  const checks = [...tables].map(([table, all]) => {
    const needles = all.some((column) => detailColumns.has(column))
      ? [...names, ...accounts]
      : names;
    // Sixteen columns at a time: D1 limits how deep an expression and how long a call may be.
    const texts = Array.from(
      { length: Math.ceil(all.length / 16) },
      (_, index) =>
        `json_array(${all
          .slice(index * 16, index * 16 + 16)
          .map((column) => `CAST("${column}" AS TEXT)`)
          .join(', ')})`,
    );
    const found = texts.flatMap((row) => needles.map((needle) => `instr(${row}, '${needle}')`));
    return `EXISTS(SELECT 1 FROM "${table}" WHERE ${found.join(' OR ')}) AS "${table}"`;
  });
  if (!checks.length) return [];
  const [row] = await select(database, `SELECT ${checks.join(', ')}`);
  return Object.keys(row).filter((table) => row[table]);
}

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function euCases({ test, people }, { tot }) {
  const { dan } = people;
  test('EU: account and family details are only in EU databases', async () => {
    // Both are EU accounts on staging: a member of a US organizer's family, and a child.
    const accounts = await Promise.all(
      [dan, tot].map(async (person) => {
        assert.equal((await person.ok('/api/cloud/apps')).account.region, 'eu', person.name);
        // The person's own export link is the one place that shows an account id.
        const id = /\/exports\/eu\/([\w-]+)\//.exec((await person.export()).parts[0].url)?.[1];
        assert.ok(id, `${person.name}'s account id`);
        return id;
      }),
    );
    const names = [dan.subject, tot.subject];
    const text = readFileSync(config, 'utf8');
    const databases = [...text.matchAll(/"database_name":\s*"([\w-]+)"/g)].map((m) => String(m[1]));
    assert.ok(databases.length, 'staging has databases');
    const places = await Promise.all(
      databases.map(async (database) => {
        const { jurisdiction } = await wrangler(['d1', 'info', database]);
        const tables = await holding(database, names, accounts);
        return { eu: jurisdiction === 'eu', tables: tables.map((table) => `${database}.${table}`) };
      }),
    );
    // If nothing is found anywhere, the search is broken, not the promise kept.
    assert.ok(
      places.some((place) => place.tables.length),
      'the search finds these accounts',
    );
    assert.deepEqual(
      places.filter((place) => !place.eu).flatMap((place) => place.tables),
      [],
      'EU details in databases outside the EU',
    );
  });
}
