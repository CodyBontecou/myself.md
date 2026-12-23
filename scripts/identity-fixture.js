// Sign-in test databases, whole or split by region (server/identity-split.js). Run a sign-in suite
// with IDENTITY_SPLIT=1 to keep names, emails, sign-in accounts and sessions in a second database.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { personalModels, standIn } from '../server/identity-split.js';

export const identitySplit = process.env.IDENTITY_SPLIT === '1';

/** The global sign-in database, the people database (the same one unless split), and the
 * createIdentity options that select them. */
export function identityDatabases() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('worker/identity.sql', 'utf8'));
  if (!identitySplit) return { db, people: db, split: {} };
  const people = new DatabaseSync(':memory:');
  people.exec(readFileSync('worker/identity-people.sql', 'utf8'));
  return { db, people, split: { people } };
}

/** Insert a row as the Worker would: a person's row in the people database, with its id-only
 * stand-in in the global one when split.
 * @param {DatabaseSync} db @param {DatabaseSync} people @param {string} table
 * @param {Record<string, string|number|null>} row */
export function insertRow(db, people, table, row) {
  /** @param {DatabaseSync} target @param {Record<string, any>} values */
  const insert = (target, values) =>
    target
      .prepare(
        `INSERT INTO "${table}" (${Object.keys(values)
          .map((key) => `"${key}"`)
          .join(',')}) VALUES (${Object.keys(values)
          .map(() => '?')
          .join(',')})`,
      )
      .run(...Object.values(values));
  const personal = /** @type {readonly string[]} */ (personalModels).includes(table);
  insert(personal ? people : db, row);
  if (personal && people !== db && (table === 'user' || table === 'session'))
    insert(db, standIn(table, row));
}

/** The stored rate-limit key for a client and path (server/identity.js hashes them).
 * @param {string} secret @param {string} key */
export function rateLimitKey(secret, key) {
  return createHmac('sha256', secret).update(`rate-limit:${key}`).digest('base64url');
}

/** SQL inserting every row of `tables` from `source`, for seeding a local D1.
 * @param {DatabaseSync} source @param {string[]} tables */
export function seedSql(source, tables) {
  return tables.flatMap((table) =>
    source
      .prepare(`SELECT * FROM "${table}"`)
      .all()
      .map(
        (row) =>
          `INSERT INTO "${table}" (${Object.keys(row)
            .map((key) => `"${key}"`)
            .join(',')}) VALUES (${Object.values(row)
            .map((value) =>
              value === null
                ? 'NULL'
                : typeof value === 'number'
                  ? value
                  : `'${String(value).replaceAll("'", "''")}'`,
            )
            .join(',')});`,
      ),
  );
}
