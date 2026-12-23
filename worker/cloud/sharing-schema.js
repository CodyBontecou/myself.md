// Sharing tables inside CloudStore, owned by the sharing workstream. CloudStore calls
// sharingSchema on start and uses the two lists for owner export and account deletion.
// Health values never go in these tables: shares hold the owner's choices, the access log holds
// who read which categories and how many records.

/** Minimal SqlStorage surface, so the same code runs on node:sqlite in checks.
 * @typedef {{exec(query:string, ...bindings:Array<string|number|null>):{toArray():Array<Record<string, unknown>>}}} SqlLike */

/** Sharing migrations, applied in order. Append only: never edit a shipped step.
 * @type {readonly string[]} */
const migrations = [
  `CREATE TABLE sharing_owner(account_id TEXT NOT NULL);
   CREATE TABLE sharing_shares(
     share_id TEXT PRIMARY KEY, audience_key TEXT NOT NULL UNIQUE, intent TEXT NOT NULL,
     document TEXT, revision INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
   CREATE TABLE sharing_access_log(
     id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, viewer TEXT NOT NULL,
     principal TEXT NOT NULL, client_kind TEXT NOT NULL, client_name TEXT NOT NULL,
     operation TEXT NOT NULL, categories TEXT NOT NULL, first_date TEXT, last_date TEXT,
     records INTEGER NOT NULL, artifacts INTEGER NOT NULL, share_ids TEXT NOT NULL);
   CREATE INDEX sharing_access_log_at ON sharing_access_log(at);`,
  // Share invites: a share saved for someone who accepts a one-time link. The token is kept
  // only as its SHA-256; the intent has no audience until accepted.
  `CREATE TABLE sharing_invites(
     invite_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, intent TEXT NOT NULL,
     created INTEGER NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL);`,
  // The store-held consent gate (consent-gate.js): one row, no birth month or country. Not
  // exported, and kept when the owner deletes their data.
  `CREATE TABLE sharing_consent_gate(
     id INTEGER PRIMARY KEY CHECK (id = 1), required_until INTEGER,
     collection INTEGER NOT NULL CHECK (collection IN (0, 1)), updated INTEGER NOT NULL);`,
];

/** @param {SqlLike} sql */
export function sharingSchema(sql) {
  sql.exec('CREATE TABLE IF NOT EXISTS sharing_schema_version(version INTEGER NOT NULL)');
  const row = sql.exec('SELECT version FROM sharing_schema_version').toArray()[0];
  if (!row) sql.exec('INSERT INTO sharing_schema_version VALUES(0)');
  for (let version = row ? Number(row.version) : 0; version < migrations.length; version++) {
    sql.exec(/** @type {string} */ (migrations[version]));
    sql.exec('UPDATE sharing_schema_version SET version=?', version + 1);
  }
}

/** Tables included in the owner's "export everything" (their shares and access log).
 * @type {readonly string[]} */
export const sharingTablesForExport = ['sharing_shares', 'sharing_invites', 'sharing_access_log'];

/** Tables emptied when the owner's data is deleted. @type {readonly string[]} */
export const sharingTablesForDelete = [
  'sharing_shares',
  'sharing_invites',
  'sharing_access_log',
  'sharing_owner',
];
