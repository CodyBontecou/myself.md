// Moving existing sign-in data into the people (EU) database (docs/cloud/identity-eu-plan.md):
// copy every name, email, sign-in account, session and sign-in state there, then scrub the global
// rows down to the id-only stand-ins server/identity-split.js keeps. Order, around the deploy that
// binds IDENTITY_EU: copy, deploy, copy again (rows the old version wrote meanwhile), scrub.
// Copies never overwrite (INSERT OR IGNORE): a row the new version already wrote wins.
//
// Owner use (production, scoped, after the EU database exists and is bound):
//   node scripts/identity-split-data.js copy  --config wrangler.jsonc --from <global db> --to <eu db>
//   node scripts/identity-split-data.js scrub --config wrangler.jsonc --from <global db> --to <eu db>
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** Tables copied, parents first (account and session refer to user). */
const copied = /** @type {const} */ ([
  // Rows the new version wrote are already stand-ins; copying them would invent EU people.
  ['user', `SELECT * FROM "user" WHERE NOT (name='' AND email=id AND image IS NULL)`],
  ['account', 'SELECT * FROM account'],
  ['session', 'SELECT * FROM session WHERE ipAddress IS NOT NULL OR userAgent IS NOT NULL'],
  ['verification', 'SELECT * FROM verification'],
]);
const page = 500;

/** @param {unknown} value */
function literal(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return String(value);
  return `'${String(value).replaceAll("'", "''")}'`;
}

/**
 * @typedef {(sql: string) => Promise<Record<string, unknown>[]>} Query
 * @typedef {(sql: string) => Promise<void>} Execute
 */

/** Copy every person's row from the global database into the people database.
 * @param {Query} fromGlobal @param {Execute} intoPeople @returns {Promise<Record<string, number>>} */
export async function copyPeople(fromGlobal, intoPeople) {
  /** Pages in order, each written before the next is read. Returns the rows copied.
   * @param {string} table @param {string} select @param {number} offset @returns {Promise<number>} */
  const copyFrom = async (table, select, offset) => {
    const rows = await fromGlobal(`${select} ORDER BY id LIMIT ${page} OFFSET ${offset}`);
    if (rows.length === 0) return 0;
    await intoPeople(
      rows
        .map(
          (row) =>
            `INSERT OR IGNORE INTO "${table}" (${Object.keys(row)
              .map((key) => `"${key}"`)
              .join(',')}) VALUES (${Object.values(row).map(literal).join(',')});`,
        )
        .join('\n'),
    );
    return rows.length + (await copyFrom(table, select, offset + page));
  };
  /** @type {Record<string, number>} */
  const counts = {};
  // Parents first: account and session refer to user.
  await copied.reduce(async (previous, [table, select]) => {
    await previous;
    counts[table] = await copyFrom(table, select, 0);
  }, Promise.resolve());
  return counts;
}

/** Scrub the global rows down to stand-ins, only once every user and session is in the people
 * database: refuses (throws) otherwise, so nothing is lost.
 * @param {Query} fromGlobal @param {Query} fromPeople @param {Execute} intoGlobal */
export async function scrubGlobal(fromGlobal, fromPeople, intoGlobal) {
  const missing = await Promise.all(
    ['user', 'session'].map(async (table) => {
      const kept = new Set((await fromPeople(`SELECT id FROM "${table}"`)).map((row) => row.id));
      const rows = await fromGlobal(`SELECT id FROM "${table}"`);
      return { table, count: rows.filter((row) => !kept.has(row.id)).length };
    }),
  );
  for (const { table, count } of missing)
    if (count)
      throw new Error(`${count} ${table} rows are not in the people database yet; copy first`);
  await intoGlobal(
    [
      `UPDATE "user" SET name='', email=id, image=NULL WHERE name<>'' OR email<>id OR image IS NOT NULL;`,
      'UPDATE session SET ipAddress=NULL, userAgent=NULL WHERE ipAddress IS NOT NULL OR userAgent IS NOT NULL;',
      'DELETE FROM account;',
      'DELETE FROM verification;',
      // Rate limits from before keys were hashed name the IP; hashed keys never contain '|'.
      "DELETE FROM rateLimit WHERE key LIKE '%|%';",
    ].join('\n'),
  );
}

/** Query and execute through wrangler against remote D1 databases.
 * @param {string} config @returns {{query: (database: string) => Query, execute: (database: string) => Execute}} */
export function wranglerD1(config) {
  /** @param {string[]} args */
  const run = (args) =>
    execFileSync(resolve('node_modules/.bin/wrangler'), [...args, '--config', config], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: 256 * 1024 * 1024,
    });
  return {
    query: (database) => async (sql) =>
      JSON.parse(run(['d1', 'execute', database, '--remote', '--json', '--command', sql]))[0]
        .results,
    execute: (database) => async (sql) => {
      // Rows hold personal details: a private temporary file, removed straight after.
      const directory = mkdtempSync(join(tmpdir(), 'identity-split-'));
      try {
        const file = join(directory, 'rows.sql');
        writeFileSync(file, sql, { mode: 0o600 });
        run(['d1', 'execute', database, '--remote', '--yes', '--file', file]);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  };
}

/** @param {string} name */
function flag(name) {
  const value = process.argv[process.argv.indexOf(`--${name}`) + 1];
  if (!process.argv.includes(`--${name}`) || !value) throw new Error(`--${name} is required`);
  return value;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const command = process.argv[2];
  const { query, execute } = wranglerD1(flag('config'));
  const from = flag('from');
  const to = flag('to');
  if (command === 'copy') console.log(await copyPeople(query(from), execute(to)));
  else if (command === 'scrub') {
    await scrubGlobal(query(from), query(to), execute(from));
    console.log('scrubbed');
  } else throw new Error('usage: identity-split-data.js copy|scrub --config … --from … --to …');
}
