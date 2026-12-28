// The owner index (docs/cloud/read-api.md, "Owner index"): what CloudStore answers to the
// Read API. Only authoritative revisions are visible. Scans are ordered by id; `after` is
// exclusive and `next` is null at the end.
import { indexArtifact, recordIdentity, recordValues } from '../../core/agent-data-records.js';
import { decryptArtifact, openRecordValue, unwrapDataKey } from './crypto.js';
import { fileHidden, metricHidden, runHidden } from './delete-jobs.js';

/** @typedef {import('./read.js').IndexedRecord} IndexedRecord */
/** @typedef {import('./read.js').IndexedArtifact} IndexedArtifact */
/** A record as the Worker sends it for staging: parsed fields plus its id.
 * A run of one may carry its value sealed (crypto.js sealRecordValue, series-index.js).
 * @typedef {import('../../core/agent-data-records.js').ParsedRecord & {record_id:string, sealed?:Uint8Array}} StagedRecord */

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
    .exec(
      `${artifactRows} WHERE b.sha256 > ? AND NOT ${fileHidden('b.sha256')} ORDER BY b.sha256 LIMIT ?`,
      after ?? '',
      limit + 1,
    )
    .toArray();
  const page = rows.slice(0, limit).map(artifactOf);
  return { artifacts: page, next: rows.length > limit ? (page.at(-1)?.artifact_id ?? null) : null };
}

