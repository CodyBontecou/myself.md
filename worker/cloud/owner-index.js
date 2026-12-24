// The owner index (docs/cloud/read-api.md, "Owner index"): what CloudStore answers to the
// Read API. Only authoritative revisions are visible. Scans are ordered by id; `after` is
// exclusive and `next` is null at the end.
import {
  indexArtifact,
  recordIdentity,
  recordValue,
  recordValues,
} from '../../core/agent-data-records.js';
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
    /** @type {Map<string, {records: Map<string, import('../../core/agent-data-records.js').ParsedRecord>, value: (locator: any) => unknown}>|undefined} */
    this.files = undefined;
  }

  /** Drop deleted or replaced artifacts from the cache. @param {Iterable<string>} artifactIds */
  forget(artifactIds) {
    for (const id of artifactIds) {
      this.files?.delete(id);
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

  /**
   * A file parsed once for its records' fields and values (the parse ingest indexed it with).
   * The last few stay in memory, so a page of runs from one file parses it once.
   * @param {string} artifactId
   * @returns {Promise<{records: Map<string, import('../../core/agent-data-records.js').ParsedRecord>, value: (locator: any) => unknown}>}
   */
  async parsed(artifactId) {
    this.files ??= new Map();
    const cached = this.files.get(artifactId);
    if (cached) return cached;
    const revision = this.host.sql
      .exec(
        `SELECT artifact_schema, artifact_schema_version, owner_date, physical_format FROM revisions
         WHERE sha256 = ? AND authoritative = 1 ORDER BY seq LIMIT 1`,
        artifactId,
      )
      .toArray()[0];
    if (!revision) throw new Error('Artifact is not stored.');
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      await this.bytes(artifactId),
    );
    const parsed = indexArtifact(
      {
        artifact_schema: String(revision.artifact_schema),
        artifact_schema_version: Number(revision.artifact_schema_version),
        owner_date: String(revision.owner_date),
        physical_format: revision.physical_format === 'ndjson' ? 'ndjson' : 'json',
      },
      text,
    );
    /** @type {Map<string, import('../../core/agent-data-records.js').ParsedRecord>} */
    const records = new Map();
    for (const record of parsed?.records ?? []) records.set(locatorKey(record.locator), record);
    const file = { records, value: recordValues(text) };
    this.files.set(artifactId, file);
    for (const id of this.files.keys()) {
      if (this.files.size <= 4) break;
      this.files.delete(id);
    }
    return file;
  }

  /**
   * A run's samples from `from` to `to` (inclusive) as record rows, ids computed (condition 1)
   * or, for a run whose ids don't recompute, its stored id. Fails closed when the file doesn't
   * give back what the index says.
   * @param {SeriesRun} run @param {number} [from] @param {number} [to]
   * @returns {Promise<Array<IndexedRecord & {idx:number}>>}
   */
  async expand(run, from = runIndices(run).first, to = runIndices(run).last) {
    const file = await this.parsed(run.artifact_id);
    /** @type {Array<IndexedRecord & {idx:number}>} */
    const out = [];
    for (let idx = from; idx <= to; idx += 1) {
      /** @type {import('../../core/agent-data-records.js').RecordLocator} */
      const locator =
        run.idx_base === null
          ? JSON.parse(run.pointer)
          : { type: 'json_pointer', pointer: `${run.pointer}/${idx}` };
      const parsed = file.records.get(locatorKey(locator));
      const recordId =
        run.minting_artifact_id === null
          ? run.record_id
          : // oxlint-disable-next-line no-await-in-loop -- one digest per sample, in order
            await sha256Hex(recordIdentity(run.minting_artifact_id, locator, run.metric_ids));
      if (!parsed || !recordId) throw new Error('A series run does not resolve in its file.');
      out.push({
        record_id: recordId,
        artifact_id: run.artifact_id,
        app: run.app,
        metric_ids: run.metric_ids,
        source_id: run.source_id,
        detail_level: run.detail_level,
        owner_date: run.owner_date,
        start_time: parsed.start_time,
        end_time: parsed.end_time,
        capture_status: run.capture_status,
        artifact: {
          artifact_id: run.artifact_id,
          schema: run.schema,
          schema_version: run.schema_version,
        },
        locator,
        byte_length: parsed.byte_length,
        idx,
      });
    }
    return out;
  }

  /** A record's value, from its file parsed once. @param {IndexedRecord} record */
  async value(record) {
    const value = (await this.parsed(record.artifact_id)).value(record.locator);
    if (value === undefined) throw new Error('Record locator does not resolve.');
    return value;
  }

  /** @param {string} artifactId @param {number} offset @param {number} maxBytes */
  async chunk(artifactId, offset, maxBytes) {
    const bytes = await this.bytes(artifactId);
    return bytes.slice(offset, offset + maxBytes);
  }
}

// ---------------------------------------------------------------- per-series index (read half)
// docs/cloud/series-index.md. Runs are read in (owner_date, series_id) order with undated runs
// last; a position is the last sample handed out, `{date, series, idx}`. A run's samples are
// expanded from its file only when a page returns them or a time filter cuts the run.

/** @typedef {import('./read.js').SeriesRun} SeriesRun */
/** @typedef {import('./read.js').SeriesPosition} SeriesPosition */
/** @typedef {import('./read.js').SeriesHint} SeriesHint */

/** A run is visible while some revision of its file is authoritative. */
const runVisible =
  'EXISTS (SELECT 1 FROM revisions v WHERE v.sha256 = s.artifact_id AND v.authoritative = 1)';

