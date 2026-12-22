// The owner index (docs/cloud/read-api.md, "Owner index"): what CloudStore answers to the
// Read API. Only authoritative revisions are visible. Scans are ordered by id; `after` is
// exclusive and `next` is null at the end.
import { recordValue } from '../../core/agent-data-records.js';
import { decryptArtifact, unwrapDataKey } from './crypto.js';

/** @typedef {import('./read.js').IndexedRecord} IndexedRecord */
/** @typedef {import('./read.js').IndexedArtifact} IndexedArtifact */
/** @typedef {import('../../core/data-share.js').RecordRequest} RecordRequest */
/** A record as the Worker sends it for staging: parsed fields plus its id.
 * @typedef {import('../../core/agent-data-records.js').ParsedRecord & {record_id:string}} StagedRecord */

/** A record row is visible while some revision of its blob is authoritative. */
const visible =
  'EXISTS (SELECT 1 FROM revisions v WHERE v.sha256 = r.artifact_id AND v.authoritative = 1)';

/** @param {Record<string, SqlStorageValue>} row @returns {IndexedRecord} */
function recordOf(row) {
  return {
    record_id: String(row.record_id),
    artifact_id: String(row.artifact_id),
    app: String(row.app),
    metric_ids: JSON.parse(String(row.metric_ids)),
    source_id: String(row.source_id),
    detail_level: row.detail_level === 'lossless' ? 'lossless' : 'common',
    owner_date: row.owner_date === null ? null : String(row.owner_date),
    start_time: row.start_time === null ? null : String(row.start_time),
    end_time: row.end_time === null ? null : String(row.end_time),
    capture_status: String(row.capture_status),
    artifact: {
      artifact_id: String(row.artifact_id),
      schema: String(row.schema),
      schema_version: row.schema_version === null ? null : Number(row.schema_version),
    },
    locator: JSON.parse(String(row.locator)),
    byte_length: Number(row.byte_length),
  };
}

/** Narrowing hints from the request: dates and detail level. readAs re-applies the full filter.
 * @param {RecordRequest|null} filter */
function hints(filter) {
  /** @type {string[]} */
  const clauses = [];
  /** @type {SqlStorageValue[]} */
  const values = [];
  if (filter?.dates.kind === 'exact') {
    clauses.push('r.owner_date BETWEEN ? AND ?');
    values.push(filter.dates.start, filter.dates.end);
  }
  if (filter) {
    clauses.push('r.detail_level = ?');
    values.push(filter.detailLevel);
  }
  return { clauses, values };
}

/** @param {SqlStorage} sql @param {RecordRequest|null} filter @param {string|null} after @param {number} limit */
export function scanRecords(sql, filter, after, limit) {
  const { clauses, values } = hints(filter);
  const rows = sql
    .exec(
      `SELECT r.* FROM records r WHERE ${visible} AND r.record_id > ? ${clauses.map((c) => `AND ${c}`).join(' ')}
       ORDER BY r.record_id LIMIT ?`,
      after ?? '',
      ...values,
      limit + 1,
    )
    .toArray();
  const page = rows.slice(0, limit).map(recordOf);
  return { records: page, next: rows.length > limit ? (page.at(-1)?.record_id ?? null) : null };
}

/** @param {SqlStorage} sql @param {string} recordId */
export function getRecord(sql, recordId) {
  const row = sql
    .exec(`SELECT r.* FROM records r WHERE r.record_id = ? AND ${visible}`, recordId)
    .toArray()[0];
  return row ? recordOf(row) : null;
}

/** @param {SqlStorage} sql @param {string} artifactId */
export function recordsOfArtifact(sql, artifactId) {
  return sql
    .exec(
      `SELECT r.* FROM records r WHERE r.artifact_id = ? AND ${visible} ORDER BY r.record_id`,
      artifactId,
    )
    .toArray()
    .map(recordOf);
}

/** @param {SqlStorage} sql @param {readonly string[]} recordIds */
export function existing(sql, recordIds) {
  /** @type {Set<string>} */
  const found = new Set();
  for (let index = 0; index < recordIds.length; index += 100) {
    const batch = recordIds.slice(index, index + 100);
    for (const row of sql.exec(
      `SELECT r.record_id FROM records r WHERE r.record_id IN (${batch.map(() => '?').join(',')}) AND ${visible}`,
      ...batch,
    ))
      found.add(String(row.record_id));
  }
  return found;
}

/** One row per authoritative blob, described by its earliest authoritative revision. */
const artifactRows = `
  SELECT b.sha256 artifact_id, b.byte_count, v.artifact_kind kind, v.artifact_schema schema,
    v.artifact_schema_version schema_version, v.owner_date, v.completeness, v.media_type,
    v.physical_format, v.connection_id, c.app, c.device_name
  FROM blobs b
  JOIN revisions v ON v.seq = (SELECT MIN(seq) FROM revisions WHERE sha256 = b.sha256 AND authoritative = 1)
  JOIN connections c ON c.id = v.connection_id`;

