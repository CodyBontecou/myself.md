// The per-viewer Read API, inside the owner's CloudStore (docs/cloud/read-api.md).
//
// Every reader goes through `readAs`: web pages, the in-app chat, outside assistants over MCP
// and scheduled jobs. It answers one Agent Data v1 query (`healthmd.agent_data_query`) for one
// viewer over one owner's store, deciding access with core/data-share.js on every page:
// owner's index ∩ covering shares ∩ request. A viewer with no covering share gets exactly what
// an empty store returns. Reads by anyone but the owner go to the owner's access log.
import { sorted } from '../../core/collections.js';
import {
  activeShares,
  grantAllows,
  operationAllowed,
  parseRecordRequest,
  requestMatches,
  sensitivityAllows,
  visibleArtifacts,
} from '../../core/data-share.js';
import { metricCategory, recordSensitivity } from '../../core/metric-registry.js';
import { bindOwner, logAccess, ownerShares, readDirectory, SharingError } from './sharing-store.js';
import { addDays } from '../../core/late-phone-use.js';
import { lateUseDays } from './late-use-store.js';

/** @typedef {import('./sharing-store.js').SharingHost} SharingHost */
/** A `series` row. A run of one has `idx_base` null and its locator JSON in `pointer`; its
 * `record_id` is set only when its id can't be recomputed (`minting_artifact_id` null).
 * @typedef {{series_id:number, artifact_id:string, minting_artifact_id:string|null,
 *   record_id:string|null, app:string, metric_ids:string[], source_id:string, schema:string,
 *   schema_version:number|null, detail_level:'common'|'lossless', capture_status:string,
 *   owner_date:string|null, pointer:string, idx_base:number|null, count:number,
 *   first_start:string|null, last_end:string|null, byte_length:number,
 *   sealed?:Uint8Array|null}} SeriesRun */
/** @typedef {{date:string|null, series:number, idx:number}} SeriesPosition */
/** Hints the SQL can use: a detail level, an owner date range, and whether undated runs can match.
 * @typedef {{detailLevel?:string, from?:string, to?:string, undated?:boolean}} SeriesHint */

/** @typedef {import('../../core/data-share.js').ShareRecord} ShareRecord */
/** @typedef {import('../../core/data-share.js').DataShare} DataShare */
/** @typedef {import('../../core/data-share.js').RecordRequest} RecordRequest */
/**
 * One indexed record, as the owner index returns it (docs/cloud/read-api.md, Owner index).
 * @typedef {{record_id:string, artifact_id:string, app:string, metric_ids:string[], source_id:string,
 *   detail_level:'common'|'lossless', owner_date:string|null, start_time:string|null, end_time:string|null,
 *   capture_status:string, artifact:{artifact_id:string, schema:string, schema_version:number|null},
 *   locator:Record<string, unknown>, byte_length:number}} IndexedRecord
 * @typedef {{artifact_id:string, app:string, kind:string, schema:string, schema_version:number|null,
 *   owner_date:string, byte_count:number, completeness:string, media_type:string,
 *   physical_format:'json'|'ndjson', connection_id:string, device_name:string}} IndexedArtifact
 * @typedef {{
 *   revision():string,
 *   scanSeries(hint:SeriesHint, after:SeriesPosition|null, limit:number):{runs:SeriesRun[], more:boolean},
 *   runsOfArtifact(artifactId:string):SeriesRun[],
 *   expandRun(run:SeriesRun, from?:number, to?:number):Promise<Array<IndexedRecord & {idx:number}>>,
 *   locateRecord(recordId:string):Promise<IndexedRecord|null>,
 *   recordExists(recordId:string):boolean,
 *   existingIds(recordIds:readonly string[]):Set<string>,
 *   recordValue(record:IndexedRecord):Promise<unknown>,
 *   scanArtifacts(after:string|null, limit:number):{artifacts:IndexedArtifact[], next:string|null},
 *   getArtifact(artifactId:string):IndexedArtifact|null,
 *   readArtifactChunk(artifactId:string, offset:number, maxBytes:number):Promise<Uint8Array>,
 *   readerStats?():Record<string, number>,
 * }} OwnerIndex
 * Scans are ordered by id (record_id, artifact_id); `after` is the last id already seen
 * (exclusive) and `next` is null when nothing follows. A null filter means every promoted record.
 */
/** The reader, resolved by the Worker from a session or OAuth token, never from a request body.
 * @typedef {{account:string, principal:'person'|'agent', client:{kind:'web'|'mcp'|'in_app_agent'|'scheduled', id:string, name:string}}} Viewer */
/** Where a read's time went. `files`/`file_bytes`: files fetched and decrypted; `parse_ms`: their
 * parsing; `sealed`: records answered from sealed values without their file (owner-index.js).
 * @typedef {{share_ms:number, index_ms:number, r2_ms:number, runs?:number, files?:number,
 *   file_bytes?:number, fetch_ms?:number, decrypt_ms?:number, parse_ms?:number, sealed?:number}} Timing */
