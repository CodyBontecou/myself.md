// CloudStore: one Durable Object per myself.md Cloud account (keyed by the opaque account id,
// created in the EU jurisdiction for EU accounts). It is the only place that holds an
// account's index and decides access. Artifact bytes live encrypted in the region's R2 bucket.
import { DurableObject } from 'cloudflare:workers';
import {
  citedSources,
  citedVisible,
  lateUseAs,
  manageShares,
  readAs,
  sharingCatalogChanged,
} from './sharing.js';
import * as ownerIndex from './owner-index.js';
import { sharingSchema } from './sharing-schema.js';
import { bindOwner, refusalAsData } from './sharing-store.js';
import { gateRefuses, writeGate } from './consent-gate.js';
import {
  agentPermission,
  asksUsed,
  deleteInsightsOfMissingRecords,
  claimInsightRun,
  endAgentPermission,
  endInsightRun,
  giveAgentPermission,
  insightsSchema,
  returnAsk,
  saveInsights,
  storedInsights,
  takeAsk,
} from './insights-schema.js';
import { encryptArtifact, newWrappedDataKey, sha256Hex, unwrapDataKey } from './crypto.js';
import { redactArtifact } from '../../core/artifact-redaction.js';
import { boundedPool, withRetries } from './bounded.js';
import { expireExports, exportStep, runningExports, startExport } from './export.js';
import { digest } from '../tickets.js';
import { lateUsePending, lateUseSchema, queueLateUse, refreshLateUse } from './late-use-store.js';
import {
  backfillSeries,
  dropRecordsTable,
  dropSeries,
  redactSeries,
  seriesBackfillPending,
  seriesBoundsMigration,
  seriesCheck,
  seriesMigration,
  stageSeries,
} from './series-index.js';
import { classifyUpload } from '../../core/data-share.js';
import { partitionView, unauthorizedReason } from '../../core/cloud-ingest.js';

const uploadIdleMs = 30 * 86_400_000;

/** @typedef {{type:'all'}|{type:'dates',start:string,end:string}|{type:'metrics',metricIds:string[]}|{type:'app',app:string,start?:string,end?:string,disconnect?:boolean}} DeleteRequest */

/** @param {SqlStorageValue|undefined} value */
function date(value) {
  return value === null || value === undefined ? null : String(value);
}
/** @param {SqlStorageValue|undefined} value */
function instant(value) {
  return value === null || value === undefined ? null : new Date(Number(value)).toISOString();
}

/** @param {{revoked:boolean,deviceConnected:boolean,lastUsedAt:number}|null} credential @param {number} now */
function credentialUsable(credential, now) {
  return Boolean(
    credential &&
    !credential.revoked &&
    credential.deviceConnected &&
    now - credential.lastUsedAt <= uploadIdleMs,
  );
}

function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_');
}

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
  // Owner index (docs/cloud/read-api.md). Records are indexed once per stored blob; a record is
  // readable while some revision of its blob is authoritative in its partition.
  `ALTER TABLE revisions ADD COLUMN authoritative INTEGER NOT NULL DEFAULT 0;
   CREATE INDEX revisions_authoritative ON revisions(authoritative, sha256);
   ALTER TABLE blobs ADD COLUMN index_state TEXT NOT NULL DEFAULT 'pending';
   ALTER TABLE blobs ADD COLUMN record_count INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE records(
     record_id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, app TEXT NOT NULL,
     metric_ids TEXT NOT NULL, source_id TEXT NOT NULL, schema TEXT NOT NULL,
     schema_version INTEGER, detail_level TEXT NOT NULL, owner_date TEXT, start_time TEXT,
     end_time TEXT, capture_status TEXT NOT NULL, locator TEXT NOT NULL,
     byte_length INTEGER NOT NULL);
   CREATE INDEX records_artifact ON records(artifact_id);
   CREATE INDEX records_date ON records(owner_date, record_id);
   CREATE TABLE artifact_metrics(
     artifact_id TEXT NOT NULL, metric_id TEXT NOT NULL, source_id TEXT NOT NULL,
     detail_level TEXT NOT NULL, app TEXT NOT NULL, first_date TEXT, last_date TEXT,
     records INTEGER NOT NULL,
     PRIMARY KEY(artifact_id, metric_id, source_id, detail_level));`,
  // Delete (docs/cloud/storage-api.md): hashes of deleted or redacted bytes. The same bytes sent
  // again are accepted but not stored, so a deletion holds against re-sent history.
  `CREATE TABLE deleted_blobs(sha256 TEXT PRIMARY KEY, deleted INTEGER NOT NULL);`,
  // Export (docs/cloud/storage-api.md): a running export's position between alarm steps, and the
  // zip entries of its current part (for the central directory). Emptied when the export ends.
  `CREATE TABLE export_state(
     job_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, after TEXT NOT NULL DEFAULT '',
     part INTEGER NOT NULL DEFAULT 1, part_offset INTEGER NOT NULL DEFAULT 0, upload_id TEXT,
     uploaded_parts TEXT NOT NULL DEFAULT '[]', pending BLOB);
   CREATE TABLE export_entries(
     job_id TEXT NOT NULL, part INTEGER NOT NULL, seq INTEGER NOT NULL, name TEXT NOT NULL,
     crc INTEGER NOT NULL, compressed INTEGER NOT NULL, size INTEGER NOT NULL,
     offset INTEGER NOT NULL, modified INTEGER NOT NULL,
     PRIMARY KEY(job_id, part, seq)) WITHOUT ROWID;`,
  // Same-day re-sends (docs/cloud/app-api.md): an automation's partial upload of a day is
  // replaced by its newer upload of that day; its file and index rows go. The marker keeps
  // `known` and dedupe true for those exact bytes, so a re-send is accepted without storing.
  `CREATE TABLE superseded(
     connection_id TEXT NOT NULL, artifact_kind TEXT NOT NULL, owner_date TEXT NOT NULL,
     sha256 TEXT NOT NULL, superseded INTEGER NOT NULL,
     PRIMARY KEY(connection_id, artifact_kind, owner_date, sha256)) WITHOUT ROWID;`,
  // Per-series index (docs/cloud/series-index.md), written next to `records` until reads switch.
  seriesMigration,
  // Backfill of files indexed before the series index (series-index.js backfillSeries).
  `INSERT OR REPLACE INTO meta(key, value)
     SELECT 'series_backfill', '' WHERE EXISTS (SELECT 1 FROM records);`,
  // Runs of one name their record, and run bounds are by instant; runs are rebuilt by the backfill.
  seriesBoundsMigration,
  // Export: the account files the Worker collected when the export started (account-export.js).
  `ALTER TABLE export_state ADD COLUMN account_files TEXT;`,
  // Exports finished between #169 (2026-12-24 06:04 UTC) and the fix that marks the person's
  // (#172) may hold account/ without the mark, so an assistant could read them: expire them now.
  // Their links stop working at once and the alarm removes the files (expireExports).
  `UPDATE jobs SET detail = json_set(detail, '$.expires_at', '1970-01-01T00:00:00.000Z')
     WHERE kind='export' AND status='completed' AND created >= 1798092240000
       AND json_extract(detail, '$.person_only') IS NULL;`,
  // The person's pre-Cloud hosted exports copied into legacy/ so far (export.js).
  `ALTER TABLE export_state ADD COLUMN legacy_done INTEGER NOT NULL DEFAULT 0;`,
  // The account files of a running export, in chunks under the row size limit (export.js).
  `CREATE TABLE export_account(job_id TEXT NOT NULL, seq INTEGER NOT NULL, chunk TEXT NOT NULL, PRIMARY KEY(job_id, seq));`,
  // R2 copies a delete is writing (redactions), recorded before each write. The commit takes
  // its own; whatever is left once no delete runs (a failure, a write that failed but stored, a
  // store that stopped mid-round) becomes garbage (releasePendingWrites).
  `CREATE TABLE pending_writes(r2_key TEXT PRIMARY KEY, started INTEGER NOT NULL);`,
];

/** Files redacted at once in a delete (deleteRound): at most 8, and at most 8 MiB of stored
 * bytes in flight. Each holds its bytes, text, parsed records and rewritten copy (several times
 * its size) in a Durable Object's 128 MB; a larger file runs alone. */
const redactLimits = { count: 8, bytes: 8 * 1024 * 1024 };

/** @typedef {{selection?:string, waited_ms?:number, rounds?:number, whole?:number, partial?:number,
 *   backfill_ms?:number, plan_ms?:number, redact_ms?:number, commit_ms?:number, after_ms?:number}} DeleteTiming */

/** @returns {DeleteTiming} */
const deleteTiming = () => ({});

/** A delete failure as a short code for the log: our own reasons by name, else the error class.
 * Never the message of an error we didn't write. @param {unknown} error */