/** @param {Record<string, SqlStorageValue>} row @returns {IndexedArtifact} */
function artifactOf(row) {
  return {
    artifact_id: String(row.artifact_id),
    app: String(row.app),
    kind: String(row.kind),
    schema: String(row.schema),
    schema_version: row.schema_version === null ? null : Number(row.schema_version),
    owner_date: String(row.owner_date),
    byte_count: Number(row.byte_count),
    completeness: String(row.completeness),
    media_type: String(row.media_type),
    physical_format: row.physical_format === 'ndjson' ? 'ndjson' : 'json',
    connection_id: String(row.connection_id),
    device_name: String(row.device_name),
  };
}

/** @param {SqlStorage} sql @param {string|null} after @param {number} limit */
export function scanArtifacts(sql, after, limit) {
  const rows = sql
    .exec(`${artifactRows} WHERE b.sha256 > ? ORDER BY b.sha256 LIMIT ?`, after ?? '', limit + 1)
    .toArray();
  const page = rows.slice(0, limit).map(artifactOf);
  return { artifacts: page, next: rows.length > limit ? (page.at(-1)?.artifact_id ?? null) : null };
}

/** @param {SqlStorage} sql @param {string} artifactId */
export function getArtifact(sql, artifactId) {
  const row = sql.exec(`${artifactRows} WHERE b.sha256 = ?`, artifactId).toArray()[0];
  return row ? artifactOf(row) : null;
}

/** Coverage per metric × source × detail level over authoritative artifacts.
 * @param {SqlStorage} sql */
export function coverage(sql) {
  return sql
    .exec(
      `SELECT m.metric_id, m.source_id, m.detail_level, MIN(m.app) app, MIN(m.first_date) first_date,
         MAX(m.last_date) last_date, SUM(m.records) records
       FROM artifact_metrics m
       WHERE EXISTS (SELECT 1 FROM revisions v WHERE v.sha256 = m.artifact_id AND v.authoritative = 1)
       GROUP BY m.metric_id, m.source_id, m.detail_level
       ORDER BY m.metric_id, m.source_id, m.detail_level`,
    )
    .toArray()
    .map((row) => ({
      metric_id: String(row.metric_id),
      source_id: String(row.source_id),
      detail_level: String(row.detail_level),
      app: String(row.app),
      first_date: row.first_date === null ? null : String(row.first_date),
      last_date: row.last_date === null ? null : String(row.last_date),
      records: Number(row.records),
    }));
}

/**
 * Decrypted artifact bytes, verified against the artifact id. Keeps the most recent artifacts
 * in memory so paging through one artifact's records doesn't fetch it again.
 */
export class ArtifactReader {
  /** @param {{env:Env, sql:SqlStorage}} host */
  constructor(host) {
    this.host = host;
    /** @type {Map<string, Uint8Array>} */
    this.cache = new Map();
    this.cacheBytes = 0;
  }

  /** Drop deleted or replaced artifacts from the cache. @param {Iterable<string>} artifactIds */
  forget(artifactIds) {
    for (const id of artifactIds) {
      const bytes = this.cache.get(id);
      if (!bytes) continue;
      this.cache.delete(id);
      this.cacheBytes -= bytes.length;
    }
  }

  /** @param {string} artifactId @returns {Promise<Uint8Array>} */
  async bytes(artifactId) {
    const cached = this.cache.get(artifactId);
    if (cached) {
      this.cache.delete(artifactId);
      this.cache.set(artifactId, cached);
      return cached;
    }
    const { sql, env } = this.host;
    const blob = sql.exec('SELECT r2_key FROM blobs WHERE sha256 = ?', artifactId).toArray()[0];
    const meta = Object.fromEntries(
      sql
        .exec("SELECT key, value FROM meta WHERE key IN ('wrapped_key','account_id','region')")
        .toArray()
        .map((row) => [String(row.key), String(row.value)]),
    );
    if (!blob || !meta.wrapped_key || !meta.account_id) throw new Error('Artifact is not stored.');
    const bucket = meta.region === 'eu' ? env.CLOUD_EU : env.CLOUD_US;
    const object = await bucket.get(String(blob.r2_key));
    if (!object) throw new Error('Artifact object is missing.');
    const key = await unwrapDataKey(
      env.CLOUD_MASTER_KEY,
      meta.account_id,
      Uint8Array.from(atob(meta.wrapped_key), (char) => char.charCodeAt(0)),
    );
    const plain = await decryptArtifact(
      key,
      meta.account_id,
      artifactId,
      new Uint8Array(await object.arrayBuffer()),
    );
    this.cache.set(artifactId, plain);
    this.cacheBytes += plain.length;
    for (const [id, bytes] of this.cache) {
      if (this.cacheBytes <= 16 * 1024 * 1024 || id === artifactId) break;
      this.cache.delete(id);
      this.cacheBytes -= bytes.length;
    }
    return plain;
  }

  /** @param {string} recordId */
  async readValue(recordId) {
    const row = this.host.sql
      .exec('SELECT artifact_id, locator FROM records WHERE record_id = ?', recordId)
      .toArray()[0];
    if (!row) throw new Error('Record is not indexed.');
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      await this.bytes(String(row.artifact_id)),
    );
    const value = recordValue(text, JSON.parse(String(row.locator)));
    if (value === undefined) throw new Error('Record locator does not resolve.');
    return value;
  }

  /** @param {string} artifactId @param {number} offset @param {number} maxBytes */
  async chunk(artifactId, offset, maxBytes) {
    const bytes = await this.bytes(artifactId);
    return bytes.slice(offset, offset + maxBytes);
  }
}