/** @typedef {Awaited<ReturnType<typeof crypto.subtle.importKey>>} HmacKey */

const scanBatch = 256;
/** Samples expanded at a time from one run. */
const expandBatch = 256;
const maxScan = 50_000;
const inlineLimit = 65_536;
const itemOverhead = 512;
const encoder = new TextEncoder();

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** @param {unknown} value @returns {Viewer} */
function parseViewer(value) {
  if (
    !isObject(value) ||
    typeof value.account !== 'string' ||
    (value.principal !== 'person' && value.principal !== 'agent') ||
    !isObject(value.client) ||
    !['web', 'mcp', 'in_app_agent', 'scheduled'].includes(String(value.client.kind)) ||
    typeof value.client.id !== 'string' ||
    typeof value.client.name !== 'string'
  )
    throw new SharingError(403, 'Only a signed-in person or their agent can read.');
  return /** @type {Viewer} */ (value);
}
/** @param {IndexedRecord} record @returns {ShareRecord} */
function shareRecord(record) {
  return {
    recordId: record.record_id,
    artifactId: record.artifact_id,
    metricIds: record.metric_ids,
    sourceId: record.source_id,
    detailLevel: record.detail_level,
    ownerDate: record.owner_date,
    startTime: record.start_time === null ? null : Date.parse(record.start_time) * 1000,
    endTime: record.end_time === null ? null : Date.parse(record.end_time) * 1000,
    // Resolved at read time from the registry, so registry changes apply to stored data.
    sensitivity: recordSensitivity(record.metric_ids),
  };
}

/** The first and last sample index of a run (a run of one is index 0). @param {SeriesRun} run */
function runIndices(run) {
  const first = run.idx_base ?? 0;
  return { first, last: first + run.count - 1 };
}
/**
 * A run as one share record. Every field the rules read is the same for each of its samples,
 * except times: those are the run's bounds, used only where no time selection applies.
 * @param {SeriesRun} run
 */
function runRecord(run) {
  return shareRecord(
    /** @type {IndexedRecord} */ ({
      record_id: '',
      artifact_id: run.artifact_id,
      metric_ids: run.metric_ids,
      source_id: run.source_id,
      detail_level: run.detail_level,
      owner_date: run.owner_date,
      start_time: run.first_start,
      end_time: run.last_end,
    }),
  );
}
/** A request with its time selection dropped, to judge a run before its samples. @param {RecordRequest} request */
function untimed(request) {
  return { ...request, times: /** @type {const} */ ({ kind: 'all_available' }) };
}
/**
 * What the SQL can narrow by: the request's detail level and dates, intersected with the dates
 * every covering share is limited to (a narrow share over a long history reads only its dates).
 * Null `covering` is the owner, who sees everything.
 * @param {RecordRequest|null} request @param {DataShare[]|null} covering
 * @returns {SeriesHint}
 */
function seriesHint(request, covering) {
  /** @type {SeriesHint} */
  const hint = { undated: true };
  if (request) {
    hint.detailLevel = request.detailLevel;
    if (request.dates.kind === 'exact') {
      hint.from = request.dates.start;
      hint.to = request.dates.end;
      hint.undated = false;
    }
  }
  if (covering && covering.length > 0) {
    const dates = covering.map((share) => share.grant.dates);
    if (dates.every((d) => d.kind === 'exact')) {
      const exact = /** @type {Array<{kind:'exact', start:string, end:string}>} */ (dates);
      const from = sorted(exact.map((d) => d.start))[0];
      const to = sorted(exact.map((d) => d.end)).at(-1);
      if (from !== undefined) hint.from = hint.from && hint.from > from ? hint.from : from;
      if (to !== undefined) hint.to = hint.to && hint.to < to ? hint.to : to;
      hint.undated = false;
    }
  }
  return hint;
}
/** A cursor position, as written by the records scan. @param {string|null} position @returns {SeriesPosition|null} */
function positionOf(position) {
  if (position === null) return null;
  const value = JSON.parse(position);
  return { date: value.date ?? null, series: Number(value.series), idx: Number(value.idx) };
}

// ---------------------------------------------------------------- digests and cursors