function deleteFailure(error) {
  if (!(error instanceof Error)) return 'unknown';
  if (error.message === 'The data changed during the delete; try again.')
    return 'changed_during_delete';
  if (error.message === 'A series run does not resolve in its file.') return 'run_unresolved';
  if (error.message === 'Artifact is not stored.') return 'file_not_stored';
  // Platform failures by a fixed reason; anything else by its type only. Messages are never
  // logged: some quote what they failed on (a JSON parse error quotes the file's text).
  for (const [reason, pattern] of platformFailures) if (pattern.test(error.message)) return reason;
  return error.name;
}

/** @type {ReadonlyArray<[string, RegExp]>} */
const platformFailures = [
  ['sql_too_many_variables', /too many SQL variables/i],
  ['sql_storage_full', /SQLITE_FULL|database or disk is full|storage limit/i],
  ['memory_limit', /memory limit|out of memory/i],
  ['cpu_limit', /exceeded CPU|CPU time limit/i],
  ['subrequest_limit', /too many subrequests/i],
  ['object_store_unavailable', /\bR2\b|internal error|network connection lost/i],
  [
    'durable_object_reset',
    /Durable Object reset|object was reset|storage operation exceeded timeout/i,
  ],
];

/** How many records a file has in the series index. @param {SqlStorage} sql @param {string} artifactId */
function indexedCount(sql, artifactId) {
  return Number(
    sql.exec('SELECT coalesce(SUM(count), 0) n FROM series WHERE artifact_id=?', artifactId).one()
      .n,
  );
}

/** Staging-only (COST_TRACE=1, docs/cloud/cost-per-user.md): counts the SQLite rows each request
 * reads and writes, which Durable Objects bill, and logs one line per turn of the event loop for
 * `wrangler tail`. Counts only; no values. @param {SqlStorage} sql @returns {SqlStorage} */
