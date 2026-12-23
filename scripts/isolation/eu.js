// The EU promise covers family and sharing details as well as health data (owner decisions,
// 2026-12-23; docs/cloud/eu-directory-plan.md, option A): everyone's, US accounts included, are in
// one database under the EU jurisdiction and in no other. Nothing the Worker answers shows where a
// row sits, so this reads the staging databases themselves. A row that only routes an account to
// its region is allowed.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const config = 'wrangler.staging.jsonc';
/** The tables that move to the EU database, whoever their rows are about. */
const moved = [
  'cloud_profiles',
  'families',
  'family_names',
  'family_members',
  'family_invites',
  'minor_ages',
  'guardian_consents',
  'share_edges',
  'shared_hidden',
];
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

/** Tables of `database` holding a sharing name, or an account in a row of family or age details,
 * and those of the moved tables that have any row at all.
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
  if (!checks.length) return { found: [], filled: [] };
  const present = moved.filter((table) => tables.has(table));
  const filled = present.map((table) => `EXISTS(SELECT 1 FROM "${table}") AS "any ${table}"`);
  const [row] = await select(database, `SELECT ${[...checks, ...filled].join(', ')}`);
  return {
    found: [...tables.keys()].filter((table) => row[table]),
    filled: present.filter((table) => row[`any ${table}`]),
  };
}

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function euCases({ test, people }, { tot }) {
  const { ana, dan } = people;
  test('EU: family and sharing details are only in EU databases, for everyone', async () => {
    const ward = await ana.handleOf(tot);
    // One of each kind of row: a share, and a hidden view of it.
    await ana.share({ audience: { type: 'family' }, what: { type: 'all' } });
    const hidden = await tot.call(`/api/cloud/shared-with-me/${await tot.handleOf(ana)}/hidden`, {
      method: 'PUT',
      body: { hidden: true },
    });
    assert.ok(ward && hidden.status < 300, `hiding: ${hidden.status}`);
    // Dan and tot are EU accounts on staging, tot in a US organizer's family; ana is a US one.
    const accounts = await Promise.all(
      [ana, dan, tot].map(async (person) => {
        const region = person === ana ? 'us' : 'eu';
        assert.equal((await person.ok('/api/cloud/apps')).account.region, region, person.name);
        // The person's own export link is the one place that shows an account id.
        const url = (await person.export()).parts[0].url;
        const id = /\/exports\/(?:eu|us)\/([\w-]+)\//.exec(url)?.[1];
        assert.ok(id, `${person.name}'s account id`);
        return id;
      }),
    );
    const names = [ana.subject, dan.subject, tot.subject];
    const text = readFileSync(config, 'utf8');
    const databases = [...text.matchAll(/"database_name":\s*"([\w-]+)"/g)].map((m) => String(m[1]));
    assert.ok(databases.length, 'staging has databases');
    const places = await Promise.all(
      databases.map(async (database) => {
        const { jurisdiction } = await wrangler(['d1', 'info', database]);
        const { found, filled } = await holding(database, names, accounts);
        const tables = [...new Set([...found, ...filled])];
        return {
          eu: jurisdiction === 'eu',
          filled,
          tables: tables.map((table) => `${database}.${table}`),
        };
      }),
    );
    // If these rows are found nowhere, the search is broken, not the promise kept.
    const anywhere = new Set(places.flatMap((place) => place.filled));
    for (const table of [
      'cloud_profiles',
      'family_members',
      'minor_ages',
      'share_edges',
      'shared_hidden',
    ])
      assert.ok(anywhere.has(table), `the search finds ${table}`);
    assert.deepEqual(
      places.filter((place) => !place.eu).flatMap((place) => place.tables),
      [],
      'family and sharing details in databases outside the EU',
    );
    await ana.stopAll();
  });
}