/** @param {string} secret */
async function cursorKey(secret) {
  const base = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const derived = await crypto.subtle.sign('HMAC', base, encoder.encode('myself.md cloud read v1'));
  return crypto.subtle.importKey('raw', derived, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}
/** @param {Uint8Array} bytes */
function hex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** @param {Uint8Array} bytes */
function base64url(bytes) {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
/** @param {string} text */
function fromBase64url(text) {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
/** @param {HmacKey} key @param {string} text */
async function mac(key, text) {
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(text)));
}
/** @param {Uint8Array} bytes */
async function sha256(bytes) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

/**
 * Cursors are bound to owner, viewer, the exact operation and page limits, and the view
 * revision (index revision plus the covering shares' revisions). Anything else is rejected.
 * @param {HmacKey} key @param {string} binding @param {string} position
 */
async function makeCursor(key, binding, position) {
  const body = base64url(encoder.encode(JSON.stringify({ p: position })));
  const signature = base64url(await mac(key, `${binding}\n${body}`));
  return `${body}.${signature}`;
}
/** @param {HmacKey} key @param {string} binding @param {unknown} cursor @returns {Promise<string|null>} */
async function openCursor(key, binding, cursor) {
  if (cursor === null || cursor === undefined) return null;
  const parts = typeof cursor === 'string' ? cursor.split('.') : [];
  const [body, signature] = parts;
  if (parts.length !== 2 || !body || !signature)
    throw new SharingError(400, 'This cursor is not valid for this request.');
  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      'HMAC',
      key,
      fromBase64url(signature),
      encoder.encode(`${binding}\n${body}`),
    );
  } catch {
    valid = false;
  }
  if (!valid) throw new SharingError(400, 'This cursor is not valid for this request.');
  const parsed = JSON.parse(new TextDecoder().decode(fromBase64url(body)));
  return typeof parsed?.p === 'string' ? parsed.p : null;
}

// ---------------------------------------------------------------- query parsing

/** @param {unknown} value */
function parsePage(value) {
  if (!isObject(value)) throw new SharingError(400, 'Invalid page.');
  const maxItems = Number(value.max_items);
  const maxBytes = Number(value.max_bytes);
  if (
    !Number.isSafeInteger(maxItems) ||
    maxItems < 1 ||
    maxItems > 1000 ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > 1_048_576
  )
    throw new SharingError(400, 'Invalid page.');
  return { maxItems, maxBytes, cursor: value.cursor ?? null };
}
/** @param {unknown} value */
function parseQuery(value) {
  if (
    !isObject(value) ||
    value.schema !== 'healthmd.agent_data_query' ||
    value.schema_version !== 1 ||
    !isObject(value.operation)
  )
    throw new SharingError(400, 'Invalid query.');
  const operation = value.operation;
  const page = parsePage(value.page);
  /** @type {RecordRequest|null} */
  let request = null;
  if (operation.type === 'records') {
    const filter = Object.fromEntries(Object.entries(operation).filter(([k]) => k !== 'type'));
    try {
      request = parseRecordRequest(filter);
    } catch (error) {
      throw new SharingError(400, error instanceof Error ? error.message : 'Invalid query.');
    }
  } else if (!(
    (operation.type === 'catalog' && Object.keys(operation).length === 1) ||
    (operation.type === 'artifacts' && Object.keys(operation).length === 1) ||
    (operation.type === 'record_read' && typeof operation.record_id === 'string') ||
    (operation.type === 'artifact_read' && typeof operation.artifact_id === 'string')
  ))
    throw new SharingError(400, 'Invalid query.');
  return {
    type: /** @type {'catalog'|'records'|'record_read'|'artifacts'|'artifact_read'} */ (
      operation.type
    ),
    operation,
    request,
    page,
  };
}

// ---------------------------------------------------------------- the read

/**
 * Answer one Agent Data v1 query for `viewer` over this store's owner.
 * @param {unknown} store CloudStore: SharingHost plus OwnerIndex
 * @param {unknown} viewerInput
 * @param {unknown} input `{owner, query}`
 * @returns {Promise<{response:Record<string, unknown>, timing:Timing}>}
 */
