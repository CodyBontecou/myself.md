// Export everything (docs/cloud/storage-api.md): a zip of every stored artifact as uploaded plus
// manifest.json, written by the owner's store in steps (its alarm) into an R2 multipart upload in
// the account's own region, under acct/<account>/exports/<job>/, so account deletion removes it.
// Kept 7 days. Output parts are fixed 5 MiB R2 parts; the remainder between steps waits in SQLite.
import {
  centralDirectory,
  concat,
  crc32,
  dataDescriptor,
  localHeader,
  zipPartEntryLimit,
  zipPartLimit,
} from '../../core/zip.js';
import { withRetries } from './bounded.js';
import { decryptArtifact } from './crypto.js';
import { fileHidden } from './delete-jobs.js';
import { insightFiles } from './insights-export.js';
import { chosenPins, openNotes } from './explorer-store.js';
import * as ownerIndex from './owner-index.js';

const exportKeepMs = 7 * 86_400_000;
const r2PartBytes = 5 * 1024 * 1024;
const stepMs = 15_000;
const stepInputBytes = 48 * 1024 * 1024;

/**
 * @typedef {{
 *   sql: SqlStorage,
 *   bucket: () => R2Bucket,
 *   dataKey: (accountId:string) => Promise<import('node:crypto').webcrypto.CryptoKey>,
 *   meta: (key:string) => string|null,
 *   legacyFile: (subject:string, id:string) => Promise<{status:'ok', bytes:Uint8Array}|{status:'gone'|'damaged'|'missing'}>,
 * }} ExportHost
 * A person's export may carry `legacy` in its account files: their pre-Cloud hosted exports
 * (MyselfAccount personalExport), copied into legacy/ after the stored artifacts.
 */

/** @param {Uint8Array} bytes */
async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** @param {SqlStorage} sql @param {string} jobId @param {Record<string, unknown>} detail @param {string} status @param {number} now */
function setJob(sql, jobId, status, detail, now) {
  sql.exec(
    'UPDATE jobs SET status=?, updated=?, detail=? WHERE id=?',
    status,
    now,
    JSON.stringify(detail),
    jobId,
  );
}

/** The running exports: at most one of the person's and one of their assistants'.
 * @param {SqlStorage} sql @returns {string[]} */
export function runningExports(sql) {
  return sql
    .exec("SELECT id FROM jobs WHERE kind='export' AND status='running' ORDER BY created")
    .toArray()
    .map((row) => String(row.id));
}

/** The running export of the person (`personal`) or of their assistants, if any.
 * @param {SqlStorage} sql @param {boolean} personal */
function runningExport(sql, personal) {
  const row = sql
    .exec(
      `SELECT id FROM jobs WHERE kind='export' AND status='running'
         AND coalesce(json_extract(detail, '$.person_only'), 0) = ? LIMIT 1`,
      personal ? 1 : 0,
    )
    .toArray()[0];
  return row ? String(row.id) : null;
}

/** Start an export, or return the same kind's export already running. A person's export
 * (`personal`) carries account/ (`account`, collected by the Worker, account-export.js; it waits
 * in export_state until the last step) and is never shown to an assistant: its job is marked
 * `person_only`. The person's and the assistants' exports run side by side, so an assistant never
 * gets the person's as "the running one", and can't keep the person from getting theirs.
 * @param {SqlStorage} sql @param {string} jobId @param {string} accountId @param {number} now
 * @param {Record<string, unknown>} [account] @param {boolean} [personal]
 * @returns {string} */
export function startExport(sql, jobId, accountId, now, account = {}, personal = false) {
  const running = runningExport(sql, personal);
  if (running) return running;
  sql.exec(
    "INSERT INTO jobs(id,kind,status,created,updated,detail) VALUES(?, 'export', 'running', ?, ?, ?)",
    jobId,
    now,
    now,
    JSON.stringify({ files: 0, bytes: 0, parts: [], ...(personal ? { person_only: true } : {}) }),
  );
  sql.exec('INSERT INTO export_state(job_id, account_id) VALUES(?, ?)', jobId, accountId);
  // In chunks: a row holds at most about 2 MB, and account files of a busy account can be more.
  const text = JSON.stringify(account);
  let seq = 0;
  for (let start = 0; start < text.length; seq += 1) {
    let end = Math.min(start + accountChunk, text.length);
    // Never between the two halves of a surrogate pair (an emoji in a name or a reflection):
    // each half alone would be stored as a replacement character.
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    sql.exec(
      'INSERT INTO export_account(job_id, seq, chunk) VALUES(?, ?, ?)',
      jobId,
      seq,
      text.slice(start, end),
    );
    start = end;
  }
  return jobId;
}

