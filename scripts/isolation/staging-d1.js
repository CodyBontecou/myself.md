// Read-only looks into staging's D1 databases, for what no answer of the Worker can show: where a
// row sits. Callers report tables and counts, never what a row holds.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const config = 'wrangler.staging.jsonc';

/** @param {string[]} args @returns {Promise<any>} */
async function wrangler(args) {
  const { stdout } = await run(
    resolve('node_modules/.bin/wrangler'),
    [...args, '--config', config, '--json'],
    { maxBuffer: 16 * 1024 * 1024 },
  ).catch((error) => {
    // Its message repeats the whole command, which can hold what is searched for.
    throw new Error(`wrangler ${args.slice(0, 2).join(' ')} failed with ${error.code}`);
  });
  return JSON.parse(stdout.slice(stdout.search(/[[{]/)));
}
/** @param {string} database @param {string} sql @returns {Promise<any[]>} */
export const select = async (database, sql) =>
  (await wrangler(['d1', 'execute', database, '--remote', '--command', sql]))[0].results;

/** Staging's databases, and whether each is kept in the EU. */
export async function databases() {
  const text = readFileSync(config, 'utf8');
  const names = [...text.matchAll(/"database_name":\s*"([\w-]+)"/g)].map((match) => `${match[1]}`);
  return Promise.all(
    names.map(async (name) => ({
      name,
      eu: (await wrangler(['d1', 'info', name])).jurisdiction === 'eu',
    })),
  );
}

/** The tables of a database, with their columns. @param {string} database @returns {Promise<Map<string, string[]>>} */
export async function tablesOf(database) {
  const columns = await select(
    database,
    `SELECT m.name AS t, p.name AS c FROM sqlite_master m JOIN pragma_table_info(m.name) p
     WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '_cf_%'`,
  );
  /** @type {Map<string, string[]>} */
  const tables = new Map();
  for (const { t, c } of columns) tables.set(t, [...(tables.get(t) ?? []), c]);
  return tables;
}

/** Rows as texts to search, sixteen columns each: D1 limits how deep an expression and how long a
 * call may be. @param {readonly string[]} columns */
export const rowTexts = (columns) =>
  Array.from(
    { length: Math.ceil(columns.length / 16) },
    (_, index) =>
      `json_array(${columns
        .slice(index * 16, index * 16 + 16)
        .map((column) => `CAST("${column}" AS TEXT)`)
        .join(', ')})`,
  );