function costTracedSql(sql) {
  /** @type {{rowsRead:number,rowsWritten:number}[]} */
  let cursors = [];
  const flush = () => {
    let read = 0;
    let written = 0;
    for (const cursor of cursors) {
      read += cursor.rowsRead;
      written += cursor.rowsWritten;
    }
    console.log(
      JSON.stringify({
        cost_trace: { statements: cursors.length, read, written, db_bytes: sql.databaseSize },
      }),
    );
    cursors = [];
  };
  return new Proxy(sql, {
    get(target, property) {
      if (property === 'exec')
        return (/** @type {string} */ query, /** @type {unknown[]} */ ...bindings) => {
          const cursor = target.exec(query, ...bindings);
          if (!cursors.length) setTimeout(flush, 0);
          cursors.push(cursor);
          return cursor;
        };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export class CloudStore extends DurableObject {
  /** @param {DurableObjectState} ctx @param {Env} env */
  constructor(ctx, env) {
    super(ctx, env);
    this.sql =
      /** @type {{COST_TRACE?:string}} */ (env).COST_TRACE === '1'
        ? costTracedSql(ctx.storage.sql)
        : ctx.storage.sql;
    /** @type {ownerIndex.ArtifactReader|undefined} */
    this.artifactReader = undefined;
    /** @type {Promise<void>|undefined} the delete running now (deleteData) */
    this.deleting = undefined;
    /** Whether a delete is running in this instance (its pending_writes are live). */
    this.deleteRunning = false;
    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
      if (seriesBackfillPending(this.sql)) await this.scheduleWork();
      else dropRecordsTable(this.sql);
    });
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
    insightsSchema(this.sql);
    lateUseSchema(this.sql);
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

  // ---------------------------------------------------------------- ingest (docs/cloud/app-api.md)

  /** @param {string} key */
  meta(key) {
    const row = this.sql.exec('SELECT value FROM meta WHERE key=?', key).toArray()[0];
    return row ? String(row.value) : null;
  }

  /** The account's wrapped data key, created on first use. Base64 of the sealed key.
   * @param {string} accountId */
  async wrappedKey(accountId) {
    const stored = this.meta('wrapped_key');
    if (stored) return stored;
    const wrapped = await newWrappedDataKey(this.env.CLOUD_MASTER_KEY, accountId);
    const encoded = btoa(String.fromCharCode(...wrapped));
    this.sql.exec(
      "INSERT INTO meta(key,value) VALUES('wrapped_key',?),('account_id',?) ON CONFLICT(key) DO NOTHING",
      encoded,
      accountId,
    );
    return /** @type {string} */ (this.meta('wrapped_key'));
  }

  /** Create or replace the connection for (app, device, profile) and its credential. The
   * previous credential of that connection stops working at once. Returns the hashes revoked,
   * so the caller can drop them from the directory.
   * @param {{accountId:string,region:'us'|'eu',app:string,device:{id:string,name:string,platform:string},profile:{id:string,name:string,schedule:string},credentialHash:string,now:number}} input */
  async connectApp(input) {
    await this.wrappedKey(input.accountId);
    this.sql.exec(
      "INSERT INTO meta(key,value) VALUES('region',?) ON CONFLICT(key) DO NOTHING",
      input.region,
    );
    return this.ctx.storage.transactionSync(() => {
      const existing = this.sql
        .exec(
          'SELECT id FROM connections WHERE app=? AND device_id=? AND profile_id=?',
          input.app,
          input.device.id,
          input.profile.id,
        )
        .toArray()[0];
      const id = existing ? String(existing.id) : `c_${randomId()}`;
      if (existing)
        this.sql.exec(
          'UPDATE connections SET device_name=?,platform=?,profile_name=?,schedule=?,disconnected_at=NULL,last_failure_reason=NULL,last_failure_at=NULL WHERE id=?',
          input.device.name,
          input.device.platform,
          input.profile.name,
          input.profile.schedule,
          id,
        );
      else
        this.sql.exec(
          'INSERT INTO connections(id,app,device_id,device_name,platform,profile_id,profile_name,schedule,created) VALUES(?,?,?,?,?,?,?,?,?)',
          id,
          input.app,
          input.device.id,
          input.device.name,
          input.device.platform,
          input.profile.id,
          input.profile.name,
          input.profile.schedule,
          input.now,
        );
      const revoked = this.sql
        .exec('SELECT hash FROM credentials WHERE connection_id=? AND revoked=0', id)
        .toArray()
        .map((row) => String(row.hash));
      this.sql.exec('UPDATE credentials SET revoked=1 WHERE connection_id=?', id);
      this.sql.exec(
        'INSERT INTO credentials(hash,connection_id,created,last_used_at) VALUES(?,?,?,?)',
        input.credentialHash,
        id,
        input.now,
        input.now,
      );
      return { connectionId: id, revoked };
    });
  }

  /** The credential's row joined with its connection, or null.
   * @param {string} hash */
  credential(hash) {
    const row = this.sql
      .exec(
        'SELECT c.hash,c.connection_id,c.last_used_at,c.revoked,n.app,n.disconnected_at FROM credentials c JOIN connections n ON n.id=c.connection_id WHERE c.hash=?',
        hash,
      )
      .toArray()[0];
    if (!row) return null;
    return {
      hash: String(row.hash),
      connectionId: String(row.connection_id),
      app: String(row.app),
      lastUsedAt: Number(row.last_used_at),
      revoked: Boolean(row.revoked),
      deviceConnected: row.disconnected_at === null,
    };
  }

  /** Bytes the account stores: unique artifact bytes, counted once. */
  usedBytes() {
    const row = this.sql.exec('SELECT COALESCE(SUM(byte_count),0) used FROM blobs').one();
    return Number(row.used);
  }

  /** Transport admission (contract classify_upload) for one upload. Bytes already stored by
   * this account cost no quota. Records the failure on the connection for the web.
   * @param {{credentialHash:string,artifactApp:import('../../core/cloud-apps.js').CloudApp|null,byteCount:number,sha256:string|null,quotaBytes:number,planActive:boolean,appPlanActive:boolean,consentBlocked?:boolean,gated?:boolean,accountId:string,now:number}} input */
  async admit(input) {
    const credential = this.credential(input.credentialHash);
    const stored =
      input.sha256 !== null &&
      this.sql.exec('SELECT 1 FROM blobs WHERE sha256=?', input.sha256).toArray().length > 0;
    const deleted = input.sha256 !== null && this.isDeleted(input.sha256);
    const tokens = credential
      ? [
          {
            tokenHash: credential.hash,
            account: input.accountId,
            app: /** @type {import('../../core/data-share.js').UploadApp} */ (credential.app),
            device: 'd',
            profile: 'p',
            lastUsedAt: credential.lastUsedAt * 1000,
            revoked: credential.revoked,
            deviceConnected: credential.deviceConnected,
          },
        ]
      : [];
    const quota = input.planActive && input.appPlanActive ? input.quotaBytes : 0;
    const decision = classifyUpload(
      tokens,
      input.credentialHash,
      input.artifactApp ?? credential?.app ?? '',
      // Bytes already stored, or deleted by the owner (accepted, never stored), cost no quota.
      stored || deleted ? 0 : input.byteCount,
      this.usedBytes(),
      quota,
      input.now * 1000,
    );
    if (
      decision.outcome === 'admit' &&
      credential &&
      (input.consentBlocked || (input.gated && gateRefuses(this.sql, input.now)))
    ) {
      this.recordFailure(credential.connectionId, 'guardian_consent_required', input.now);
      return {
        outcome: /** @type {const} */ ('consent_required'),
        reason: /** @type {const} */ ('guardian_consent_required'),
      };
    }
    if (decision.outcome === 'admit' && credential) {
      this.sql.exec(
        'UPDATE credentials SET last_used_at=? WHERE hash=?',
        input.now,
        credential.hash,
      );
      return {
        outcome: /** @type {const} */ ('admit'),
        connectionId: credential.connectionId,
        stored,
        deleted,
        wrappedKey: await this.wrappedKey(input.accountId),
      };
    }
    /** @type {import('../../core/cloud-ingest.js').TransportReason} */
    const reason =
      decision.outcome === 'unauthorized'
        ? (unauthorizedReason(
            credential && {
              revoked: credential.revoked,
              device_connected: credential.deviceConnected,
              app: credential.app,
              last_used_at: credential.lastUsedAt,
            },
            input.artifactApp,
            input.now,
          ) ?? 'signed_out')
        : !input.planActive
          ? 'plan_inactive'
          : !input.appPlanActive
            ? 'app_plan_inactive'
            : 'storage_full';
    if (credential) this.recordFailure(credential.connectionId, reason, input.now);
    return { outcome: decision.outcome, reason };
  }

  /** @param {string} connectionId @param {string} reason @param {number} now */
  recordFailure(connectionId, reason, now) {
    this.sql.exec(
      'UPDATE connections SET last_failure_reason=?,last_failure_at=? WHERE id=?',
      reason,
      now,
      connectionId,
    );
  }

  /** @param {string} connectionId @param {string} kind @param {string} ownerDate */
  revisionsOf(connectionId, kind, ownerDate) {
    return this.sql
      .exec(
        'SELECT seq,sha256,completeness,covered_owner_dates FROM revisions WHERE connection_id=? AND artifact_kind=? AND owner_date=?',
        connectionId,
        kind,
        ownerDate,
      )
      .toArray()
      .map((row) => ({
        revision_id: String(row.sha256),
        sequence: Number(row.seq),
        completeness: /** @type {import('../../core/cloud-ingest.js').Completeness} */ (
          row.completeness === 'complete'
            ? { type: 'complete' }
            : {
                type: 'partial',
                finalized: true,
                covered_owner_dates: JSON.parse(String(row.covered_owner_dates)),
              }
        ),
      }));
  }

  /** The receipt's partition view. @param {string} connectionId @param {string} kind @param {string} ownerDate */
  partition(connectionId, kind, ownerDate) {
    return partitionView(ownerDate, this.revisionsOf(connectionId, kind, ownerDate));
  }

  /** Store one verified artifact revision and promote it. Credential and quota are checked
   * again inside the transaction, so a revoke or a concurrent upload can't slip through.
   * Returns the partition view, or the transport error if the recheck fails. Any R2 object
   * written for bytes that end up unreferenced is queued for deletion.
   * @typedef {{credentialHash:string,accountId:string,manifest:import('../../core/cloud-ingest.js').IngestManifest,app:string,r2Key:string|null,index:{state:'indexed'|'unindexable',records:number}|null,quotaBytes:number,now:number}} CommitInput */
  /** @param {CommitInput} input */
  async commit(input) {
    const result = this.commitSync(input);
    await this.scheduleWork();
    return result;
  }

  /** @param {CommitInput} input */
  commitSync(input) {
    const { manifest } = input;
    return this.ctx.storage.transactionSync(() => {
      const credential = this.credential(input.credentialHash);
      if (
        !credential ||
        credential.revoked ||
        !credential.deviceConnected ||
        credential.app !== input.app
      ) {
        if (input.r2Key) this.queueGarbage(input.r2Key, input.now);
        this.dropStaged(manifest.sha256);
        return { outcome: /** @type {const} */ ('unauthorized') };
      }
      // A re-send of bytes a newer upload of this day replaced: accepted, not stored again.
      if (
        this.isSuperseded(
          credential.connectionId,
          manifest.artifact_kind,
          manifest.owner_date,
          manifest.sha256,
        )
      ) {
        if (input.r2Key) this.queueGarbage(input.r2Key, input.now);
        this.dropStaged(manifest.sha256);
        const current = this.partition(
          credential.connectionId,
          manifest.artifact_kind,
          manifest.owner_date,
        );
        return {
          outcome: /** @type {const} */ ('accepted'),
          partition: /** @type {import('../../core/cloud-ingest.js').PartitionView} */ (current),
          changed: false,
        };
      }
      const blob = this.sql
        .exec('SELECT r2_key FROM blobs WHERE sha256=?', manifest.sha256)
        .toArray()[0];
      if (!blob) {
        const staged = indexedCount(this.sql, manifest.sha256);
        if (!input.r2Key || !input.index || staged !== input.index.records) {
          if (input.r2Key) this.queueGarbage(input.r2Key, input.now);
          this.dropStaged(manifest.sha256);
          return { outcome: /** @type {const} */ ('retry') };
        }
        if (this.usedBytes() + manifest.byte_count > input.quotaBytes) {
          this.queueGarbage(input.r2Key, input.now);
          this.dropStaged(manifest.sha256);
          this.recordFailure(credential.connectionId, 'storage_full', input.now);
          return { outcome: /** @type {const} */ ('quota_exceeded') };
        }
        this.sql.exec(
          'INSERT INTO blobs(sha256,byte_count,r2_key,created,index_state,record_count) VALUES(?,?,?,?,?,?)',
          manifest.sha256,
          manifest.byte_count,
          input.r2Key,
          input.now,
          input.index.state,
          input.index.records,
        );
        this.sql.exec(
          `INSERT OR IGNORE INTO artifact_metrics(artifact_id,metric_id,source_id,detail_level,app,first_date,last_date,records)
           SELECT s.artifact_id, m.value, s.source_id, s.detail_level, s.app, MIN(s.owner_date), MAX(s.owner_date), SUM(s.count)
           FROM series s, json_each(s.metric_ids) m WHERE s.artifact_id=?
           GROUP BY s.artifact_id, m.value, s.source_id, s.detail_level, s.app`,
          manifest.sha256,
        );
      } else if (input.r2Key && input.r2Key !== String(blob.r2_key)) {
        this.queueGarbage(input.r2Key, input.now);
      }
      const covered =
        manifest.completeness.type === 'partial'
          ? JSON.stringify(manifest.completeness.covered_owner_dates)
          : null;
      const before = this.partition(
        credential.connectionId,
        manifest.artifact_kind,
        manifest.owner_date,
      );
      this.sql.exec(
        `INSERT INTO revisions(connection_id,artifact_kind,owner_date,sha256,completeness,covered_owner_dates,artifact_schema,artifact_schema_version,platform,physical_format,media_type,accepted_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(connection_id,artifact_kind,owner_date,sha256) DO UPDATE SET
           completeness=CASE WHEN excluded.completeness='complete' THEN 'complete' ELSE revisions.completeness END,
           covered_owner_dates=CASE WHEN excluded.completeness='partial' AND revisions.completeness='partial' THEN excluded.covered_owner_dates ELSE revisions.covered_owner_dates END`,
        credential.connectionId,
        manifest.artifact_kind,
        manifest.owner_date,
        manifest.sha256,
        manifest.completeness.type,
        covered,
        manifest.artifact_schema,
        manifest.artifact_schema_version,
        manifest.platform,
        manifest.physical_format,
        manifest.media_type,
        input.now,
      );
      const promoted = /** @type {import('../../core/cloud-ingest.js').PartitionView} */ (
        this.partition(credential.connectionId, manifest.artifact_kind, manifest.owner_date)
      );
      this.pruneSuperseded(
        credential.connectionId,
        manifest.artifact_kind,
        manifest.owner_date,
        promoted.authoritative.revision_id,
        input.now,
      );
      const view = /** @type {import('../../core/cloud-ingest.js').PartitionView} */ (
        this.partition(credential.connectionId, manifest.artifact_kind, manifest.owner_date)
      );
      this.sql.exec(
        'UPDATE revisions SET authoritative=(sha256 IS ?) WHERE connection_id=? AND artifact_kind=? AND owner_date=?',
        view.authoritative?.revision_id ?? null,
        credential.connectionId,
        manifest.artifact_kind,
        manifest.owner_date,
      );
      const changed = JSON.stringify(before) !== JSON.stringify(view);
      if (changed) {
        this.bumpRevision();
        queueLateUse(
          this.sql,
          credential.connectionId,
          manifest.artifact_kind,
          manifest.owner_date,
        );
      }
      this.sql.exec(
        'UPDATE connections SET last_upload_at=?,last_failure_reason=NULL,last_failure_at=NULL WHERE id=?',
        input.now,
        credential.connectionId,
      );
      return { outcome: /** @type {const} */ ('accepted'), partition: view, changed };
    });
  }

  /** Index rows staged for a blob that never got stored. @param {string} sha256 */
  dropStaged(sha256) {
    if (this.sql.exec('SELECT 1 FROM blobs WHERE sha256=?', sha256).toArray().length) return;
    dropSeries(this.sql, sha256);
    this.sql.exec('DELETE FROM artifact_metrics WHERE artifact_id=?', sha256);
  }

  /** Stage one batch of a new blob's records before commit (idempotent). Rows stay invisible
   * until a revision of the blob is authoritative.
   * @param {string} artifactId @param {string} app @param {import('./owner-index.js').StagedRecord[]} records */
  stageRecords(artifactId, app, records) {
    this.ctx.storage.transactionSync(() => stageSeries(this.sql, artifactId, app, records));
  }

  /** After an upload changed what the index returns: re-materialize shares against the new
   * catalog (sharing). A failure leaves shares narrower, never wider, and is retried on the
   * next change. @param {string} accountId */
  async catalogChanged(accountId) {
    try {
      await sharingCatalogChanged(this, accountId);
    } catch (error) {
      console.error('Share catalog refresh failed.', {
        errorType: /** @type {Error} */ (error)?.name,
      });
    }
  }

  /** @param {string} key @param {number} now */
  queueGarbage(key, now) {
    this.sql.exec('INSERT OR IGNORE INTO object_garbage(r2_key,queued) VALUES(?,?)', key, now);
  }

  /** Queue as garbage every copy a delete recorded and no commit took. Only while no delete is
   * writing: deleteData calls it before and after its own work, the alarm when none runs.
   * @param {number} now */
  releasePendingWrites(now) {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        'INSERT OR IGNORE INTO object_garbage(r2_key,queued) SELECT r2_key, ? FROM pending_writes',
        now,
      );
      this.sql.exec('DELETE FROM pending_writes');
    });
  }

  /** Which of these artifacts the calling connection already stores. Answers only for the
   * credential's own partitions. Null when the credential isn't valid.
   * @param {string} credentialHash @param {{artifact_kind:string,owner_date:string,sha256:string}[]} items @param {number} now */
  known(credentialHash, items, now) {
    const credential = this.credential(credentialHash);
    if (!credentialUsable(credential, now)) return null;
    const connectionId = /** @type {NonNullable<typeof credential>} */ (credential).connectionId;
    this.sql.exec('UPDATE credentials SET last_used_at=? WHERE hash=?', now, credentialHash);
    return items.map(
      (item) =>
        this.sql
          .exec(
            'SELECT 1 FROM revisions WHERE connection_id=? AND artifact_kind=? AND owner_date=? AND sha256=?',
            connectionId,
            item.artifact_kind,
            item.owner_date,
            item.sha256,
          )
          .toArray().length > 0 ||
        this.isSuperseded(connectionId, item.artifact_kind, item.owner_date, item.sha256) ||
        this.isDeleted(item.sha256),
    );
  }

  /** Bytes this automation already sent for this day and a newer upload replaced.
   * @param {string} connectionId @param {string} kind @param {string} ownerDate @param {string} sha256 */
  isSuperseded(connectionId, kind, ownerDate, sha256) {
    return (
      this.sql
        .exec(
          'SELECT 1 FROM superseded WHERE connection_id=? AND artifact_kind=? AND owner_date=? AND sha256=?',
          connectionId,
          kind,
          ownerDate,
          sha256,
        )
        .toArray().length > 0
    );
  }

  /** Keep only the latest upload of a day: delete this partition's partial revisions other than
   * the authoritative one, with their file and index rows unless another revision still uses
   * the same bytes. Complete revisions stay (history). @param {string} connectionId
   * @param {string} kind @param {string} ownerDate @param {string} keep @param {number} now */
  pruneSuperseded(connectionId, kind, ownerDate, keep, now) {
    const stale = this.sql
      .exec(
        `SELECT sha256 FROM revisions WHERE connection_id=? AND artifact_kind=? AND owner_date=?
         AND completeness='partial' AND sha256 IS NOT ?`,
        connectionId,
        kind,
        ownerDate,
        keep,
      )
      .toArray()
      .map((row) => String(row.sha256));
    for (const sha256 of stale) {
      this.sql.exec(
        'INSERT OR IGNORE INTO superseded(connection_id,artifact_kind,owner_date,sha256,superseded) VALUES(?,?,?,?,?)',
        connectionId,
        kind,
        ownerDate,
        sha256,
        now,
      );
      this.sql.exec(
        'DELETE FROM revisions WHERE connection_id=? AND artifact_kind=? AND owner_date=? AND sha256=?',
        connectionId,
        kind,
        ownerDate,
        sha256,
      );
      if (this.sql.exec('SELECT 1 FROM revisions WHERE sha256=?', sha256).toArray().length)
        continue;
      const blob = this.sql.exec('SELECT r2_key FROM blobs WHERE sha256=?', sha256).toArray()[0];
      dropSeries(this.sql, sha256);
      this.sql.exec('DELETE FROM artifact_metrics WHERE artifact_id=?', sha256);
      this.sql.exec('DELETE FROM blobs WHERE sha256=?', sha256);
      if (blob) this.queueGarbage(String(blob.r2_key), now);
    }
    return stale.length;
  }

  /** @param {string} sha256 */
  isDeleted(sha256) {
    return this.sql.exec('SELECT 1 FROM deleted_blobs WHERE sha256=?', sha256).toArray().length > 0;
  }

  /** Health-free status for the app. Null when the credential isn't valid.
   * @param {string} credentialHash @param {number} now */
  connectionStatus(credentialHash, now) {
    const credential = this.credential(credentialHash);
    if (!credentialUsable(credential, now)) return null;
    const { connectionId } = /** @type {NonNullable<typeof credential>} */ (credential);
    this.sql.exec('UPDATE credentials SET last_used_at=? WHERE hash=?', now, credentialHash);
    const row = this.sql.exec('SELECT * FROM connections WHERE id=?', connectionId).one();
    return {
      id: connectionId,
      app: String(row.app),
      device_name: String(row.device_name),
      profile_name: String(row.profile_name),
      last_upload_at: row.last_upload_at === null ? null : Number(row.last_upload_at),
      idle_expires_at: now + uploadIdleMs,
      used_bytes: this.usedBytes(),
    };
  }

  /** Revoke this credential; the connection stays listed as disconnected. Stored data stays.
   * Returns the connection id, or null for an unknown credential.
   * @param {string} credentialHash @param {number} now */
  disconnectCredential(credentialHash, now) {
    return this.ctx.storage.transactionSync(() => {
      const credential = this.credential(credentialHash);
      if (!credential) return null;
      this.sql.exec(
        'UPDATE credentials SET revoked=1 WHERE connection_id=?',
        credential.connectionId,
      );
      this.sql.exec(
        'UPDATE connections SET disconnected_at=COALESCE(disconnected_at,?) WHERE id=?',
        now,
        credential.connectionId,
      );
      return credential.connectionId;
    });
  }

  // ---------------------------------------------------------------- Apps and storage (docs/cloud/storage-api.md)

  /** Per-app storage and connections for the owner. Health-free: names, dates, counts, bytes.
   * A blob counts once, under the app that first stored it. */
  appsSummary() {
    const apps = this.sql
      .exec(
        `SELECT c.app, COUNT(*) artifacts, COALESCE(SUM(b.byte_count),0) used_bytes,
           MIN(v.owner_date) first_date, MAX(v.owner_date) last_date
         FROM blobs b
         JOIN revisions v ON v.seq = (SELECT MIN(seq) FROM revisions WHERE sha256 = b.sha256)
         JOIN connections c ON c.id = v.connection_id
         GROUP BY c.app ORDER BY c.app`,
      )
      .toArray();
    const connections = this.sql
      .exec(
        `SELECT c.*, (SELECT COUNT(*) FROM revisions v WHERE v.connection_id = c.id AND v.authoritative = 1) days,
           (SELECT MIN(owner_date) FROM revisions v WHERE v.connection_id = c.id AND v.authoritative = 1) first_date,
           (SELECT MAX(owner_date) FROM revisions v WHERE v.connection_id = c.id AND v.authoritative = 1) last_date
         FROM connections c ORDER BY c.app, c.created`,
      )
      .toArray();
    return {
      used_bytes: this.usedBytes(),
      earliest_owner_date: date(
        this.sql.exec('SELECT MIN(owner_date) d FROM revisions WHERE authoritative = 1').one().d,
      ),
      apps: apps.map((row) => ({
        app: String(row.app),
        used_bytes: Number(row.used_bytes),
        artifacts: Number(row.artifacts),
        first_date: date(row.first_date),
        last_date: date(row.last_date),
      })),
      connections: connections.map((row) => ({
        connection_id: String(row.id),
        app: String(row.app),
        device_name: String(row.device_name),
        platform: String(row.platform),
        profile_name: String(row.profile_name),
        schedule: String(row.schedule),
        connected_at: instant(row.created),
        disconnected_at: instant(row.disconnected_at),
        last_upload_at: instant(row.last_upload_at),
        last_failure:
          row.last_failure_reason === null
            ? null
            : { reason: String(row.last_failure_reason), at: instant(row.last_failure_at) },
        days: Number(row.days),
        first_date: date(row.first_date),
        last_date: date(row.last_date),
      })),
    };
  }

  /** Disconnect every connection of one app (its credentials stop working at once). Returns how
   * many were still connected. @param {string} app @param {number} now */
  disconnectApp(app, now) {
    return this.ctx.storage.transactionSync(() => {
      const ids = this.sql
        .exec('SELECT id FROM connections WHERE app=? AND disconnected_at IS NULL', app)
        .toArray()
        .map((row) => String(row.id));
      for (const id of ids) {
        this.sql.exec('UPDATE credentials SET revoked=1 WHERE connection_id=?', id);
        this.sql.exec('UPDATE connections SET disconnected_at=? WHERE id=?', now, id);
      }
      return ids.length;
    });
  }

  /** Disconnect one connection from the web: its credentials stop working at once; stored data
   * stays. Returns the revoked credential hashes (for the directory), or null if unknown.
   * @param {string} connectionId @param {number} now */
  disconnectConnection(connectionId, now) {
    return this.ctx.storage.transactionSync(() => {
      if (!this.sql.exec('SELECT 1 FROM connections WHERE id=?', connectionId).toArray().length)
        return null;
      const hashes = this.sql
        .exec('SELECT hash FROM credentials WHERE connection_id=?', connectionId)
        .toArray()
        .map((row) => String(row.hash));
      this.sql.exec('UPDATE credentials SET revoked=1 WHERE connection_id=?', connectionId);
      this.sql.exec(
        'UPDATE connections SET disconnected_at=COALESCE(disconnected_at,?) WHERE id=?',
        now,
        connectionId,
      );
      return hashes;
    });
  }

  // ---------------------------------------------------------------- delete (docs/cloud/storage-api.md)

  /**
   * Delete the owner's data matching a selection, everywhere at once: one transaction changes the
   * index, bumps revision() (old cursors are refused) and records a job; shares are then
   * re-materialized. Artifacts whose records all go are deleted; others are redacted (deleted
   * values become null, other records keep their ids). The bytes are tombstoned, so the same
   * bytes sent again stay deleted. R2 objects are removed by the alarm.
   * @param {DeleteRequest} selection @param {string} accountId @param {number} now
   */
  async deleteData(selection, accountId, now) {
    // One delete at a time per store (isolation finding 11): a redaction awaits R2, and a second
    // delete committing meanwhile would give the planned file a new id.
    const queued = Date.now();
    const run = (this.deleting ?? Promise.resolve()).then(async () => {
      // One log line per delete: its kind, sizes and where the time went (measure-first), or
      // why it failed. Counts and times only: no ids, dates, metrics or values.
      /** @type {DeleteTiming} */
      const timing = { selection: selection.type, waited_ms: Date.now() - queued };
      this.deleteRunning = true;
      try {
        // Copies a stopped store left behind (deletes run one at a time, so none is live).
        this.releasePendingWrites(now);
        // "Disconnect and delete" for one app: its devices first, so no upload lands meanwhile.
        const disconnected =
          selection.type === 'app' && selection.disconnect
            ? this.disconnectApp(selection.app, now)
            : null;
        const done = await this.deleteUntilGone(selection, accountId, now, timing, disconnected);
        console.log('cloud delete', JSON.stringify(timing));
        return done;
      } catch (error) {
        console.error(
          'cloud delete failed',
          JSON.stringify({ ...timing, error: deleteFailure(error) }),
        );
        throw error;
      } finally {
        // Copies no commit took (a failed round, a missed file) go to the alarm.
        this.deleteRunning = false;
        // Never changes the delete's answer: the next delete or alarm releases leftovers anyway.
        try {
          this.releasePendingWrites(now);
          await this.scheduleWork();
        } catch (error) {
          console.error(
            'cloud delete cleanup failed',
            JSON.stringify({ error: deleteFailure(error) }),
          );
        }
      }
    });
    this.deleting = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Delete rounds until nothing planned has gone missing underneath (an upload that replaced a
   * planned file while it was being redacted): then the selection is planned again, at most a few
   * times. One job records the totals.
   * @param {DeleteRequest} selection @param {string} accountId @param {number} now
   * @param {DeleteTiming} [timing] @param {number|null} [disconnected] devices disconnected first */
  async deleteUntilGone(selection, accountId, now, timing = deleteTiming(), disconnected = null) {
    const total = { removed_records: 0, deleted_artifacts: 0, redacted_artifacts: 0 };
    for (let round = 0; ; round += 1) {
      timing.rounds = round + 1;
      // oxlint-disable-next-line no-await-in-loop -- each round plans from the last one's result
      const done = await this.deleteRound(selection, accountId, now, timing);
      total.removed_records += done.removed_records;
      total.deleted_artifacts += done.deleted_artifacts;
      total.redacted_artifacts += done.redacted_artifacts;
      if (!done.missed) break;
      if (round >= 3) throw new Error('The data changed during the delete; try again.');
    }
    return this.ctx.storage.transactionSync(() => {
      // Who could send it again: for one app, only that app's devices.
      const connected = this.sql
        .exec(
          'SELECT 1 FROM connections WHERE disconnected_at IS NULL AND (? IS NULL OR app=?) LIMIT 1',
          selection.type === 'app' ? selection.app : null,
          selection.type === 'app' ? selection.app : null,
        )
        .toArray().length;
      const result = {
        ...total,
        ...(disconnected === null ? {} : { disconnected_connections: disconnected }),
        notes: [
          ...(connected ? ['may_resend'] : []),
          ...(selection.type === 'dates' || (selection.type === 'app' && selection.start)
            ? ['undated_kept']
            : []),
        ],
      };
      const jobId = `job_${randomId()}`;
      this.sql.exec(
        "INSERT INTO jobs(id,kind,status,created,updated,detail) VALUES(?,'delete','completed',?,?,?)",
        jobId,
        now,
        now,
        JSON.stringify(result),
      );
      return { job_id: jobId, status: /** @type {const} */ ('completed'), ...result };
    });
  }

  /** One planned pass of a delete. `missed` counts planned files that were gone at commit.
   * @param {DeleteRequest} selection @param {string} accountId @param {number} now
   * @param {DeleteTiming} [timing] times added up over rounds (deleteData logs them) */
  async deleteRound(selection, accountId, now, timing = deleteTiming()) {
    let mark = Date.now();
    /** @param {'backfill_ms'|'plan_ms'|'redact_ms'|'commit_ms'|'after_ms'} phase */
    const lap = (phase) => {
      const at = Date.now();
      timing[phase] = (timing[phase] ?? 0) + at - mark;
      mark = at;
    };
    // A delete reads every file's records from its series runs, so files indexed before the
    // series index are converted first (their `records` rows are the only other copy).
    while (seriesBackfillPending(this.sql))
      // oxlint-disable-next-line no-await-in-loop -- steps of ~2,000 records, in order
      await backfillSeries(this.sql, (text) => sha256Hex(new TextEncoder().encode(text)));
    lap('backfill_ms');
    const plan = this.deletePlan(selection);
    timing.whole = (timing.whole ?? 0) + plan.whole.length;
    timing.partial = (timing.partial ?? 0) + plan.partial.length;
    lap('plan_ms');
    /** @type {Map<string,{sha256:string,byteCount:number,r2Key:string,survivors:string[],times:Map<string,{start_time:string|null,end_time:string|null}>,samples:Map<number,{id:string,idx:number}[]>}>} */
    const redacted = new Map();
    // A few files at once: each waits on an R2 read and write (~420 ms a file on staging, one
    // after another). Memory caps how many (redactLimits).
    const pool = await boundedPool(
      plan.partial,
      (artifact) => artifact.bytes,
      redactLimits,
      (artifact) => this.redact(artifact, accountId),
    );
    for (const { item, result } of pool.results)
      if (result) redacted.set(item.artifactId, result);
      else plan.whole.push(item.artifactId);
    // Every started redaction has stopped. The copies written belong to no file: deleteData
    // queues them (pending_writes). Each attempt has its own key, so a retry's copy never is one.
    if (pool.failed) throw pool.error;
    lap('redact_ms');
    const detail = this.ctx.storage.transactionSync(() => {
      const affected = this.partitionsOf([...plan.whole, ...redacted.keys()]);
      let removedRecords = 0;
      let deletedArtifacts = 0;
      let redactedArtifacts = 0;
      let missed = 0;
      for (const artifactId of plan.whole) {
        const blob = this.sql
          .exec('SELECT r2_key FROM blobs WHERE sha256=?', artifactId)
          .toArray()[0];
        if (!blob) {
          missed += 1;
          continue;
        }
        removedRecords += indexedCount(this.sql, artifactId);
        dropSeries(this.sql, artifactId);
        this.sql.exec('DELETE FROM artifact_metrics WHERE artifact_id=?', artifactId);
        this.sql.exec('DELETE FROM revisions WHERE sha256=?', artifactId);
        this.sql.exec('DELETE FROM blobs WHERE sha256=?', artifactId);
        this.queueGarbage(String(blob.r2_key), now);
        this.tombstone(artifactId, now);
        deletedArtifacts += 1;
      }
      for (const [artifactId, next] of redacted) {
        const blob = this.sql
          .exec('SELECT r2_key FROM blobs WHERE sha256=?', artifactId)
          .toArray()[0];
        if (
          !blob ||
          this.sql.exec('SELECT 1 FROM blobs WHERE sha256=?', next.sha256).toArray().length
        ) {
          this.queueGarbage(next.r2Key, now);
          missed += 1;
          continue;
        }
        redactedArtifacts += 1;
        this.sql.exec(
          'INSERT INTO blobs(sha256,byte_count,r2_key,created,index_state,record_count) VALUES(?,?,?,?,?,?)',
          next.sha256,
          next.byteCount,
          next.r2Key,
          now,
          'indexed',
          next.survivors.length,
        );
        removedRecords += indexedCount(this.sql, artifactId) - next.survivors.length;
        redactSeries(this.sql, artifactId, next.sha256, next.survivors, next.times, next.samples);
        this.sql.exec('DELETE FROM pending_writes WHERE r2_key=?', next.r2Key);
        this.sql.exec('DELETE FROM artifact_metrics WHERE artifact_id=?', artifactId);
        this.sql.exec(
          `INSERT OR IGNORE INTO artifact_metrics(artifact_id,metric_id,source_id,detail_level,app,first_date,last_date,records)
           SELECT s.artifact_id, m.value, s.source_id, s.detail_level, s.app, MIN(s.owner_date), MAX(s.owner_date), SUM(s.count)
           FROM series s, json_each(s.metric_ids) m WHERE s.artifact_id=?
           GROUP BY s.artifact_id, m.value, s.source_id, s.detail_level, s.app`,
          next.sha256,
        );
        this.sql.exec('UPDATE revisions SET sha256=? WHERE sha256=?', next.sha256, artifactId);
        this.sql.exec('DELETE FROM blobs WHERE sha256=?', artifactId);
        this.queueGarbage(String(blob.r2_key), now);
        this.tombstone(artifactId, now);
      }
      for (const { connection_id, artifact_kind, owner_date } of affected) {
        queueLateUse(this.sql, connection_id, artifact_kind, owner_date);
        const view = this.partition(connection_id, artifact_kind, owner_date);
        this.sql.exec(
          'UPDATE revisions SET authoritative=(sha256 IS ?) WHERE connection_id=? AND artifact_kind=? AND owner_date=?',
          view?.authoritative?.revision_id ?? null,
          connection_id,
          artifact_kind,
          owner_date,
        );
      }
      // In the same transaction as the delete: insights written from deleted records go with
      // them, and cursors from before stop working (isolation review of finding 11).
      deleteInsightsOfMissingRecords(this.sql, accountId, selection.type === 'all');
      this.bumpRevision();
      return {
        removed_records: removedRecords,
        deleted_artifacts: deletedArtifacts,
        redacted_artifacts: redactedArtifacts,
        missed,
      };
    });
    lap('commit_ms');
    this.reader().forget([...plan.whole, ...redacted.keys()]);
    await this.catalogChanged(accountId);
    // The alarm for the old copies is set by deleteData once the delete ends (never failing it).
    lap('after_ms');
    return detail;
  }

  /** Which artifacts a selection touches, split into whole deletes and partial (redactions).
   * @param {DeleteRequest} selection */
  deletePlan(selection) {
    /** @type {[string, string[]]} */
    const where =
      selection.type === 'all'
        ? ['1', []]
        : selection.type === 'dates'
          ? ['s.owner_date BETWEEN ? AND ?', [selection.start, selection.end]]
          : selection.type === 'metrics'
            ? [
                'EXISTS (SELECT 1 FROM json_each(s.metric_ids) m WHERE m.value IN (SELECT value FROM json_each(?)))',
                [JSON.stringify(selection.metricIds)],
              ]
            : selection.start
              ? [
                  's.app = ? AND s.owner_date BETWEEN ? AND ?',
                  [selection.app, selection.start, String(selection.end)],
                ]
              : ['s.app = ?', [selection.app]];
    // Every field a selection names is shared by all samples of a run, so a run goes whole.
    const rows = this.sql
      .exec(
        `SELECT s.artifact_id, s.series_id, s.count, b.record_count, b.byte_count FROM series s
         JOIN blobs b ON b.sha256 = s.artifact_id WHERE ${where[0]}`,
        ...where[1],
      )
      .toArray();
    /** @type {Map<string,{count:number,bytes:number,removed:number,runs:number[]}>} */
    const byArtifact = new Map();
    for (const row of rows) {
      const id = String(row.artifact_id);
      const entry = byArtifact.get(id) ?? {
        count: Number(row.record_count),
        bytes: Number(row.byte_count),
        removed: 0,
        runs: [],
      };
      entry.removed += Number(row.count);
      entry.runs.push(Number(row.series_id));
      byArtifact.set(id, entry);
    }
    /** @type {string[]} */
    const whole = [];
    /** @type {{artifactId:string, bytes:number, runs:number[]}[]} */
    const partial = [];
    for (const [artifactId, entry] of byArtifact) {
      if (entry.removed >= entry.count) whole.push(artifactId);
      else partial.push({ artifactId, bytes: entry.bytes, runs: entry.runs });
    }
    // Stored bytes with no records (not indexable) go when the selection covers their partition.
    /** @type {[string, string[]]|null} */
    const unindexed =
      selection.type === 'all'
        ? ['1', []]
        : selection.type === 'dates'
          ? ['v.owner_date BETWEEN ? AND ?', [selection.start, selection.end]]
          : selection.type === 'app'
            ? selection.start
              ? [
                  'c.app = ? AND v.owner_date BETWEEN ? AND ?',
                  [selection.app, selection.start, String(selection.end)],
                ]
              : ['c.app = ?', [selection.app]]
            : null;
    if (unindexed)
      for (const row of this.sql
        .exec(
          `SELECT DISTINCT b.sha256 FROM blobs b JOIN revisions v ON v.sha256 = b.sha256
           JOIN connections c ON c.id = v.connection_id
           WHERE b.record_count = 0 AND ${unindexed[0]}`,
          ...unindexed[1],
        )
        .toArray())
        whole.push(String(row.sha256));
    return { whole, partial };
  }

  /** Rewrite one artifact without the deleted records and store the new bytes in R2. Returns
   * null when nothing worth keeping remains (the caller deletes it whole).
   * Its records come from its series runs, expanded from the file (ids, locators, times).
   * @param {{artifactId:string, bytes:number, runs:number[]}} artifact the file and the runs that go
   * @param {string} accountId */
  async redact(artifact, accountId) {
    try {
      return await this.redactFile(artifact, accountId);
    } finally {
      // Its bytes and parse go either way (the file is replaced, or the delete failed): a
      // delete of many files shouldn't keep them in the reader's caches.
      this.reader().forget([artifact.artifactId]);
    }
  }

  /** @param {{artifactId:string, runs:number[]}} artifact @param {string} accountId */
  async redactFile(artifact, accountId) {
    const removedRuns = new Set(artifact.runs);
    // The R2 read retries a passing storage error (as exports do); then the file is parsed once
    // for all its runs.
    const plain = await withRetries(() => this.reader().bytes(artifact.artifactId));
    const file = await this.reader().parsed(artifact.artifactId);
    /** @type {{id:string, locator:any, start_time:string|null, end_time:string|null, gone:boolean}[]} */
    const rows = [];
    /** @type {Map<number, {id:string, idx:number}[]>} each run's samples, for redactSeries */
    const samples = new Map();
    for (const run of ownerIndex.allRunsOfArtifact(this.sql, artifact.artifactId))
      for (const record of await this.reader().expand(run, undefined, undefined, file)) {
        const ofRun = samples.get(run.series_id) ?? [];
        ofRun.push({ id: record.record_id, idx: record.idx });
        samples.set(run.series_id, ofRun);
        rows.push({
          id: record.record_id,
          locator: record.locator,
          start_time: record.start_time,
          end_time: record.end_time,
          gone: removedRuns.has(run.series_id),
        });
      }
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain);
    const kept = rows.filter((row) => !row.gone);
    const result = redactArtifact(
      text,
      rows.filter((row) => row.gone).map((row) => row.locator),
      kept,
    );
    const lost = new Set(result.lost);
    const survivors = kept.filter((row) => !lost.has(row.id)).map((row) => row.id);
    if (result.text === null || survivors.length === 0) return null;
    const bytes = new TextEncoder().encode(result.text);
    // A redacted artifact's id comes from its source and its new bytes, so two revisions that
    // become identical once redacted stay separate artifacts (and their records keep their ids).
    const sha256 = await sha256Hex(
      new TextEncoder().encode(
        `myselfmd.redacted.v1\n${artifact.artifactId}\n${await sha256Hex(bytes)}`,
      ),
    );
    const ownerDate = String(
      this.sql
        .exec('SELECT MIN(owner_date) d FROM revisions WHERE sha256=?', artifact.artifactId)
        .one().d ?? 'undated',
    );
    // Each attempt writes its own key: a failed or missed attempt's copy is queued as garbage,
    // and the alarm deleting it must never hit the copy a later attempt commits.
    const r2Key = `acct/${accountId}/${ownerDate}/${sha256}.${randomId()}`;
    const key = await this.dataKey(accountId);
    const sealed = await encryptArtifact(key, accountId, sha256, bytes);
    this.sql.exec('INSERT INTO pending_writes(r2_key,started) VALUES(?,?)', r2Key, Date.now());
    await withRetries(() =>
      this.bucket().put(r2Key, sealed, {
        httpMetadata: { contentType: 'application/octet-stream' },
      }),
    );
    const times = new Map(kept.map((row) => [row.id, row]));
    return { sha256, byteCount: bytes.length, r2Key, survivors, times, samples };
  }

  /** @param {string} accountId */
  async dataKey(accountId) {
    const wrapped = await this.wrappedKey(accountId);
    return unwrapDataKey(
      this.env.CLOUD_MASTER_KEY,
      accountId,
      Uint8Array.from(atob(wrapped), (char) => char.charCodeAt(0)),
    );
  }

  bucket() {
    return this.meta('region') === 'eu' ? this.env.CLOUD_EU : this.env.CLOUD_US;
  }

  /** Partitions holding these artifacts, to re-promote after a delete. @param {string[]} artifactIds */
  partitionsOf(artifactIds) {
    return this.sql
      .exec(
        `SELECT DISTINCT connection_id, artifact_kind, owner_date FROM revisions
         WHERE sha256 IN (SELECT value FROM json_each(?))`,
        JSON.stringify(artifactIds),
      )
      .toArray()
      .map((row) => ({
        connection_id: String(row.connection_id),
        artifact_kind: String(row.artifact_kind),
        owner_date: String(row.owner_date),
      }));
  }

  /** @param {string} sha256 @param {number} now */
  tombstone(sha256, now) {
    this.sql.exec('INSERT OR IGNORE INTO deleted_blobs(sha256,deleted) VALUES(?,?)', sha256, now);
  }

  /** @param {string} jobId */
  job(jobId) {
    const row = this.sql.exec('SELECT * FROM jobs WHERE id=?', jobId).toArray()[0];
    if (!row) return null;
    return {
      job_id: String(row.id),
      kind: String(row.kind),
      status: String(row.status),
      created_at: instant(row.created),
      updated_at: instant(row.updated),
      ...JSON.parse(String(row.detail ?? '{}')),
    };
  }

  async scheduleGarbage() {
    await this.scheduleWork();
  }

  /** Run the alarm now when garbage or late phone use is queued. */
  async scheduleWork() {
    if (
      !this.sql.exec('SELECT 1 FROM object_garbage LIMIT 1').toArray().length &&
      (this.deleteRunning ||
        !this.sql.exec('SELECT 1 FROM pending_writes LIMIT 1').toArray().length) &&
      !lateUsePending(this.sql) &&
      !seriesBackfillPending(this.sql)
    )
      return;
    // An export's expiry alarm may be days away; garbage and derived values go now.
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > Date.now()) await this.ctx.storage.setAlarm(Date.now());
  }

  /** Export everything (docs/cloud/storage-api.md): starts a job the alarm runs in steps, or
   * returns the same kind's export already running (export.js startExport).
   * @param {string} accountId @param {number} now
   * @param {Record<string, unknown>} [account] account/ files (account-export.js)
   * @param {boolean} [personal] the person on the web, not an assistant */
  async exportData(accountId, now, account = {}, personal = false) {
    const jobId = startExport(this.sql, `job_${randomId()}`, accountId, now, account, personal);
    await this.ctx.storage.setAlarm(now);
    return this.job(jobId);
  }

  /** Account deletion (docs/cloud/storage-api.md). Everything in SQLite goes at once, the wrapped
   * data key with it, so every stored object is unreadable from this moment. The R2 objects under
   * `acct/<account>/` are then removed by the alarm, and the object ends empty. Safe to repeat.
   * @param {string} accountId @param {'us'|'eu'} region @param {number} now */
  async destroyAccount(accountId, region, now) {
    const pending = /** @type {{accountId:string}|undefined} */ (this.ctx.storage.kv.get('purge'));
    if (pending) return { status: 'running' };
    // An export still uploading would leave an incomplete multipart upload behind.
    const uploads = this.sql
      .exec("SELECT name FROM sqlite_master WHERE type='table' AND name='export_state'")
      .toArray().length
      ? this.sql
          .exec('SELECT job_id, part, upload_id FROM export_state WHERE upload_id IS NOT NULL')
          .toArray()
      : [];
    const bucket = region === 'eu' ? this.env.CLOUD_EU : this.env.CLOUD_US;
    await Promise.all(
      uploads.map((row) =>
        bucket
          .resumeMultipartUpload(
            `acct/${accountId}/exports/${String(row.job_id)}/part-${Number(row.part)}.zip`,
            String(row.upload_id),
          )
          .abort()
          .catch(() => undefined),
      ),
    );
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    // Empty tables again, as a fresh store has: a call already on its way here (a relative's
    // account deletion ending a share, say) finds nothing rather than failing on a missing table.
    this.migrate();
    this.ctx.storage.kv.put('purge', { accountId, region, since: now });
    await this.ctx.storage.setAlarm(now);
    return { status: 'running' };
  }

  /** One step of removing a deleted account's R2 objects; empties the object when done.
   * @param {{accountId:string,region:'us'|'eu'}} purge */
  async purgeStep(purge) {
    const bucket = purge.region === 'eu' ? this.env.CLOUD_EU : this.env.CLOUD_US;
    const prefix = `acct/${purge.accountId}/`;
    const started = Date.now();
    /** @returns {Promise<boolean>} whether objects remain */
    const sweep = async () => {
      const page = await bucket.list({ prefix, limit: 1000 });
      if (page.objects.length) await bucket.delete(page.objects.map((object) => object.key));
      if (!page.truncated && page.objects.length < 1000) return false;
      return Date.now() - started < 15_000 ? sweep() : true;
    };
    if (await sweep()) {
      await this.ctx.storage.setAlarm(Date.now());
      return;
    }
    await this.ctx.storage.deleteAll();
    this.migrate();
  }

  /** The store's background work: export steps, then garbage, then export expiry. */
  async alarm() {
    const purge = /** @type {{accountId:string,region:'us'|'eu'}|undefined} */ (
      this.ctx.storage.kv.get('purge')
    );
    if (purge) return this.purgeStep(purge);
    const now = Date.now();
    const host = {
      sql: this.sql,
      bucket: () => this.bucket(),
      dataKey: (/** @type {string} */ accountId) => this.dataKey(accountId),
      meta: (/** @type {string} */ key) => this.meta(key),
      legacyFile: (/** @type {string} */ subject, /** @type {string} */ id) =>
        /** @type {Promise<any>} */ (
          /** @type {any} */ (this.env.ACCOUNTS.getByName(digest(subject))).personalExportFile(
            subject,
            id,
          )
        ),
    };
    // The person's export and an assistant's may run side by side: a step of each.
    for (const jobId of runningExports(this.sql))
      // oxlint-disable-next-line no-await-in-loop -- at most two, one after the other
      await exportStep(host, now, jobId);
    if (!this.deleteRunning) this.releasePendingWrites(now);
    await this.collectGarbage();
    if (lateUsePending(this.sql))
      await refreshLateUse(this.sql, (artifactId) => this.reader().bytes(artifactId));
    if (seriesBackfillPending(this.sql))
      await backfillSeries(this.sql, (text) => sha256Hex(new TextEncoder().encode(text)));
    const nextExpiry = await expireExports(host, now);
    if (runningExports(this.sql).length) await this.ctx.storage.setAlarm(Date.now());
    else if (
      this.sql.exec('SELECT 1 FROM object_garbage LIMIT 1').toArray().length ||
      lateUsePending(this.sql) ||
      seriesBackfillPending(this.sql)
    )
      await this.ctx.storage.setAlarm(Date.now());
    else if (nextExpiry !== null) await this.ctx.storage.setAlarm(nextExpiry);
  }

  /** Delete queued R2 objects, skipping any key a stored blob still uses. */
  async collectGarbage() {
    const keys = this.sql
      .exec(
        `SELECT g.r2_key FROM object_garbage g
         WHERE NOT EXISTS (SELECT 1 FROM blobs b WHERE b.r2_key = g.r2_key) ORDER BY g.queued LIMIT 500`,
      )
      .toArray()
      .map((row) => String(row.r2_key));
    this.sql.exec('DELETE FROM object_garbage WHERE r2_key IN (SELECT r2_key FROM blobs)');
    if (keys.length) {
      await this.bucket().delete(keys);
      this.sql.exec(
        'DELETE FROM object_garbage WHERE r2_key IN (SELECT value FROM json_each(?))',
        JSON.stringify(keys),
      );
    }
  }

  // ---------------------------------------------------------------- owner index (docs/cloud/read-api.md)

  /** Fixture checks (routes.js fixtureOperations): every visible record, file by file. */
  async indexedRecords() {
    /** @type {import('./read.js').IndexedRecord[]} */
    const out = [];
    for (const row of this.sql
      .exec('SELECT DISTINCT artifact_id FROM series ORDER BY artifact_id')
      .toArray())
      // oxlint-disable-next-line no-await-in-loop -- fixture check, file by file
      out.push(...(await this.recordsOfArtifact(String(row.artifact_id))));
    return out;
  }
  /** Fixture checks: a visible record's value by id. @param {string} recordId */
  async readValue(recordId) {
    const record = await this.locateRecord(recordId);
    if (!record) throw new Error('Record is not indexed.');
    return this.recordValue(record);
  }
  /** Fixture checks: a visible file's records, in run order. @param {string} artifactId */
  async recordsOfArtifact(artifactId) {
    /** @type {import('./read.js').IndexedRecord[]} */
    const out = [];
    for (const run of ownerIndex.runsOfArtifact(this.sql, artifactId))
      // oxlint-disable-next-line no-await-in-loop -- fixture check, one file
      out.push(...(await this.reader().expand(run)));
    return out;
  }
  /** Per-series reads (series-index.md, read half).
   * @param {ownerIndex.SeriesHint} hint @param {ownerIndex.SeriesPosition|null} after @param {number} limit */
  scanSeries(hint, after, limit) {
    return ownerIndex.scanSeries(this.sql, hint, after, limit);
  }
  /** @param {string} artifactId */
  runsOfArtifact(artifactId) {
    return ownerIndex.runsOfArtifact(this.sql, artifactId);
  }
  /** @param {ownerIndex.SeriesRun} run @param {number} [from] @param {number} [to] */
  expandRun(run, from, to) {
    return this.reader().expand(run, from, to);
  }
  /** A visible record by id, its fields read from its file. @param {string} recordId */
  async locateRecord(recordId) {
    const found = ownerIndex.locate(this.sql, recordId);
    if (!found) return null;
    const [record] = await this.reader().expand(found.run, found.idx, found.idx);
    return record?.record_id === recordId ? record : null;
  }
  /** Whether a record id exists and is visible, without reading its file. @param {string} recordId */
  recordExists(recordId) {
    return ownerIndex.locate(this.sql, recordId) !== null;
  }
  /** @param {readonly string[]} recordIds */
  existingIds(recordIds) {
    return ownerIndex.existingIds(this.sql, recordIds);
  }
  /** @param {import('./read.js').IndexedRecord} record */
  recordValue(record) {
    return this.reader().value(record);
  }
  /** @param {string|null} after @param {number} limit */
  scanArtifacts(after, limit) {
    return ownerIndex.scanArtifacts(this.sql, after, limit);
  }
  /** @param {string} artifactId */
  getArtifact(artifactId) {
    return ownerIndex.getArtifact(this.sql, artifactId);
  }
  coverage() {
    return ownerIndex.coverage(this.sql);
  }
  /** @param {string} artifactId @param {number} offset @param {number} maxBytes */
  readArtifactChunk(artifactId, offset, maxBytes) {
    return this.reader().chunk(artifactId, offset, maxBytes);
  }
  reader() {
    this.artifactReader ??= new ownerIndex.ArtifactReader({ env: this.env, sql: this.sql });
    return this.artifactReader;
  }

  /** The consent gate copy (consent-gate.js): whether it refuses an upload now. @param {number} now */
  consentGateRefuses(now) {
    return gateRefuses(this.sql, now);
  }
  /** Replace the consent gate copy. A store being deleted takes none.
   * @param {import('./consent-gate.js').ConsentGate} gate @param {number} now */
  setConsentGate(gate, now) {
    if (this.ctx.storage.kv.get('purge')) return false;
    writeGate(this.sql, gate, now);
    return true;
  }

  /** Per-viewer read, delegated to sharing. @param {unknown} viewer @param {unknown} operation */
  async readAs(viewer, operation) {
    return refusalAsData(() => readAs(this, viewer, operation));
  }

  /** Store sweep (store-sweep.js): waking runs the migrations; a pending backfill gets its alarm.
   * @returns {Promise<{pending:boolean}>} */
  async seriesBackfill() {
    const pending = seriesBackfillPending(this.sql);
    if (pending) await this.scheduleWork();
    return { pending };
  }

  /** Fixture check that the series index is whole (docs/cloud/series-index.md). */
  seriesCheck() {
    return seriesCheck(this.sql, (text) => sha256Hex(new TextEncoder().encode(text)));
  }

  /** Late phone use per evening as a viewer may see it, delegated to sharing (read.js).
   * @param {unknown} viewer @param {unknown} input */
  async lateUseAs(viewer, input) {
    return refusalAsData(() => lateUseAs(this, viewer, input));
  }

  /** Whether a viewer may read all these records now (insights), delegated to sharing.
   * @param {unknown} viewer @param {{owner:string, recordIds:readonly string[]}} input */
  async citedVisible(viewer, input) {
    return citedVisible(this, viewer, input);
  }
  /** What those records are, or null unless the viewer may read all of them now.
   * @param {unknown} viewer @param {{owner:string, recordIds:readonly string[]}} input */
  async citedSources(viewer, input) {
    return citedSources(this, viewer, input);
  }

  // ---------------------------------------------------------------- insights (docs/cloud/agents.md)

  /** Store this account's new insights; insights.js has checked their citations.
   * @param {string} accountId @param {Parameters<typeof saveInsights>[1]} insights @param {number} now */
  saveInsights(accountId, insights, now) {
    bindOwner(this.sql, accountId);
    this.ctx.storage.transactionSync(() => saveInsights(this.sql, insights, now));
  }
  /** @param {string} accountId @param {string} week @param {number} now */
  claimInsightRun(accountId, week, now) {
    bindOwner(this.sql, accountId);
    return this.ctx.storage.transactionSync(() => claimInsightRun(this.sql, week, now));
  }
  /** @param {string} accountId @param {string} week @param {boolean} finished @param {number} now */
  endInsightRun(accountId, week, finished, now) {
    bindOwner(this.sql, accountId);
    endInsightRun(this.sql, week, finished, now);
  }
  /** @param {string} accountId @param {string} month @param {number} limit */
  takeAsk(accountId, month, limit) {
    bindOwner(this.sql, accountId);
    return this.ctx.storage.transactionSync(() => takeAsk(this.sql, month, limit));
  }
  /** @param {string} accountId @param {string} month */
  asksUsed(accountId, month) {
    bindOwner(this.sql, accountId);
    return asksUsed(this.sql, month);
  }
  /** @param {string} accountId @param {string} month */
  returnAsk(accountId, month) {
    bindOwner(this.sql, accountId);
    returnAsk(this.sql, month);
  }
  /** @param {string} accountId */
  agentPermission(accountId) {
    bindOwner(this.sql, accountId);
    return agentPermission(this.sql);
  }
  /** @param {string} accountId @param {string} provider @param {string} version @param {number} now */
  giveAgentPermission(accountId, provider, version, now) {
    bindOwner(this.sql, accountId);
    giveAgentPermission(this.sql, provider, version, now);
  }
  /** @param {string} accountId @param {number} now */
  endAgentPermission(accountId, now) {
    bindOwner(this.sql, accountId);
    endAgentPermission(this.sql, now);
  }
  /** This account's own insights, not yet checked for visibility: only insights.js calls it.
   * @param {string} accountId */
  storedInsights(accountId) {
    bindOwner(this.sql, accountId);
    return storedInsights(this.sql);
  }

  /** Share management by a signed-in person, delegated to sharing. @param {unknown} actor @param {unknown} action */
  async manageShares(actor, action) {
    // This account is being deleted (destroyAccount): its shares went with it, so another
    // account's deletion reaching it at the same moment has nothing left to end.
    if (this.ctx.storage.kv.get('purge')) return { value: null };
    return refusalAsData(() => manageShares(this, actor, action));
  }
}