export async function readAs(store, viewerInput, input) {
  const host =
    /** @type {SharingHost & OwnerIndex & {env:{DIRECTORY:any, CLOUD_READ_SECRET?:string, IDENTITY_SECRET?:string}}} */ (
      store
    );
  const viewer = parseViewer(viewerInput);
  if (!operationAllowed(viewer.principal, 'read'))
    throw new SharingError(403, 'This credential cannot read.');
  if (!isObject(input) || typeof input.owner !== 'string')
    throw new SharingError(400, 'Invalid read.');
  const owner = input.owner;
  const query = parseQuery(input.query);
  const secret = host.env.CLOUD_READ_SECRET ?? host.env.IDENTITY_SECRET;
  if (!secret) throw new SharingError(500, 'Reads are not configured.');
  const key = await cursorKey(secret);
  /** @type {Timing} */
  const timing = { share_ms: 0, index_ms: 0, r2_ms: 0 };
  const statsBefore = host.readerStats?.();
  const nowMs = Date.now();

  // 1. Who covers this viewer, decided here from the owner's own shares and D1 directory.
  let started = performance.now();
  bindOwner(host.sql, owner);
  const isOwner = viewer.account === owner;
  const directory = await readDirectory(host.env.DIRECTORY, owner, [viewer.account]);
  const viewerEntry = directory.get(viewer.account);
  // Below the age of digital consent: no outside assistants, not even on the child's own data.
  const childAssistant = viewer.client.kind === 'mcp' && viewerEntry?.consentAgeReached === false;
  /** @type {DataShare[]} */
  const covering =
    isOwner || childAssistant
      ? []
      : activeShares(ownerShares(host.sql), directory, owner, viewer.account, nowMs * 1000);
  const sees = isOwner ? !childAssistant : covering.length > 0;
  timing.share_ms = performance.now() - started;

  const indexRevision = sees ? host.revision() : '0';
  const viewRevision = `${indexRevision}|${covering.map((s) => `${s.shareId}:${s.revision}`).join(',')}`;
  const binding = JSON.stringify([
    owner,
    viewer.account,
    query.operation,
    query.page.maxItems,
    query.page.maxBytes,
    sees ? viewRevision : '0',
  ]);
  const position = await openCursor(key, binding, query.page.cursor);
  /** @param {ShareRecord} record */
  const visible = (record) =>
    isOwner ||
    covering.some((share) => grantAllows(share.grant, record) && sensitivityAllows(share, record));
  /** `visible` with the shares' time selections dropped: whether a run can hold a visible sample.
   * @param {ShareRecord} record */
  const untimedVisible = (record) =>
    isOwner ||
    covering.some(
      (share) =>
        grantAllows({ ...share.grant, times: { kind: 'all_available' } }, record) &&
        sensitivityAllows(share, record),
    );
  /**
   * Judges again after waiting on R2: a delete or a share change may have committed meanwhile.
   * Only what is still in the index and still covered now is returned.
   */
  const recheck = () => {
    const fresh = isOwner
      ? []
      : activeShares(ownerShares(host.sql), directory, owner, viewer.account, Date.now() * 1000);
    return {
      /** @param {IndexedRecord} record */
      record: (record) =>
        host.recordExists(record.record_id) &&
        (isOwner ||
          fresh.some((share) => {
            const parsed = shareRecord(record);
            return grantAllows(share.grant, parsed) && sensitivityAllows(share, parsed);
          })),
      /** @param {string} artifactId */
      artifact: (artifactId) =>
        host.getArtifact(artifactId) !== null &&
        (isOwner ||
          visibleArtifacts(
            host.runsOfArtifact(artifactId).map(runRecord),
            owner,
            viewer.account,
            fresh,
            directory,
            Date.now() * 1000,
          ).length > 0),
    };
  };
  /** @type {Array<Record<string, unknown>>} */
  const items = [];
  /** @type {string|null} */
  let nextPosition = null;
  /** @type {IndexedRecord[]} */
  const returnedRecords = [];
  let returnedArtifacts = 0;

  if (sees) {
    started = performance.now();
    switch (query.type) {
      case 'records': {
        const request = /** @type {RecordRequest} */ (query.request);
        // Runs in (owner_date, series_id, idx) order. A run whose shared fields don't match is
        // skipped whole; a time selection (the request's or a share's) can cut a run, so then
        // each sample is judged. maxScan counts runs read plus samples expanded.
        const cut =
          request.times.kind !== 'all_available' ||
          covering.some((share) => share.grant.times.kind !== 'all_available');
        const hint = seriesHint(request, isOwner ? null : covering);
        let after = positionOf(position);
        let bytes = 0;
        let scanned = 0;
        /** @type {IndexedRecord[]} */
        const chosen = [];
        /** @type {SeriesPosition|null} */
        let lastChosen = null;
        scan: for (;;) {
          const batch = host.scanSeries(hint, after, scanBatch);
          for (const run of batch.runs) {
            const { first, last } = runIndices(run);
            const from = after && after.series === run.series_id ? after.idx + 1 : first;
            if (from > last) continue;
            scanned += 1;
            const probe = runRecord(run);
            if (
              !cut
                ? !(requestMatches(request, probe) && visible(probe))
                : !(requestMatches(untimed(request), probe) && untimedVisible(probe))
            ) {
              after = { date: run.owner_date, series: run.series_id, idx: last };
              continue;
            }
            for (let start = from; start <= last; start += expandBatch) {
              // oxlint-disable-next-line no-await-in-loop -- one file read, then pieces of it
              const samples = await host.expandRun(
                run,
                start,
                Math.min(last, start + expandBatch - 1),
              );
              for (const record of samples) {
                scanned += 1;
                const parsed = shareRecord(record);
                const here = { date: run.owner_date, series: run.series_id, idx: record.idx };
                if (!requestMatches(request, parsed) || !visible(parsed)) {
                  after = here;
                  continue;
                }
                const size =
                  itemOverhead + (record.byte_length <= inlineLimit ? record.byte_length : 0);
                if (
                  chosen.length > 0 &&
                  (chosen.length >= query.page.maxItems || bytes + size > query.page.maxBytes)
                ) {
                  nextPosition = JSON.stringify(lastChosen);
                  break scan;
                }
                chosen.push(record);
                lastChosen = here;
                after = here;
                bytes += size;
              }
              // A file gone meanwhile expands to nothing: move past the run.
              if (samples.length === 0)
                after = { date: run.owner_date, series: run.series_id, idx: last };
            }
          }
          if (!batch.more || scanned >= maxScan) {
            if (batch.more) nextPosition = JSON.stringify(after);
            break;
          }
        }
        timing.index_ms = performance.now() - started;
        timing.runs = scanned;
        started = performance.now();
        const values = await Promise.all(
          chosen.map((record) =>
            record.byte_length <= inlineLimit ? host.recordValue(record) : null,
          ),
        );
        const check = recheck();
        for (const [index, record] of chosen.entries()) {
          if (!check.record(record)) continue;
          const inline = record.byte_length <= inlineLimit;
          items.push({
            type: 'record',
            record_id: record.record_id,
            metric_ids: record.metric_ids,
            source_id: record.source_id,
            detail_level: record.detail_level,
            owner_date: record.owner_date,
            start_time: record.start_time,
            end_time: record.end_time,
            capture_status: record.capture_status,
            artifact: record.artifact,
            locator: record.locator,
            inline,
            ...(inline ? { value: values[index] } : { read_with: 'healthmd_data_record_read' }),
          });
          returnedRecords.push(record);
        }
        timing.r2_ms = performance.now() - started;
        break;
      }
      case 'catalog': {
        /** @type {Map<string, {metric_id:string, source_id:string, detail_level:string, count:number, dates:string[], times:string[]}>} */
        const groups = new Map();
        // Counted per run: a run's count, its date and its time bounds stand for its samples.
        // Only a share's time selection cuts runs, and then its samples are counted one by one.
        const cut = covering.some((share) => share.grant.times.kind !== 'all_available');
        const hint = seriesHint(null, isOwner ? null : covering);
        /** @param {{metric_ids:string[], source_id:string, detail_level:string, owner_date:string|null}} fields @param {number} count @param {Array<string|null>} times */
        const add = (fields, count, times) => {
          for (const metric of fields.metric_ids) {
            const id = `${metric}\n${fields.source_id}\n${fields.detail_level}`;
            const group = groups.get(id) ?? {
              metric_id: metric,
              source_id: fields.source_id,
              detail_level: fields.detail_level,
              count: 0,
              dates: [],
              times: [],
            };
            group.count += count;
            if (fields.owner_date) group.dates.push(fields.owner_date);
            for (const time of times) if (time) group.times.push(time);
            groups.set(id, group);
          }
        };
        /** @type {SeriesPosition|null} */
        let after = null;
        let scanned = 0;
        for (;;) {
          const batch = host.scanSeries(hint, after, scanBatch);
          for (const run of batch.runs) {
            const { last } = runIndices(run);
            after = { date: run.owner_date, series: run.series_id, idx: last };
            scanned += 1;
            const probe = runRecord(run);
            if (!cut) {
              if (visible(probe)) add(run, run.count, [run.first_start, run.last_end]);
              continue;
            }
            if (!untimedVisible(probe)) continue;
            // oxlint-disable-next-line no-await-in-loop -- one file per cut run
            for (const record of await host.expandRun(run)) {
              scanned += 1;
              if (visible(shareRecord(record)))
                add(record, 1, [record.start_time, record.end_time]);
            }
          }
          if (!batch.more || scanned >= maxScan) break;
        }
        for (const group of sorted([...groups.values()], (a, b) =>
          `${a.metric_id}\n${a.source_id}\n${a.detail_level}` <
          `${b.metric_id}\n${b.source_id}\n${b.detail_level}`
            ? -1
            : 1,
        )) {
          const dates = sorted(group.dates);
          const times = sorted(group.times, (a, b) => Date.parse(a) - Date.parse(b));
          items.push({
            type: 'metric',
            metric_id: group.metric_id,
            source_id: group.source_id,
            detail_level: group.detail_level,
            record_count: group.count,
            coverage: {
              first_owner_date: dates[0] ?? null,
              last_owner_date: dates.at(-1) ?? null,
              first_time: times[0] ?? null,
              last_time: times.at(-1) ?? null,
            },
          });
        }
        // Catalog paging: one page holds up to max_items groups.
        const start = position === null ? 0 : Number(position);
        const page = items.splice(0, items.length).slice(start, start + query.page.maxItems);
        if (start + query.page.maxItems < groups.size)
          nextPosition = String(start + query.page.maxItems);
        items.push(...page);
        timing.index_ms = performance.now() - started;
        break;
      }
      case 'artifacts': {
        let after = position;
        for (;;) {
          const batch = host.scanArtifacts(after, scanBatch);
          for (const artifact of batch.artifacts) {
            after = artifact.artifact_id;
            const runs = host.runsOfArtifact(artifact.artifact_id);
            const records = runs.map(runRecord);
            const allowed =
              isOwner ||
              visibleArtifacts(records, owner, viewer.account, covering, directory, nowMs * 1000)
                .length > 0;
            if (!allowed) continue;
            if (items.length >= query.page.maxItems) {
              nextPosition = /** @type {string} */ (items.at(-1)?.artifact_id);
              break;
            }
            items.push({
              type: 'artifact',
              artifact_id: artifact.artifact_id,
              byte_count: artifact.byte_count,
              media_type: artifact.media_type,
              physical_format: artifact.physical_format,
              schemas: [{ schema: artifact.schema, schema_version: artifact.schema_version }],
              capture_status: artifact.completeness,
              detail_levels: sorted([...new Set(records.map((r) => r.detailLevel))]),
              record_count: runs.reduce((sum, run) => sum + run.count, 0),
            });
          }
          if (nextPosition !== null || batch.next === null) break;
        }
        returnedArtifacts = items.length;
        timing.index_ms = performance.now() - started;
        break;
      }
      case 'record_read': {
        const record = await host.locateRecord(String(query.operation.record_id));
        if (record && visible(shareRecord(record))) {
          timing.index_ms = performance.now() - started;
          started = performance.now();
          const bytes = encoder.encode(JSON.stringify(await host.recordValue(record)));
          const chunk = await chunkItem(
            'record_chunk',
            'record_id',
            record.record_id,
            bytes,
            position,
            query.page.maxBytes,
            'application/json',
          );
          if (!recheck().record(record)) break;
          items.push(chunk.item);
          nextPosition = chunk.next;
          if (position === null) returnedRecords.push(record);
          timing.r2_ms = performance.now() - started;
        }
        break;
      }
      case 'artifact_read': {
        const artifactId = String(query.operation.artifact_id);
        const artifact = host.getArtifact(artifactId);
        const records = artifact ? host.runsOfArtifact(artifactId).map(runRecord) : [];
        const allowed =
          artifact !== null &&
          (isOwner ||
            visibleArtifacts(records, owner, viewer.account, covering, directory, nowMs * 1000)
              .length > 0);
        if (artifact && allowed) {
          timing.index_ms = performance.now() - started;
          started = performance.now();
          const offset = position === null ? 0 : Number(position);
          const bytes = await host.readArtifactChunk(artifactId, offset, query.page.maxBytes);
          if (!recheck().artifact(artifactId)) break;
          const end = offset + bytes.length;
          items.push({
            type: 'artifact_chunk',
            artifact_id: artifactId,
            offset,
            byte_count: bytes.length,
            total_byte_count: artifact.byte_count,
            media_type: artifact.media_type,
            encoding: 'base64',
            data: base64url(bytes),
            complete: end >= artifact.byte_count,
            sha256: await sha256(bytes),
          });
          if (end < artifact.byte_count) nextPosition = String(end);
          if (offset === 0) returnedArtifacts = 1;
          timing.r2_ms = performance.now() - started;
        }
        break;
      }
    }
  }

  // 2. Log what someone other than the owner read: categories, dates, counts. Never values.
  if (
    !isOwner &&
    (returnedRecords.length > 0 ||
      returnedArtifacts > 0 ||
      (query.type === 'catalog' && items.length > 0))
  ) {
    const dates = sorted(returnedRecords.flatMap((r) => (r.owner_date ? [r.owner_date] : [])));
    const categories = new Set(
      (query.type === 'catalog'
        ? items.map((i) => String(i.metric_id))
        : returnedRecords.flatMap((r) => r.metric_ids)
      ).map((m) => metricCategory(m) ?? 'other'),
    );
    logAccess(
      host.sql,
      {
        viewer: viewer.account,
        principal: viewer.principal,
        clientKind: viewer.client.kind,
        clientName: viewer.client.name,
        operation: query.type,
        categories: [...categories],
        firstDate: dates[0] ?? null,
        lastDate: dates.at(-1) ?? null,
        records: returnedRecords.length,
        artifacts: returnedArtifacts,
        shareIds: covering.map((s) => s.shareId),
      },
      nowMs,
    );
  }

  const response = {
    schema: 'healthmd.agent_query_response',
    schema_version: 1,
    operation: query.type,
    items,
    next_cursor: nextPosition === null ? null : await makeCursor(key, binding, nextPosition),
    receipt: {
      // A viewer who sees nothing gets the empty store's revision, so it reveals no activity.
      index_revision: hex(
        await mac(key, `${owner}|${viewer.account}|${sees ? viewRevision : '0'}`),
      ),
      returned_items: items.length,
      source_kind: 'object_store',
      policy_enforced: true,
    },
  };
  const statsAfter = host.readerStats?.();
  if (statsBefore && statsAfter)
    // Totals of the store's reader: a read running beside this one adds to them too.
    for (const name of /** @type {const} */ ([
      'files',
      'file_bytes',
      'fetch_ms',
      'decrypt_ms',
      'parse_ms',
      'sealed',
    ]))
      timing[name] = (statsAfter[name] ?? 0) - (statsBefore[name] ?? 0);
  return { response, timing };
}