/** The account files collected at start (startExport). Exported for verify-export-chunks.js,
 * which loads it dynamically. @public @param {SqlStorage} sql @param {string} jobId
 * @returns {Record<string, any>} */
export function storedAccount(sql, jobId) {
  const chunks = sql
    .exec('SELECT chunk FROM export_account WHERE job_id=? ORDER BY seq', jobId)
    .toArray()
    .map((row) => String(row.chunk));
  if (chunks.length) return JSON.parse(chunks.join(''));
  // An export started before the chunked table kept its files in export_state.account_files.
  const old = sql.exec('SELECT account_files FROM export_state WHERE job_id=?', jobId).toArray()[0];
  return JSON.parse(String(old?.account_files ?? '{}'));
}

/** Characters per export_account row, well under the row limit. */
const accountChunk = 512 * 1024;

/** Where a stored artifact goes in the zip. @param {SqlStorage} sql @param {string} sha256 */
function entryName(sql, sha256) {
  const row = sql
    .exec(
      `SELECT c.app, v.artifact_kind, v.owner_date, v.physical_format FROM revisions v
       JOIN connections c ON c.id = v.connection_id WHERE v.sha256 = ? ORDER BY v.seq LIMIT 1`,
      sha256,
    )
    .toArray()[0];
  if (!row) return `unlinked/${sha256}.bin`;
  const extension = row.physical_format === 'ndjson' ? 'ndjson' : 'json';
  return `${row.app}/${row.artifact_kind}/${row.owner_date}/${sha256}.${extension}`;
}

/** @param {unknown} value a stored time in ms */
const iso = (value) => (value === null ? null : new Date(Number(value)).toISOString());

/** The account files the store holds itself: assistants, jobs and clinics (data-inventory.md).
 * @param {SqlStorage} sql */
function storeAccountFiles(sql) {
  /** @param {string} query */
  const rows = (query) => sql.exec(query).toArray();
  return {
    'assistants.json': {
      permission: rows('SELECT provider, version, agreed, ended FROM agent_permission').map(
        (row) => ({
          provider: row.provider,
          version: row.version,
          agreed_at: iso(row.agreed),
          ended_at: iso(row.ended),
        }),
      ),
      questions_per_month: rows('SELECT month, asks FROM agent_use ORDER BY month').map((row) => ({
        month: row.month,
        questions: Number(row.asks),
      })),
      weekly_findings_runs: rows(
        'SELECT week, started, finished FROM insight_runs ORDER BY week',
      ).map((row) => ({
        week: row.week,
        started_at: iso(row.started),
        finished_at: iso(row.finished),
      })),
    },
    // As GET /api/cloud/clinics shows them (docs/cloud/clinic-connections.md).
    'clinics.json': {
      clinics: rows(
        `SELECT k.connection_id, k.report, k.reported_at, c.device_name
         FROM clinic_connections k JOIN connections c ON c.id = k.connection_id
         WHERE c.disconnected_at IS NULL ORDER BY c.created, k.clinic_id`,
      ).map((row) =>
        Object.assign(JSON.parse(String(row.report)), {
          connection_id: String(row.connection_id),
          device_name: String(row.device_name),
          reported_at: iso(row.reported_at),
        }),
      ),
    },
    'explorer.json': { pinned_metric_ids: chosenPins(sql) },
    'jobs.json': {
      jobs: rows('SELECT id, kind, status, created, updated, detail FROM jobs ORDER BY created')
        .filter((row) => !(row.kind === 'export' && row.status === 'running'))
        .map((row) => {
          /** @type {Record<string, unknown>} */
          const detail = JSON.parse(String(row.detail ?? '{}'));
          delete detail.parts;
          return Object.assign(detail, {
            job_id: row.id,
            kind: row.kind,
            status: row.status,
            created_at: iso(row.created),
            updated_at: iso(row.updated),
          });
        }),
      deleted_uploads_kept_deleted: Number(rows('SELECT COUNT(*) n FROM deleted_blobs')[0]?.n ?? 0),
    },
  };
}