/** @param {SqlStorage} sql @param {string} artifactId */
export function getArtifact(sql, artifactId) {
  const row = sql
    .exec(`${artifactRows} WHERE b.sha256 = ? AND NOT ${fileHidden('b.sha256')}`, artifactId)
    .toArray()[0];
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
         AND NOT ${metricHidden} AND NOT ${fileHidden('m.artifact_id', true)}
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
    /** Values of records expanded from sealed values, for `value` (no file read). */
    /** @type {WeakMap<object, unknown>} */
    this.sealedValues = new WeakMap();
    /** Running totals, for timing logs (read.js Timing). */
    this.stats = { files: 0, file_bytes: 0, fetch_ms: 0, decrypt_ms: 0, parse_ms: 0, sealed: 0 };
    /** @type {{wrapped:string, key:ReturnType<typeof unwrapDataKey>}|undefined} */
    this.heldKey = undefined;
  }

  /** The account's data key, unwrapped once while its wrapped form stays the same (a store that
   * was emptied and used again has a new one). */
  async dataKey() {
    const meta = Object.fromEntries(
      this.host.sql
        .exec("SELECT key, value FROM meta WHERE key IN ('wrapped_key','account_id')")
        .toArray()
        .map((row) => [String(row.key), String(row.value)]),
    );
    if (!meta.wrapped_key || !meta.account_id) throw new Error('Artifact is not stored.');
    const wrapped = `${meta.account_id}\n${meta.wrapped_key}`;
    if (this.heldKey?.wrapped !== wrapped) {
      const key = unwrapDataKey(
        this.host.env.CLOUD_MASTER_KEY,
        meta.account_id,
        Uint8Array.from(atob(meta.wrapped_key), (char) => char.charCodeAt(0)),
      );
      this.heldKey = { wrapped, key };
      // A failure isn't kept: the next read tries again.
      key.catch(() => {
        if (this.heldKey?.key === key) this.heldKey = undefined;
      });
    }
    return { key: await this.heldKey.key, accountId: meta.account_id };
  }

  /**
   * A run of one from its sealed value, without its file: the same row `expand` gives, or null
   * when the run has no sealed value or it doesn't open (the caller reads the file instead).
   * @param {SeriesRun} run
   * @returns {Promise<(IndexedRecord & {idx:number})|null>}
   */
  async fromSealed(run) {
    if (run.idx_base !== null || !run.sealed) return null;
    const recordId =
      run.minting_artifact_id === null
        ? run.record_id
        : await sha256Hex(
            recordIdentity(run.minting_artifact_id, JSON.parse(run.pointer), run.metric_ids),
          );
    if (!recordId) return null;
    /** @type {{v:unknown, s:string|null, e:string|null}} */
    let held;
    try {
      const { key, accountId } = await this.dataKey();
      held = JSON.parse(
        new TextDecoder().decode(
          await openRecordValue(key, accountId, run.artifact_id, run.pointer, run.sealed),
        ),
      );
    } catch {
      return null;
    }
    if (!held || typeof held !== 'object' || !('v' in held)) return null;
    const record = {
      record_id: recordId,
      artifact_id: run.artifact_id,
      app: run.app,
      metric_ids: run.metric_ids,
      source_id: run.source_id,
      detail_level: run.detail_level,
      owner_date: run.owner_date,
      start_time: held.s ?? null,
      end_time: held.e ?? null,
      capture_status: run.capture_status,
      artifact: {
        artifact_id: run.artifact_id,
        schema: run.schema,
        schema_version: run.schema_version,
      },
      locator: JSON.parse(run.pointer),
      byte_length: run.byte_length,
      idx: 0,
    };
    this.sealedValues.set(record, held.v);
    this.stats.sealed += 1;
    return record;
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
    const plain = await this.fetchPlain(artifactId);
    this.cache.set(artifactId, plain);
    this.cacheBytes += plain.length;
    for (const [id, bytes] of this.cache) {
      if (this.cacheBytes <= 16 * 1024 * 1024 || id === artifactId) break;
      this.cache.delete(id);
      this.cacheBytes -= bytes.length;
    }
    return plain;
  }

  /** A file's decrypted bytes, fetched and not kept. @param {string} artifactId @returns {Promise<Uint8Array>} */
  async fetchPlain(artifactId) {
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
    let started = performance.now();
    const object = await bucket.get(String(blob.r2_key));
    if (!object) throw new Error('Artifact object is missing.');
    const sealed = new Uint8Array(await object.arrayBuffer());
    this.stats.fetch_ms += performance.now() - started;
    started = performance.now();
    const { key } = await this.dataKey();
    const plain = await decryptArtifact(key, meta.account_id, artifactId, sealed);
    this.stats.decrypt_ms += performance.now() - started;
    this.stats.files += 1;
    this.stats.file_bytes += plain.length;
    return plain;
  }

  /** The revision fields a file is indexed with (any revision of these bytes: they share a
   * schema). @param {string} artifactId */
  revisionOf(artifactId) {
    const revision = this.host.sql
      .exec(
        `SELECT artifact_schema, artifact_schema_version, owner_date, physical_format FROM revisions
         WHERE sha256 = ? ORDER BY authoritative DESC, seq LIMIT 1`,
        artifactId,
      )
      .toArray()[0];
    if (!revision) throw new Error('Artifact is not stored.');
    return {
      artifact_schema: String(revision.artifact_schema),
      artifact_schema_version: Number(revision.artifact_schema_version),
      owner_date: String(revision.owner_date),
      physical_format: /** @type {'json'|'ndjson'} */ (
        revision.physical_format === 'ndjson' ? 'ndjson' : 'json'
      ),
    };
  }

  /**
   * What the backfill seals for some runs of one of a file: for each pointer, the `{v, s, e}`
   * JSON a read of the file gives (as `parsed` + `value`), or nothing. The file is fetched and
   * parsed without being kept (no cache), and only these small strings outlive the call, so a
   * large file isn't held in memory while the store writes (the 2026-12-28 backfill step that
   * threw from SqlStorage.exec held a 33 MB file's bytes, text and parse tree).
   * @param {string} artifactId @param {readonly string[]} pointers @param {number} limit
   * @returns {Promise<Map<string, string>>}
   */
  async valuesForSeal(artifactId, pointers, limit) {
    const revision = this.revisionOf(artifactId);
    const plain = this.cache.get(artifactId) ?? (await this.fetchPlain(artifactId));
    return sealInputs(revision, plain, pointers, limit);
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
    // Any revision of these bytes; whether a run is visible is the caller's question
    // (runVisible). Deletes and redactions read history too.
    const revision = this.revisionOf(artifactId);
    const bytes = await this.bytes(artifactId);
    const started = performance.now();
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const parsed = indexArtifact(revision, text);
    /** @type {Map<string, import('../../core/agent-data-records.js').ParsedRecord>} */
    const records = new Map();
    for (const record of parsed?.records ?? []) records.set(locatorKey(record.locator), record);
    const values = recordValues(text);
    const file = {
      records,
      /** @param {any} locator */
      value: (locator) => {
        const at = performance.now();
        const value = values(locator);
        this.stats.parse_ms += performance.now() - at;
        return value;
      },
    };
    this.stats.parse_ms += performance.now() - started;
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
   * @param {Awaited<ReturnType<ArtifactReader['parsed']>>} [parsedFile] the run's file, already
   *   parsed (a redaction expands every run of one file; the shared cache keeps only a few)
   * @returns {Promise<Array<IndexedRecord & {idx:number}>>}
   */
  async expand(run, from = runIndices(run).first, to = runIndices(run).last, parsedFile) {
    // A run of one with its value sealed needs no file. Deletes and redactions pass the file they
    // read and are checked against it, as before.
    if (!parsedFile && from <= to) {
      const held = await this.fromSealed(run);
      if (held) return [held];
    }
    const file = parsedFile ?? (await this.parsed(run.artifact_id));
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
    if (this.sealedValues.has(record)) return this.sealedValues.get(record);
    const value = (await this.parsed(record.artifact_id)).value(record.locator);
    if (value === undefined) throw new Error('Record locator does not resolve.');
    return value;
  }

  /** A file's raw bytes for a reader: refused (as not stored) while an unfinished delete selects
   * anything in it, until the delete has redacted or removed it.
   * @param {string} artifactId @param {number} offset @param {number} maxBytes */
  async chunk(artifactId, offset, maxBytes) {
    if (
      this.host.sql
        .exec(`SELECT 1 FROM blobs b WHERE b.sha256 = ? AND ${fileHidden('b.sha256')}`, artifactId)
        .toArray().length
    )
      throw new Error('Artifact is not stored.');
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

/** A run is visible while some revision of its file is authoritative and no unfinished delete
 * selects it (delete-jobs.js). */
const runVisible = `EXISTS (SELECT 1 FROM revisions v WHERE v.sha256 = s.artifact_id AND v.authoritative = 1)
  AND NOT ${runHidden}`;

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
    sealed:
      row.sealed === null || row.sealed === undefined
        ? null
        : new Uint8Array(/** @type {ArrayBuffer} */ (row.sealed)),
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

/** The visible single values of these metric ids by date, oldest first (explorer-store.js).
 * @param {SqlStorage} sql @param {readonly string[]} metricIds @param {string} start @param {string} end */
export function dailyRuns(sql, metricIds, start, end) {
  return sql
    .exec(
      `SELECT s.* FROM series s WHERE s.owner_date BETWEEN ? AND ? AND s.detail_level = 'common'
         AND s.idx_base IS NULL AND s.metric_ids IN (SELECT value FROM json_each(?)) AND ${runVisible}
       ORDER BY s.owner_date, s.series_id`,
      start,
      end,
      JSON.stringify(metricIds.map((id) => JSON.stringify([id]))),
    )
    .toArray()
    .map(runOf);
}

/** Every run of one file, visible or not (deletes cover history), in run order.
 * @param {SqlStorage} sql @param {string} artifactId */
export function allRunsOfArtifact(sql, artifactId) {
  return sql
    .exec('SELECT s.* FROM series s WHERE s.artifact_id = ? ORDER BY s.series_id', artifactId)
    .toArray()
    .map(runOf);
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

// ---------------------------------------------------------------- sealed values (backfill)
// docs/cloud/series-index.md, "Sealed values". Runs stored before sealed values keep `sealed` NULL
// and are read from their files until this fills them in, file by file in artifact id order.

/** Candidate runs: runs of one whose value may be sealed and isn't yet. */
const unsealed = 'idx_base IS NULL AND sealed IS NULL AND byte_length <= ?';

/** Whether the store still has runs to seal (meta `series_values_backfill`, the last file done).
 * @param {SqlStorage} sql */
export function seriesValuesPending(sql) {
  return sql.exec("SELECT 1 FROM meta WHERE key='series_values_backfill'").toArray().length > 0;
}

/**
 * What the backfill would do, from the index alone (no file read): files and runs left, and the
 * stored bytes it would fetch. Counts only. @param {SqlStorage} sql @param {number} limit
 */
export function seriesValuesPlan(sql, limit) {
  const after = String(
    sql.exec("SELECT value FROM meta WHERE key='series_values_backfill'").toArray()[0]?.value ?? '',
  );
  const row = sql
    .exec(
      `SELECT COUNT(*) runs, COUNT(DISTINCT artifact_id) files,
         (SELECT coalesce(SUM(b.byte_count), 0) FROM blobs b WHERE b.sha256 IN
           (SELECT artifact_id FROM series WHERE artifact_id > ? AND ${unsealed})) bytes
       FROM series WHERE artifact_id > ? AND ${unsealed}`,
      after,
      limit,
      after,
      limit,
    )
    .one();
  return { files: Number(row.files), runs: Number(row.runs), bytes: Number(row.bytes) };
}

/**
 * Seal the values of a few files' runs of one, until `budgetMs` has passed (at least one file).
 * Each file is read and parsed as a read would (ArtifactReader.parsed), so a sealed value is what
 * the file read gives. A run deleted or redacted meanwhile matches no row and is left alone. A
 * file that can't be read is skipped: its runs stay NULL and are read from the file.
 * @param {SqlStorage} sql @param {ArtifactReader} reader
 * @param {(locator:string, artifactId:string, bytes:Uint8Array) => Promise<Uint8Array>} seal
 * A file whose step never finished (the store was reset reading it, e.g. out of memory) is
 * skipped the next time, so one file can't stop the backfill: meta `series_values_try` names the
 * file being read, made durable (`flush`) before the read.
 * @param {number} limit see series-index.js sealedValueLimit
 * @param {number} [budgetMs]
 * @param {() => Promise<unknown>} [flush] waits until the marker is stored
 * @returns {Promise<{files:number, sealed:number, skipped:number, pending:boolean}>}
 */
/**
 * The `{v, s, e}` JSON for each wanted pointer, from a file's bytes, parsed as a read parses them
 * (indexArtifact for the record, recordValues for its value). Synchronous: the bytes' text and
 * parse trees die when it returns. @param {Parameters<typeof indexArtifact>[0]} revision
 * @param {Uint8Array} plain @param {readonly string[]} pointers @param {number} limit
 * @returns {Map<string, string>}
 */
function sealInputs(revision, plain, pointers, limit) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain);
  const wanted = new Map(pointers.map((pointer) => [locatorKey(JSON.parse(pointer)), pointer]));
  /** @type {Map<string, import('../../core/agent-data-records.js').ParsedRecord>} */
  const records = new Map();
  for (const record of indexArtifact(revision, text)?.records ?? []) {
    const key = locatorKey(record.locator);
    if (wanted.has(key)) records.set(key, record);
  }
  const values = recordValues(text);
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const [key, pointer] of wanted) {
    const record = records.get(key);
    if (!record || record.byte_length > limit) continue;
    const value = values(JSON.parse(pointer));
    if (value === undefined) continue;
    out.set(pointer, JSON.stringify({ v: value, s: record.start_time, e: record.end_time }));
  }
  return out;
}