/**
 * @param {'record_chunk'} type @param {'record_id'} idField @param {string} id @param {Uint8Array} bytes
 * @param {string|null} position @param {number} maxBytes @param {string} mediaType
 */
async function chunkItem(type, idField, id, bytes, position, maxBytes, mediaType) {
  const offset = position === null ? 0 : Number(position);
  const slice = bytes.slice(offset, offset + maxBytes);
  const end = offset + slice.length;
  return {
    item: {
      type,
      [idField]: id,
      offset,
      byte_count: slice.length,
      total_byte_count: bytes.length,
      media_type: mediaType,
      encoding: 'base64',
      data: base64url(slice),
      complete: end >= bytes.length,
      sha256: await sha256(slice),
    },
    next: end < bytes.length ? String(end) : null,
  };
}

// ---------------------------------------------------------------- insights

/** Most record ids one insight may cite from one owner. */
const maxCited = 512;

/**
 * Whether `viewer` may read every record in `recordIds` of this owner now: each must still exist
 * and be covered by an active share (or be the viewer's own). The owner-store half of
 * `insightVisible` (core/data-share.js); `insightVisibleTo` (sharing.js) asks every cited owner.
 * The answer is one boolean, the same for "not shared" and "no such record", and isn't logged:
 * no data leaves the store.
 * @param {unknown} store CloudStore: SharingHost plus OwnerIndex @param {unknown} viewerInput
 * @param {{owner:string, recordIds:readonly string[]}} input
 */