/** manifest.json: connections, every revision, insight files, coverage; never values or credentials.
 * @param {SqlStorage} sql @param {string} region @param {{file:string, count:number}[]} insights
 * @param {string[]} account @param {number} now @param {number} [withheld] files left out
 *   because a delete the person asked for hasn't finished with them */
function manifest(sql, region, insights, account, now, withheld = 0) {
  const connections = sql
    .exec(
      `SELECT id, app, device_name, platform, profile_name, schedule, created, last_upload_at, disconnected_at
       FROM connections ORDER BY created`,
    )
    .toArray()
    .map((row) => ({
      connection_id: String(row.id),
      app: String(row.app),
      device_name: String(row.device_name),
      platform: String(row.platform),
      automation: String(row.profile_name),
      schedule: String(row.schedule),
      connected_at: new Date(Number(row.created)).toISOString(),
      last_upload_at:
        row.last_upload_at === null ? null : new Date(Number(row.last_upload_at)).toISOString(),
      disconnected_at:
        row.disconnected_at === null ? null : new Date(Number(row.disconnected_at)).toISOString(),
    }));
  const revisions = sql
    .exec(
      `SELECT v.connection_id, v.artifact_kind, v.owner_date, v.sha256, v.completeness, v.covered_owner_dates,
         v.artifact_schema, v.artifact_schema_version, v.platform, v.physical_format, v.media_type,
         v.accepted_at, v.authoritative
       FROM revisions v JOIN blobs b ON b.sha256 = v.sha256
       WHERE NOT ${fileHidden('v.sha256')} ORDER BY v.seq`,
    )
    .toArray()
    .map((row) => ({
      connection_id: String(row.connection_id),
      artifact_kind: String(row.artifact_kind),
      owner_date: String(row.owner_date),
      artifact_id: String(row.sha256),
      file: entryName(sql, String(row.sha256)),
      completeness: String(row.completeness),
      covered_owner_dates:
        row.covered_owner_dates === null ? null : JSON.parse(String(row.covered_owner_dates)),
      artifact_schema: String(row.artifact_schema),
      artifact_schema_version: Number(row.artifact_schema_version),
      platform: String(row.platform),
      physical_format: String(row.physical_format),
      media_type: String(row.media_type),
      accepted_at: new Date(Number(row.accepted_at)).toISOString(),
      readable: Boolean(row.authoritative),
    }));
  return {
    schema: 'myselfmd.cloud_export',
    schema_version: 1,
    exported_at: new Date(now).toISOString(),
    region,
    notes: [
      'Each file is an artifact as its app uploaded it, named by its id. Every stored revision is included; "readable" marks the ones the read API serves.',
      'An artifact changed by a delete on myself.md has the deleted values replaced with null, and its id is not the SHA-256 of its bytes.',
      'insights/ holds one file per week of the findings written from your own data. Findings that use data someone shares with you are not included.',
      ...(withheld
        ? [
            `${withheld} stored files are not included: a delete you asked for was still removing data from them. Export again once it has finished to get what remains.`,
          ]
        : []),
      'account/ holds your account records: sign-in, apps you allowed, purchases, sharing, family, assistants and jobs. Secrets such as tokens are not included; docs/cloud/data-inventory.md lists what each file holds.',
    ],
    connections,
    revisions,
    insights,
    account,
    coverage: ownerIndex.coverage(sql),
  };
}

/**
 * Run one step of a running export. Returns true while more work remains.
 * @param {ExportHost} host @param {number} now @param {string} jobId
 */