/** @typedef {(locator:string, artifactId:string, bytes:Uint8Array) => Promise<Uint8Array>} Sealer */

/**
 * Seal one file's unsealed runs of one. A run deleted or redacted meanwhile matches no row and is
 * left alone. Throws when the file can't be read or a write fails; the caller records it.
 * @param {SqlStorage} sql @param {ArtifactReader} reader @param {Sealer} seal
 * @param {number} limit @param {string} artifactId
 * @returns {Promise<{runs:number, sealed:number}>}
 */
async function sealFile(sql, reader, seal, limit, artifactId) {
  const runs = sql
    .exec(
      `SELECT series_id, pointer FROM series WHERE artifact_id = ? AND ${unsealed}`,
      artifactId,
      limit,
    )
    .toArray()
    .map((row) => ({ id: Number(row.series_id), pointer: String(row.pointer) }));
  if (!runs.length) return { runs: 0, sealed: 0 };
  const inputs = await reader.valuesForSeal(
    artifactId,
    runs.map((run) => run.pointer),
    limit,
  );
  /** @type {Array<{id:number, pointer:string, sealed:Uint8Array}>} */
  const rows = [];
  for (const run of runs) {
    const json = inputs.get(run.pointer);
    if (json === undefined) continue;
    // oxlint-disable-next-line no-await-in-loop -- small, in order
    const sealed = await seal(run.pointer, artifactId, new TextEncoder().encode(json));
    rows.push({ ...run, sealed });
  }
  let sealed = 0;
  for (const row of rows)
    sealed += sql
      .exec(
        `UPDATE series SET sealed = ? WHERE series_id = ? AND artifact_id = ? AND pointer = ?
           AND idx_base IS NULL AND sealed IS NULL RETURNING 1`,
        row.sealed,
        row.id,
        artifactId,
        row.pointer,
      )
      .toArray().length;
  return { runs: runs.length, sealed };
}