export async function citedVisible(store, viewerInput, input) {
  return (await citedRecords(store, viewerInput, input, false)) !== null;
}

/**
 * What a finding's cited records are, for showing it in full: per app the metrics, days and count.
 * Same rule as citedVisible: null unless the viewer may read every one of them now. No values.
 * @param {unknown} store @param {unknown} viewerInput @param {{owner:string, recordIds:readonly string[]}} input
 * @returns {Promise<Array<{app:string, metric_ids:string[], records:number, first_date:string|null, last_date:string|null}>|null>}
 */
export async function citedSources(store, viewerInput, input) {
  const cited = await citedRecords(store, viewerInput, input, true);
  if (cited === null) return null;
  const { host, viewer, covering, isOwner, records } = cited;
  // Someone else learns which metrics and days there are, as from a catalog: it is logged as one.
  if (!isOwner) {
    const dates = sorted(records.flatMap((record) => record.owner_date ?? []));
    logAccess(
      host.sql,
      {
        viewer: viewer.account,
        principal: viewer.principal,
        clientKind: viewer.client.kind,
        clientName: viewer.client.name,
        operation: 'catalog',
        categories: [
          ...new Set(
            records.flatMap((record) => record.metric_ids.map((m) => metricCategory(m) ?? 'other')),
          ),
        ],
        firstDate: dates[0] ?? null,
        lastDate: dates.at(-1) ?? null,
        records: records.length,
        artifacts: 0,
        shareIds: covering.map((share) => share.shareId),
      },
      Date.now(),
    );
  }
  return [...new Set(records.map((record) => record.app))].map((app) => {
    const ofApp = records.filter((record) => record.app === app);
    const dates = sorted(ofApp.flatMap((record) => record.owner_date ?? []));
    return {
      app,
      metric_ids: sorted([...new Set(ofApp.flatMap((record) => record.metric_ids))]),
      records: ofApp.length,
      first_date: dates[0] ?? null,
      last_date: dates.at(-1) ?? null,
    };
  });
}