export async function exportStep(host, now, jobId) {
  const { sql } = host;
  const state = sql.exec('SELECT * FROM export_state WHERE job_id=?', jobId).toArray()[0];
  if (!state) return false;
  const accountId = String(state.account_id);
  const job = sql.exec('SELECT detail FROM jobs WHERE id=?', jobId).toArray()[0];
  /** @type {{files:number, bytes:number, withheld?:number, parts:{part:number, bytes:number, files:number}[], person_only?:boolean, legacy_missing?:{id:string, path:string, reason:string}[]}} */
  const detail = JSON.parse(String(job?.detail ?? '{}'));
  const bucket = host.bucket();
  let part = Number(state.part);
  let partOffset = Number(state.part_offset);
  /** @type {{partNumber:number, etag:string}[]} */
  let uploaded = JSON.parse(String(state.uploaded_parts));
  let uploadId = state.upload_id === null ? null : String(state.upload_id);
  let after = String(state.after);
  /** @type {Uint8Array[]} */
  let pending = state.pending ? [new Uint8Array(/** @type {ArrayBuffer} */ (state.pending))] : [];
  let pendingBytes = pending[0]?.length ?? 0;
  const key = () => `acct/${accountId}/exports/${jobId}/part-${part}.zip`;
  const upload = async () => {
    if (uploadId) return bucket.resumeMultipartUpload(key(), uploadId);
    const created = await bucket.createMultipartUpload(key(), {
      httpMetadata: { contentType: 'application/zip' },
    });
    uploadId = created.uploadId;
    return created;
  };
  /** Send whole 5 MiB parts; with `last`, send the rest too. @param {boolean} last */
  const flush = async (last) => {
    const multipart = await upload();
    let buffer = concat(pending);
    const sendable = () => buffer.length >= r2PartBytes || (last && buffer.length > 0);
    while (sendable()) {
      const size = Math.min(r2PartBytes, buffer.length);
      // oxlint-disable-next-line no-await-in-loop -- parts go up in order
      const result = await multipart.uploadPart(uploaded.length + 1, buffer.slice(0, size));
      uploaded.push({ partNumber: result.partNumber, etag: result.etag });
      buffer = buffer.slice(size);
    }
    pending = buffer.length ? [buffer] : [];
    pendingBytes = buffer.length;
    return multipart;
  };
  /** @param {Uint8Array} bytes */
  const write = (bytes) => {
    pending.push(bytes);
    pendingBytes += bytes.length;
    partOffset += bytes.length;
  };
  /** @param {string} name @param {Uint8Array} plain @param {Date} modified */
  const addEntry = async (name, plain, modified) => {
    const compressed = await deflate(plain);
    const crc = crc32(plain);
    const seq = Number(
      sql.exec('SELECT COUNT(*) n FROM export_entries WHERE job_id=? AND part=?', jobId, part).one()
        .n,
    );
    sql.exec(
      `INSERT INTO export_entries(job_id, part, seq, name, crc, compressed, size, offset, modified)
       VALUES(?,?,?,?,?,?,?,?,?)`,
      jobId,
      part,
      seq,
      name,
      crc,
      compressed.length,
      plain.length,
      partOffset,
      modified.getTime(),
    );
    write(localHeader(name, 8, modified));
    write(compressed);
    write(dataDescriptor(crc, compressed.length, plain.length));
  };
  /** Close the current zip part. */
  const finishPart = async () => {
    const entries = sql
      .exec('SELECT * FROM export_entries WHERE job_id=? AND part=? ORDER BY seq', jobId, part)
      .toArray()
      .map((row) => ({
        name: String(row.name),
        method: /** @type {const} */ (8),
        crc: Number(row.crc),
        compressed: Number(row.compressed),
        size: Number(row.size),
        offset: Number(row.offset),
        modified: new Date(Number(row.modified)),
      }));
    write(centralDirectory(entries, partOffset));
    const multipart = await flush(true);
    await multipart.complete(uploaded);
    detail.parts.push({ part, bytes: partOffset, files: entries.length });
    part++;
    partOffset = 0;
    uploaded = [];
    uploadId = null;
  };

  try {
    const dataKey = await host.dataKey(accountId);
    const deadline = Date.now() + stepMs;
    let inputBytes = 0;
    let more = true;
    while (Date.now() < deadline && inputBytes < stepInputBytes) {
      const blob = sql
        .exec(
          // A file an unfinished delete selects is left out (counted in `withheld`): the person
          // asked for it to go, and the delete may still be redacting it.
          `SELECT sha256, r2_key, created, ${fileHidden('blobs.sha256')} hidden FROM blobs
           WHERE sha256 > ? ORDER BY sha256 LIMIT 1`,
          after,
        )
        .toArray()[0];
      if (!blob) {
        more = false;
        break;
      }
      after = String(blob.sha256);
      if (Number(blob.hidden)) {
        detail.withheld = (detail.withheld ?? 0) + 1;
        continue;
      }
      const entriesInPart = Number(
        sql
          .exec('SELECT COUNT(*) n FROM export_entries WHERE job_id=? AND part=?', jobId, part)
          .one().n,
      );
      // oxlint-disable-next-line no-await-in-loop -- a new zip part when this one is full
      if (partOffset > zipPartLimit || entriesInPart >= zipPartEntryLimit) await finishPart();
      // oxlint-disable-next-line no-await-in-loop -- one artifact at a time bounds memory
      const object = await bucket.get(String(blob.r2_key));
      if (!object) continue; // deleted since the export started
      // oxlint-disable-next-line no-await-in-loop -- as above
      const sealed = new Uint8Array(await object.arrayBuffer());
      // oxlint-disable-next-line no-await-in-loop -- as above
      const plain = await decryptArtifact(dataKey, accountId, after, sealed);
      inputBytes += plain.length;
      // oxlint-disable-next-line no-await-in-loop -- as above
      await addEntry(entryName(sql, after), plain, new Date(Number(blob.created)));
      detail.files++;
      detail.bytes += plain.length;
      // oxlint-disable-next-line no-await-in-loop -- keep the remainder small
      if (pendingBytes >= r2PartBytes) await flush(false);
    }
    /** @type {{subject:string, exports:{id:string, path:string, created_at:string|null}[]}|undefined} */
    const legacy = detail.person_only ? storedAccount(sql, jobId).legacy : undefined;
    let legacyDone = Number(state.legacy_done ?? 0);
    if (!more && detail.person_only && legacy)
      while (legacyDone < legacy.exports.length) {
        if (Date.now() >= deadline || inputBytes >= stepInputBytes) {
          more = true;
          break;
        }
        const file = /** @type {{id:string, path:string, created_at:string|null}} */ (
          legacy.exports[legacyDone]
        );
        const entriesInPart = Number(
          sql
            .exec('SELECT COUNT(*) n FROM export_entries WHERE job_id=? AND part=?', jobId, part)
            .one().n,
        );
        // oxlint-disable-next-line no-await-in-loop -- a new zip part when this one is full
        if (partOffset > zipPartLimit || entriesInPart >= zipPartEntryLimit) await finishPart();
        // oxlint-disable-next-line no-await-in-loop -- one file at a time bounds memory
        const got = await withRetries(() => host.legacyFile(legacy.subject, file.id));
        legacyDone += 1;
        if (got.status === 'gone') continue; // deleted or replaced since the export started
        if (got.status !== 'ok') {
          // Listed in account/legacy-missing.json, not a reason to fail the whole download.
          detail.legacy_missing = [
            ...(detail.legacy_missing ?? []),
            { id: file.id, path: file.path, reason: got.status },
          ];
          continue;
        }
        const plain = got.bytes;
        inputBytes += plain.length;
        // oxlint-disable-next-line no-await-in-loop -- entries are written in order
        await addEntry(file.path, plain, new Date(file.created_at ?? now));
        detail.files++;
        detail.bytes += plain.length;
        // oxlint-disable-next-line no-await-in-loop -- keep the remainder small
        if (pendingBytes >= r2PartBytes) await flush(false);
      }
    if (!more) {
      const weeks = insightFiles(sql, accountId);
      for (const { file, insights } of weeks) {
        const week = { schema: 'myselfmd.cloud_insights', schema_version: 1, insights };
        const text = `${JSON.stringify(week, null, 2)}\n`;
        // oxlint-disable-next-line no-await-in-loop -- entries are written in order
        await addEntry(file, new TextEncoder().encode(text), new Date(now));
      }
      const listed = weeks.map(({ file, insights }) => ({ file, count: insights.length }));
      const notes = await openNotes({ sql, dataKey: host.dataKey }, accountId);
      for (const year of new Set(notes.map(({ date }) => date.slice(0, 4)))) {
        const text = notes
          .filter(({ date }) => date.startsWith(year))
          .map((note) => `## ${note.date}\n\n${note.text}\n`)
          .join('\n');
        // oxlint-disable-next-line no-await-in-loop -- entries are written in order
        await addEntry(
          `notes/${year}.md`,
          new TextEncoder().encode(`# Notes ${year}\n\n${text}`),
          new Date(now),
        );
      }
      /** @type {Record<string, unknown>} */
      // account/ only in a person's export (startExport).
      const account = detail.person_only
        ? { ...storedAccount(sql, jobId), ...storeAccountFiles(sql) }
        : {};
      delete account.legacy;
      if (detail.legacy_missing?.length)
        account['legacy-missing.json'] = {
          note: 'These hosted exports could not be read (damaged: failed decryption or integrity check; missing: stored bytes not found) and are not in legacy/.',
          files: detail.legacy_missing,
        };
      const accountNames = Object.keys(account)
        .filter((name) => account[name] !== null && account[name] !== undefined)
        .map((name) => `account/${name}`);
      for (const name of accountNames) {
        const text = `${JSON.stringify(account[name.slice('account/'.length)], null, 2)}\n`;
        // oxlint-disable-next-line no-await-in-loop -- entries are written in order
        await addEntry(name, new TextEncoder().encode(text), new Date(now));
      }
      const body = new TextEncoder().encode(
        `${JSON.stringify(manifest(sql, host.meta('region') ?? 'us', listed, accountNames, now, detail.withheld), null, 2)}\n`,
      );
      await addEntry('manifest.json', body, new Date(now));
      await finishPart();
      sql.exec('DELETE FROM export_entries WHERE job_id=?', jobId);
      sql.exec('DELETE FROM export_state WHERE job_id=?', jobId);
      sql.exec('DELETE FROM export_account WHERE job_id=?', jobId);
      setJob(
        sql,
        jobId,
        'completed',
        { ...detail, expires_at: new Date(now + exportKeepMs).toISOString() },
        now,
      );
      return false;
    }
    if (pendingBytes >= r2PartBytes) await flush(false);
    sql.exec(
      `UPDATE export_state SET after=?, part=?, part_offset=?, upload_id=?, uploaded_parts=?, pending=?, legacy_done=? WHERE job_id=?`,
      after,
      part,
      partOffset,
      uploadId,
      JSON.stringify(uploaded),
      pendingBytes ? concat(pending) : null,
      legacyDone,
      jobId,
    );
    setJob(sql, jobId, 'running', detail, now);
    return true;
  } catch (error) {
    if (uploadId)
      await bucket
        .resumeMultipartUpload(key(), uploadId)
        .abort()
        .catch(() => {});
    sql.exec('DELETE FROM export_entries WHERE job_id=?', jobId);
    sql.exec('DELETE FROM export_state WHERE job_id=?', jobId);
    sql.exec('DELETE FROM export_account WHERE job_id=?', jobId);
    setJob(sql, jobId, 'failed', { ...detail, error: 'export_failed' }, now);
    console.error('export failed', error instanceof Error ? error.name : 'unknown');
    return false;
  }
}

/** Delete exports past their 7 days. Returns the next expiry time, if any.
 * @param {ExportHost} host @param {number} now */
export async function expireExports(host, now) {
  const { sql } = host;
  const jobs = sql
    .exec("SELECT id, detail FROM jobs WHERE kind='export' AND status='completed'")
    .toArray()
    .map((row) => ({ id: String(row.id), detail: JSON.parse(String(row.detail ?? '{}')) }));
  let next = null;
  const accountId = host.meta('account_id');
  for (const job of jobs) {
    const expires = Date.parse(String(job.detail.expires_at));
    if (expires > now) {
      next = next === null ? expires : Math.min(next, expires);
      continue;
    }
    if (accountId) {
      const keys = (job.detail.parts ?? []).map(
        (/** @type {{part:number}} */ item) =>
          `acct/${accountId}/exports/${job.id}/part-${item.part}.zip`,
      );
      // oxlint-disable-next-line no-await-in-loop -- few jobs
      if (keys.length) await host.bucket().delete(keys);
    }
    setJob(sql, job.id, 'expired', { ...job.detail, parts: [] }, now);
  }
  return next;
}
