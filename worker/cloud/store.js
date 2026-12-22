// CloudStore: one Durable Object per myself.md Cloud account (keyed by the opaque account id,
// created in the EU jurisdiction for EU accounts). It is the only place that holds an
// account's index and decides access. Artifact bytes live encrypted in the region's R2 bucket.
import { DurableObject } from 'cloudflare:workers';
import { manageShares, readAs } from './sharing.js';
import { sharingSchema } from './sharing-schema.js';

/** Ingest tables, applied in order. Append only: never edit a shipped step.
 * @type {readonly string[]} */
const migrations = [
  `CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE connections(
     id TEXT PRIMARY KEY, app TEXT NOT NULL, device_id TEXT NOT NULL, device_name TEXT NOT NULL,
     platform TEXT NOT NULL, profile_id TEXT NOT NULL, profile_name TEXT NOT NULL,
     schedule TEXT NOT NULL, created INTEGER NOT NULL, last_upload_at INTEGER,
     last_failure_reason TEXT, last_failure_at INTEGER, disconnected_at INTEGER,
     UNIQUE(app, device_id, profile_id));
   CREATE TABLE credentials(
     hash TEXT PRIMARY KEY, connection_id TEXT NOT NULL, created INTEGER NOT NULL,
     last_used_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX credentials_connection ON credentials(connection_id);
   CREATE TABLE blobs(
     sha256 TEXT PRIMARY KEY, byte_count INTEGER NOT NULL, r2_key TEXT NOT NULL,
     created INTEGER NOT NULL);
   CREATE TABLE revisions(
     seq INTEGER PRIMARY KEY AUTOINCREMENT, connection_id TEXT NOT NULL,
     artifact_kind TEXT NOT NULL, owner_date TEXT NOT NULL, sha256 TEXT NOT NULL,
     completeness TEXT NOT NULL, covered_owner_dates TEXT, artifact_schema TEXT NOT NULL,
     artifact_schema_version INTEGER NOT NULL, platform TEXT NOT NULL,
     physical_format TEXT NOT NULL, media_type TEXT NOT NULL, accepted_at INTEGER NOT NULL,
     UNIQUE(connection_id, artifact_kind, owner_date, sha256));
   CREATE INDEX revisions_partition ON revisions(connection_id, artifact_kind, owner_date);
   CREATE INDEX revisions_sha ON revisions(sha256);
   CREATE TABLE object_garbage(r2_key TEXT PRIMARY KEY, queued INTEGER NOT NULL);
   CREATE TABLE jobs(
     id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL,
     updated INTEGER NOT NULL, detail TEXT);`,
];

export class CloudStore extends DurableObject {
  /** @param {DurableObjectState} ctx @param {Env} env */
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => this.migrate());
  }

  migrate() {
    this.sql.exec('CREATE TABLE IF NOT EXISTS schema_version(version INTEGER NOT NULL)');
    const row = this.sql.exec('SELECT version FROM schema_version').toArray()[0];
    let version = row ? Number(row.version) : 0;
    if (!row) this.sql.exec('INSERT INTO schema_version VALUES(0)');
    for (; version < migrations.length; version++) {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec(/** @type {string} */ (migrations[version]));
        this.sql.exec('UPDATE schema_version SET version=?', version + 1);
      });
    }
    sharingSchema(this.sql);
  }

  /** Changes whenever promotion or deletion changes what the index returns. */
  revision() {
    const row = this.sql.exec("SELECT value FROM meta WHERE key='index_revision'").toArray()[0];
    return row ? String(row.value) : '0';
  }

  /** Bumps the index revision. Call inside the same transaction as the change. */
  bumpRevision() {
    this.sql.exec(
      "INSERT INTO meta(key,value) VALUES('index_revision','1') ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT)",
    );
  }

  /** Per-viewer read, delegated to sharing. @param {unknown} viewer @param {unknown} operation */
  async readAs(viewer, operation) {
    return readAs(this, viewer, operation);
  }

  /** Share management by a signed-in person, delegated to sharing. @param {unknown} actor @param {unknown} action */
  async manageShares(actor, action) {
    return manageShares(this, actor, action);
  }
}