/** Every cited record, or null when one is gone or not readable by this viewer now.
 * @param {unknown} store @param {unknown} viewerInput @param {{owner:string, recordIds:readonly string[]}} input
 * @param {boolean} located false when only the answer matters: the owner's own then aren't opened,
 *   and the list is empty
 */
async function citedRecords(store, viewerInput, input, located) {
  const host = /** @type {SharingHost & OwnerIndex & {env:{DIRECTORY:any}}} */ (store);
  const viewer = parseViewer(viewerInput);
  if (!operationAllowed(viewer.principal, 'read'))
    throw new SharingError(403, 'This credential cannot read.');
  const ids = [...new Set(input.recordIds)];
  if (ids.length === 0 || ids.length > maxCited) throw new SharingError(400, 'Invalid citation.');
  const owner = input.owner;
  bindOwner(host.sql, owner);
  const directory = await readDirectory(host.env.DIRECTORY, owner, [viewer.account]);
  if (viewer.client.kind === 'mcp' && directory.get(viewer.account)?.consentAgeReached === false)
    return null;
  const isOwner = viewer.account === owner;
  const covering = isOwner
    ? []
    : activeShares(ownerShares(host.sql), directory, owner, viewer.account, Date.now() * 1000);
  if (!isOwner && covering.length === 0) return null;
  // One query for existence first: a missing id answers null without reading any file.
  if (host.existingIds(ids).size !== ids.length) return null;
  /** @type {IndexedRecord[]} */
  const records = [];
  const found = { host, viewer, covering, isOwner, records };
  if (isOwner && !located) return found;
  for (const id of ids) {
    // oxlint-disable-next-line no-await-in-loop -- at most maxCited, usually a few files
    const record = await host.locateRecord(id);
    if (record === null) return null;
    const parsed = shareRecord(record);
    if (
      !isOwner &&
      !covering.some(
        (share) => grantAllows(share.grant, parsed) && sensitivityAllows(share, parsed),
      )
    )
      return null;
    records.push(record);
  }
  return found;
}