/** The files the backfill couldn't seal (meta `series_values_failed`), for a retry.
 * @param {SqlStorage} sql @returns {string[]} */
function seriesValuesFailed(sql) {
  const row = sql.exec("SELECT value FROM meta WHERE key='series_values_failed'").toArray()[0];
  try {
    const list = row ? JSON.parse(String(row.value)) : [];
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}
/** @param {SqlStorage} sql @param {string} artifactId @param {boolean} failed */
function markFailed(sql, artifactId, failed) {
  const list = seriesValuesFailed(sql).filter((id) => id !== artifactId);
  if (failed) list.push(artifactId);
  if (list.length)
    sql.exec(
      "INSERT OR REPLACE INTO meta(key, value) VALUES('series_values_failed', ?)",
      JSON.stringify(list.slice(-100)),
    );
  else sql.exec("DELETE FROM meta WHERE key='series_values_failed'");
}
/** An error as a short, value-free line: its name and the start of its message. @param {unknown} error */
const errorLine = (error) =>
  `${/** @type {Error} */ (error)?.name ?? 'Error'}: ${String(/** @type {Error} */ (error)?.message ?? error).slice(0, 200)}`;

/**
 * Where the sealed values stand, from the index alone (no file read), for the `dry` log: files
 * and runs of one still unsealed, the files a step couldn't seal, and the first few unsealed
 * files by id with their day, runs and stored size. Ids and counts only.
 * @param {SqlStorage} sql @param {number} limit
 */
export function seriesValuesState(sql, limit) {
  const files = sql
    .exec(
      `SELECT s.artifact_id, MIN(s.owner_date) owner_date, COUNT(*) runs,
         (SELECT b.byte_count FROM blobs b WHERE b.sha256 = s.artifact_id) byte_count,
         (SELECT COUNT(*) FROM series t WHERE t.artifact_id = s.artifact_id AND t.sealed IS NOT NULL) sealed
       FROM series s WHERE s.idx_base IS NULL AND s.sealed IS NULL AND s.byte_length <= ?
       GROUP BY s.artifact_id ORDER BY s.artifact_id`,
      limit,
    )
    .toArray();
  return {
    unsealed_files: files.length,
    unsealed_runs: files.reduce((sum, row) => sum + Number(row.runs), 0),
    failed: seriesValuesFailed(sql),
    retried:
      sql.exec("SELECT value FROM meta WHERE key='series_values_retried'").toArray()[0]?.value ??
      null,
    files: files.slice(0, 10).map((row) => ({
      artifact_id: String(row.artifact_id),
      owner_date: row.owner_date === null ? null : String(row.owner_date),
      unsealed_runs: Number(row.runs),
      sealed_runs: Number(row.sealed),
      byte_count: row.byte_count === null ? null : Number(row.byte_count),
    })),
  };
}

/**
 * Seal the values of a few files' runs of one, until `budgetMs` has passed (at least one file).
 * Each file is read and parsed as a read would (`valuesForSeal`), so a sealed value is what the
 * file read gives. A file that can't be read or written is recorded (`series_values_failed`),
 * logged by the caller and skipped: its runs stay NULL and are read from the file. A file whose
 * step never finished (the store was reset reading it, e.g. out of memory) is skipped the next
 * time the same way: meta `series_values_try` names the file being read, made durable (`flush`)
 * before the read.
 * @param {SqlStorage} sql @param {ArtifactReader} reader @param {Sealer} seal
 * @param {number} limit see series-index.js sealedValueLimit
 * @param {number} [budgetMs]
 * @param {() => Promise<unknown>} [flush] waits until the marker is stored
 * @returns {Promise<{files:number, sealed:number, skipped:number, pending:boolean, errors:string[]}>}
 */
export async function backfillSeriesValues(
  sql,
  reader,
  seal,
  limit,
  budgetMs = 2000,
  flush = async () => {},
) {
  const deadline = performance.now() + budgetMs;
  let files = 0;
  let skipped = 0;
  let sealedCount = 0;
  /** @type {string[]} */
  const errors = [];
  for (;;) {
    const cursor = sql
      .exec("SELECT value FROM meta WHERE key='series_values_backfill'")
      .toArray()[0];
    if (!cursor) return { files, sealed: sealedCount, skipped, pending: false, errors };
    const next = sql
      .exec(
        `SELECT artifact_id FROM series WHERE artifact_id > ? AND ${unsealed} ORDER BY artifact_id LIMIT 1`,
        String(cursor.value),
        limit,
      )
      .toArray()[0];
    if (!next) {
      sql.exec("DELETE FROM meta WHERE key IN ('series_values_backfill','series_values_try')");
      return { files, sealed: sealedCount, skipped, pending: false, errors };
    }
    const artifactId = String(next.artifact_id);
    const tried =
      sql.exec("SELECT value FROM meta WHERE key='series_values_try'").toArray()[0]?.value ===
      artifactId;
    if (tried) {
      skipped += 1;
      markFailed(sql, artifactId, true);
      errors.push('reset: the last step reading this file never finished');
    } else {
      sql.exec(
        "INSERT OR REPLACE INTO meta(key, value) VALUES('series_values_try', ?)",
        artifactId,
      );
      // oxlint-disable-next-line no-await-in-loop -- the marker first
      await flush();
      try {
        // oxlint-disable-next-line no-await-in-loop -- one file at a time (memory)
        sealedCount += (await sealFile(sql, reader, seal, limit, artifactId)).sealed;
      } catch (error) {
        skipped += 1;
        markFailed(sql, artifactId, true);
        errors.push(errorLine(error));
      }
      reader.forget([artifactId]);
    }
    sql.exec("UPDATE meta SET value = ? WHERE key='series_values_backfill'", artifactId);
    sql.exec("DELETE FROM meta WHERE key='series_values_try'");
    files += 1;
    if (performance.now() >= deadline)
      return { files, sealed: sealedCount, skipped, pending: true, errors };
  }
}

/**
 * Seal one named file again (`SERIES_VALUES_RETRY`), once: only that file's unsealed runs of one;
 * every other file is left as it is. Meta `series_values_retried` names the file once it has been
 * tried (done, failed or reset), so a retry runs at most once per file id. A reset during the
 * retry is caught the same way as in the backfill (`series_values_try`).
 * @param {SqlStorage} sql @param {ArtifactReader} reader @param {Sealer} seal @param {number} limit
 * @param {string} artifactId @param {() => Promise<unknown>} [flush]
 * @returns {Promise<{artifact_id:string, runs:number, sealed:number, error:string|null}>}
 */
export async function retrySeriesValues(
  sql,
  reader,
  seal,
  limit,
  artifactId,
  flush = async () => {},
) {
  const tried =
    sql.exec("SELECT value FROM meta WHERE key='series_values_try'").toArray()[0]?.value ===
    artifactId;
  /** @type {{runs:number, sealed:number, error:string|null}} */
  let result = { runs: 0, sealed: 0, error: null };
  if (tried) result.error = 'reset: the last retry of this file never finished';
  else {
    sql.exec("INSERT OR REPLACE INTO meta(key, value) VALUES('series_values_try', ?)", artifactId);
    await flush();
    try {
      result = { ...(await sealFile(sql, reader, seal, limit, artifactId)), error: null };
    } catch (error) {
      result.error = errorLine(error);
    }
    reader.forget([artifactId]);
  }
  markFailed(sql, artifactId, result.error !== null);
  sql.exec(
    "INSERT OR REPLACE INTO meta(key, value) VALUES('series_values_retried', ?)",
    artifactId,
  );
  sql.exec("DELETE FROM meta WHERE key='series_values_try'");
  return { artifact_id: artifactId, ...result };
}

/** Whether `SERIES_VALUES_RETRY` names a file still to retry here.
 * @param {SqlStorage} sql @param {string|undefined} artifactId */
export function seriesValuesRetryDue(sql, artifactId) {
  if (!artifactId || !/^[0-9a-f]{64}$/.test(artifactId)) return false;
  const done = sql.exec("SELECT value FROM meta WHERE key='series_values_retried'").toArray()[0];
  if (done && String(done.value) === artifactId) return false;
  return sql.exec('SELECT 1 FROM blobs WHERE sha256 = ?', artifactId).toArray().length > 0;
}