/** @param {Record<string, SqlStorageValue>} row @returns {SeriesRun} */
function runOf(row) {
  return {
    series_id: Number(row.series_id),
    artifact_id: String(row.artifact_id),
    minting_artifact_id: row.minting_artifact_id === null ? null : String(row.minting_artifact_id),
    record_id: row.record_id === null || row.record_id === undefined ? null : String(row.record_id),
    app: String(row.app),
    metric_ids: JSON.parse(String(row.metric_ids)),
    source_id: String(row.source_id),
    schema: String(row.schema),
    schema_version: row.schema_version === null ? null : Number(row.schema_version),
    detail_level: row.detail_level === 'lossless' ? 'lossless' : 'common',
    capture_status: String(row.capture_status),
    owner_date: row.owner_date === null ? null : String(row.owner_date),
    pointer: String(row.pointer),
    idx_base: row.idx_base === null ? null : Number(row.idx_base),
    count: Number(row.count),
    first_start: row.first_start === null ? null : String(row.first_start),
    last_end: row.last_end === null ? null : String(row.last_end),
    byte_length: Number(row.byte_length),
  };
}

/** The first and last sample index of a run (a run of one is index 0). @param {SeriesRun} run */
function runIndices(run) {
  const first = run.idx_base ?? 0;
  return { first, last: first + run.count - 1 };
}

/**
 * Up to `limit` visible runs after `after` (the run holding `after` included, so the caller can
 * resume inside it), and whether more may follow.
 * @param {SqlStorage} sql @param {SeriesHint} hint @param {SeriesPosition|null} after @param {number} limit
 * @returns {{runs: SeriesRun[], more: boolean}}
 */
export function scanSeries(sql, hint, after, limit) {
  /** @type {string[]} */
  const clauses = [runVisible];
  /** @type {SqlStorageValue[]} */
  const values = [];
  if (hint.detailLevel) {
    clauses.push('s.detail_level = ?');
    values.push(hint.detailLevel);
  }
  /** @type {SeriesRun[]} */
  const runs = [];
  if (after === null || after.date !== null) {
    const dated = ['s.owner_date IS NOT NULL', ...clauses];
    const datedValues = [...values];
    if (hint.from) {
      dated.push('s.owner_date >= ?');
      datedValues.push(hint.from);
    }
    if (hint.to) {
      dated.push('s.owner_date <= ?');
      datedValues.push(hint.to);
    }
    if (after) {
      dated.push('(s.owner_date > ? OR (s.owner_date = ? AND s.series_id >= ?))');
      datedValues.push(after.date, after.date, after.series);
    }
    for (const row of sql
      .exec(
        `SELECT s.* FROM series s WHERE ${dated.join(' AND ')} ORDER BY s.owner_date, s.series_id LIMIT ?`,
        ...datedValues,
        limit + 1,
      )
      .toArray())
      runs.push(runOf(row));
    if (runs.length > limit) return { runs: runs.slice(0, limit), more: true };
  }
  if (hint.undated === false) return { runs, more: false };
  const undated = ['s.owner_date IS NULL', ...clauses];
  const undatedValues = [...values];
  if (after && after.date === null) {
    undated.push('s.series_id >= ?');
    undatedValues.push(after.series);
  }
  const room = limit - runs.length;
  for (const row of sql
    .exec(
      `SELECT s.* FROM series s WHERE ${undated.join(' AND ')} ORDER BY s.series_id LIMIT ?`,
      ...undatedValues,
      room + 1,
    )
    .toArray())
    runs.push(runOf(row));
  return runs.length > limit ? { runs: runs.slice(0, limit), more: true } : { runs, more: false };
}

/** The visible runs of one file, in run order. @param {SqlStorage} sql @param {string} artifactId */
export function runsOfArtifact(sql, artifactId) {
  return sql
    .exec(
      `SELECT s.* FROM series s WHERE s.artifact_id = ? AND ${runVisible} ORDER BY s.series_id`,
      artifactId,
    )
    .toArray()
    .map(runOf);
}

/**
 * Where a record id lives, if it exists and is visible: its run and index (condition 2).
 * @param {SqlStorage} sql @param {string} recordId @returns {{run:SeriesRun, idx:number}|null}
 */
export function locate(sql, recordId) {
  const row = sql
    .exec(
      `SELECT s.*, l.idx AS lookup_idx FROM record_lookup l JOIN series s ON s.series_id = l.series_id
       WHERE l.record_id = ? AND ${runVisible}`,
      recordId,
    )
    .toArray()[0];
  return row ? { run: runOf(row), idx: Number(row.lookup_idx) } : null;
}

/** Which of these ids exist and are visible: one query per 100 ids. @param {SqlStorage} sql @param {readonly string[]} recordIds */
export function existingIds(sql, recordIds) {
  /** @type {Set<string>} */
  const found = new Set();
  for (let index = 0; index < recordIds.length; index += 100) {
    const batch = recordIds.slice(index, index + 100);
    for (const row of sql.exec(
      `SELECT l.record_id FROM record_lookup l JOIN series s ON s.series_id = l.series_id
       WHERE l.record_id IN (${batch.map(() => '?').join(',')}) AND ${runVisible}`,
      ...batch,
    ))
      found.add(String(row.record_id));
  }
  return found;
}

/** A locator as one string key. @param {{type:string, pointer?:string, line?:number}} locator */
function locatorKey(locator) {
  return locator.type === 'json_pointer' ? `p${locator.pointer}` : `l${locator.line}`;
}

/** @param {string} text */
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