// ---------------------------------------------------------------- derived: late phone use

/** The stored records `screentime.late_phone_minutes` (core/late-phone-use.js) is computed from. */
const lateUseSource = 'screentime.md.device-day#applications';

/**
 * Late phone use per evening for `viewer`, from the owner's store (late-use-store.js). An evening
 * D is computed from the owner's screen time records of D and D+1, so it is returned only when the
 * viewer may read every one of them now (the same shares, dates, sources, times, sensitivity and
 * expiry as any read); one hidden record hides the evening. Logged like a read.
 * @param {unknown} store CloudStore: SharingHost plus OwnerIndex @param {unknown} viewerInput
 * @param {unknown} input `{owner, start, end}`, dates YYYY-MM-DD
 * @returns {Promise<Array<{date:string, value:number, provisional:boolean}>>}
 */
export async function lateUseAs(store, viewerInput, input) {
  const host = /** @type {SharingHost & OwnerIndex & {env:{DIRECTORY:any}}} */ (store);
  const viewer = parseViewer(viewerInput);
  if (!operationAllowed(viewer.principal, 'read'))
    throw new SharingError(403, 'This credential cannot read.');
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (
    !isObject(input) ||
    typeof input.owner !== 'string' ||
    typeof input.start !== 'string' ||
    typeof input.end !== 'string' ||
    !day.test(input.start) ||
    !day.test(input.end) ||
    input.start > input.end
  )
    throw new SharingError(400, 'Invalid read.');
  const { owner, start, end } = input;
  bindOwner(host.sql, owner);
  const nowMs = Date.now();
  const isOwner = viewer.account === owner;
  const directory = await readDirectory(host.env.DIRECTORY, owner, [viewer.account]);
  if (viewer.client.kind === 'mcp' && directory.get(viewer.account)?.consentAgeReached === false)
    return [];
  const covering = isOwner
    ? []
    : activeShares(ownerShares(host.sql), directory, owner, viewer.account, nowMs * 1000);
  if (!isOwner && covering.length === 0) return [];
  // From here on nothing awaits: the records judged are the ones the values come from.
  const request = parseRecordRequest({
    metrics: { type: 'explicit', metric_ids: [lateUseSource] },
    sources: { type: 'all_available' },
    dates: { type: 'exact', start_date: start, end_date: addDays(end, 1) },
    times: { type: 'all_available' },
    detail_level: 'common',
  });
  /** Per date: whether it has records, and whether the viewer may read all of them. */
  /** @type {Map<string, boolean>} */
  const readable = new Map();
  // Judged per run (no time selection here). A share's time selection could cut a run: then the
  // evening shows only when every run is wholly inside or outside it, which needs the file, so
  // such shares hide late use rather than guess.
  if (covering.some((share) => share.grant.times.kind !== 'all_available')) return [];
  const hint = seriesHint(request, isOwner ? null : covering);
  /** @type {SeriesPosition|null} */
  let after = null;
  for (let scanned = 0; scanned < maxScan;) {
    const batch = host.scanSeries(hint, after, scanBatch);
    for (const run of batch.runs) {
      after = { date: run.owner_date, series: run.series_id, idx: runIndices(run).last };
      scanned += 1;
      const parsed = runRecord(run);
      if (!requestMatches(request, parsed) || parsed.ownerDate === null) continue;
      const allowed =
        isOwner ||
        covering.some(
          (share) => grantAllows(share.grant, parsed) && sensitivityAllows(share, parsed),
        );
      readable.set(parsed.ownerDate, (readable.get(parsed.ownerDate) ?? true) && allowed);
    }
    if (!batch.more) break;
    // Too many runs to judge: show nothing rather than guess.
    if (scanned >= maxScan) return [];
  }
  const days = lateUseDays(host.sql, start, end).filter(
    // The evening's own records must exist and be readable; the next morning's, if any.
    ({ date }) => readable.get(date) === true && readable.get(addDays(date, 1)) !== false,
  );
  if (!isOwner && days.length > 0)
    logAccess(
      host.sql,
      {
        viewer: viewer.account,
        principal: viewer.principal,
        clientKind: viewer.client.kind,
        clientName: viewer.client.name,
        operation: 'records',
        categories: ['screen_time'],
        firstDate: days[0]?.date ?? null,
        lastDate: days.at(-1)?.date ?? null,
        records: days.length,
        artifacts: 0,
        shareIds: covering.map((s) => s.shareId),
      },
      nowMs,
    );
  return days;
}
