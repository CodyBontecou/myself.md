/**
 * myself.md Cloud sharing v1 (`healthmd.data_share`): who may read which records.
 *
 * A port of health-md `packages/contracts/proposals/cloud-sharing-v1/reference.py`. It must
 * reproduce `docs/cloud/vectors/cloud-sharing-v1.json` exactly (`npm run verify:data-share`).
 * If a vector and this file disagree, fix the bug in both places, never only here.
 *
 * Pure: no I/O, no clock. Every caller passes `now`. Parsers throw `DataShareError` on any
 * invalid input, so a malformed share or request fails closed.
 */

import { sorted } from './collections.js';

const dataShareSchema = 'healthmd.data_share';
const grantSchema = 'healthmd.agent_data_grant';
const schemaVersion = 1;

/** @typedef {'reproductive_health'|'mental_health'|'symptoms'|'clinical'|'medications'|'location'} SensitiveClass */
/** Frozen v1 classes. A share must opt in to every class a record carries. */
export const sensitiveClasses = /** @type {ReadonlySet<SensitiveClass>} */ (
  new Set([
    'reproductive_health',
    'mental_health',
    'symptoms',
    'clinical',
    'medications',
    'location',
  ])
);
/** @typedef {'health_md'|'whereday'|'screentime_md'} UploadApp */
const uploadApps = /** @type {ReadonlySet<UploadApp>} */ (
  new Set(['health_md', 'whereday', 'screentime_md'])
);
/** @typedef {'common'|'lossless'} DetailLevel */
const detailLevels = new Set(['common', 'lossless']);
const maxIdentifiers = 512;
/** A share's metric selection has no count limit: a share may name every metric. */
const noLimit = Number.POSITIVE_INFINITY;
const maxSourceIds = 128;
/** Upload credentials stop working after this many microseconds without use (30 days). */
const uploadTokenInactivityMicros = 30 * 86_400_000_000;

export class DataShareError extends Error {
  name = 'DataShareError';
}
/** @param {string} message @returns {never} */
function invalid(message) {
  throw new DataShareError(message);
}

// ---------------------------------------------------------------- parsing

/**
 * Parse JSON, rejecting duplicate object keys (as the reference's `strict_json`). `JSON.parse`
 * keeps the last duplicate silently, which would let two readers disagree about one document.
 * @param {string} text
 * @returns {unknown}
 */
export function strictJson(text) {
  let at = 0;
  const space = () => {
    while (at < text.length && ' \t\n\r'.includes(text.charAt(at))) at += 1;
  };
  /** @returns {unknown} */
  const value = () => {
    space();
    const char = text.charAt(at);
    if (char === '{') {
      at += 1;
      /** @type {Record<string, unknown>} */
      const object = {};
      const keys = new Set();
      space();
      if (text.charAt(at) === '}') {
        at += 1;
        return object;
      }
      for (;;) {
        space();
        if (text.charAt(at) !== '"') invalid('invalid JSON');
        const key = /** @type {string} */ (scalar());
        if (keys.has(key)) invalid('duplicate field');
        keys.add(key);
        space();
        if (text.charAt(at) !== ':') invalid('invalid JSON');
        at += 1;
        Object.defineProperty(object, key, {
          value: value(),
          enumerable: true,
          writable: true,
          configurable: true,
        });
        space();
        if (text.charAt(at) === ',') {
          at += 1;
          continue;
        }
        if (text.charAt(at) !== '}') invalid('invalid JSON');
        at += 1;
        return object;
      }
    }
    if (char === '[') {
      at += 1;
      /** @type {unknown[]} */
      const array = [];
      space();
      if (text.charAt(at) === ']') {
        at += 1;
        return array;
      }
      for (;;) {
        array.push(value());
        space();
        if (text.charAt(at) === ',') {
          at += 1;
          continue;
        }
        if (text.charAt(at) !== ']') invalid('invalid JSON');
        at += 1;
        return array;
      }
    }
    return scalar();
  };
  // Strings, numbers and literals are delegated to JSON.parse one token at a time.
  const scalar = () => {
    const match =
      /^(?:"(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null)/.exec(
        text.slice(at),
      );
    if (!match) invalid('invalid JSON');
    at += match[0].length;
    try {
      // JSON.parse also rejects raw control characters inside strings.
      return /** @type {unknown} */ (JSON.parse(match[0]));
    } catch {
      return invalid('invalid JSON');
    }
  };
  const result = value();
  space();
  if (at !== text.length) invalid('invalid JSON');
  return result;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/**
 * @param {unknown} value
 * @param {readonly string[]} required
 * @param {readonly string[]} [optional]
 * @returns {Record<string, unknown>}
 */
function exactObject(value, required, optional = []) {
  if (!isObject(value)) invalid('expected object');
  const keys = Object.keys(value);
  const allowed = new Set([...required, ...optional]);
  if (!required.every((key) => Object.hasOwn(value, key)) || !keys.every((k) => allowed.has(k)))
    invalid('invalid fields');
  return value;
}
/** @param {unknown} value */
function isAllAvailable(value) {
  return isObject(value) && Object.keys(value).length === 1 && value.type === 'all_available';
}
/** Milliseconds for a UTC civil time; `Date.UTC` would map years 0-99 to 1900-1999.
 * @param {number} year @param {number} month @param {number} day @param {number} [hour] @param {number} [minute] @param {number} [second] */
function utc(year, month, day, hour = 0, minute = 0, second = 0) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return date;
}
/** Year 1 or later and a day that exists, as the reference's `date.fromisoformat`.
 * @param {number} year @param {number} month @param {number} day */
function realDay(year, month, day) {
  const date = utc(year, month, day);
  return (
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}
/**
 * A civil date `YYYY-MM-DD`. Returned unchanged: ISO dates compare correctly as strings.
 * @param {unknown} value
 * @returns {string}
 */
export function civilDate(value) {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!match || !realDay(Number(match[1]), Number(match[2]), Number(match[3])))
    invalid('invalid civil date');
  return /** @type {string} */ (value);
}
/**
 * An RFC 3339 instant with an explicit offset, as microseconds since the epoch (UTC).
 * Microseconds keep the reference's precision; the value stays a safe integer until year 2255.
 * @param {unknown} value
 * @returns {number}
 */
export function instant(value) {
  const match =
    typeof value === 'string'
      ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(
          value,
        )
      : null;
  if (!match) invalid('invalid instant');
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const offsetHours = Number(match[10] ?? 0);
  const offsetMinutes = Number(match[11] ?? 0);
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined ||
    !realDay(year, month, day) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHours > 23 ||
    offsetMinutes > 59
  )
    invalid('invalid instant');
  const fraction = Number((match[7] ?? '').slice(0, 6).padEnd(6, '0'));
  const offset = (match[9] === '-' ? -1 : 1) * (offsetHours * 60 + offsetMinutes) * 60_000;
  const millis = utc(year, month, day, hour, minute, second).getTime() - offset;
  return millis * 1000 + fraction;
}
/** @param {string} value Code points, as the reference counts them. */
function length(value) {
  return [...value].length;
}
/**
 * @param {unknown} values
 * @param {number} [limit]
 * @returns {string[]}
 */
function identifiers(values, limit = maxIdentifiers) {
  if (
    !Array.isArray(values) ||
    values.length === 0 ||
    values.length > limit ||
    new Set(values).size !== values.length ||
    !values.every((v) => typeof v === 'string' && length(v) > 0 && length(v) <= 512)
  )
    invalid('invalid identifiers');
  return /** @type {string[]} */ (values);
}
/** @param {unknown} value @returns {string} */
function accountId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value))
    invalid('invalid account id');
  return value;
}

// ---------------------------------------------------------------- selections

/** @typedef {{kind:'all_available'}|{kind:'explicit',values:ReadonlySet<string>}} IdSelection */
/** @typedef {{kind:'all_available'}|{kind:'exact',start:string,end:string}} DateSelection */
/** @typedef {{kind:'all_available'}|{kind:'exact',start:number,end:number}} TimeSelection */

/** @type {{kind:'all_available'}} */
const all = Object.freeze({ kind: 'all_available' });

/** @param {unknown} value @param {'metric_ids'|'source_ids'} field @returns {IdSelection} */
function idSelection(value, field) {
  if (isAllAvailable(value)) return all;
  const object = exactObject(value, ['type', field]);
  if (object.type !== 'explicit') invalid('invalid selection');
  return {
    kind: 'explicit',
    values: new Set(identifiers(object[field], field === 'metric_ids' ? noLimit : maxSourceIds)),
  };
}
/** @param {unknown} value @returns {DateSelection} */
function dateSelection(value) {
  if (isAllAvailable(value)) return all;
  const object = exactObject(value, ['type', 'start_date', 'end_date']);
  if (object.type !== 'exact') invalid('invalid date selection');
  const start = civilDate(object.start_date);
  const end = civilDate(object.end_date);
  if (start > end) invalid('invalid date range');
  return { kind: 'exact', start, end };
}
/** @param {unknown} value @returns {TimeSelection} */
function timeSelection(value) {
  if (isAllAvailable(value)) return all;
  const object = exactObject(value, ['type', 'start_inclusive', 'end_exclusive']);
  if (object.type !== 'exact') invalid('invalid time selection');
  const start = instant(object.start_inclusive);
  const end = instant(object.end_exclusive);
  if (start >= end) invalid('invalid time range');
  return { kind: 'exact', start, end };
}
/** @param {IdSelection} selection @param {string} value */
function has(selection, value) {
  return selection.kind === 'all_available' || selection.values.has(value);
}
/** @param {IdSelection} selection @param {readonly string[]} values */
function hasEvery(selection, values) {
  return values.length > 0 && values.every((value) => has(selection, value));
}
/** @param {DateSelection} selection @param {string|null} ownerDate */
function dateMatches(selection, ownerDate) {
  if (selection.kind === 'all_available') return true;
  return ownerDate !== null && selection.start <= ownerDate && ownerDate <= selection.end;
}
/** @param {TimeSelection} selection @param {number|null} startTime @param {number|null} endTime */
function timeMatches(selection, startTime, endTime) {
  if (selection.kind === 'all_available') return true;
  const start = startTime ?? endTime;
  if (start === null) return false;
  const end = endTime ?? start;
  if (end > start) return start < selection.end && end > selection.start;
  return selection.start <= start && start < selection.end;
}

// ---------------------------------------------------------------- grant, request, record

/** `healthmd.agent_data_grant` v1, unchanged.
 * @typedef {{metrics:IdSelection,sources:IdSelection,dates:DateSelection,times:TimeSelection,detailLevels:ReadonlySet<DetailLevel>,bulkDownload:boolean}} Grant */
/** The filter part of an `agent_data_query` v1 `records` operation.
 * @typedef {{metrics:IdSelection,sources:IdSelection,dates:DateSelection,times:TimeSelection,detailLevel:DetailLevel}} RecordRequest */
/** One indexed record. `sensitivity: null` means the metric registry does not classify it.
 * @typedef {{recordId:string,artifactId:string,metricIds:readonly string[],sourceId:string,detailLevel:DetailLevel,ownerDate:string|null,startTime:number|null,endTime:number|null,sensitivity:ReadonlySet<SensitiveClass>|null}} ShareRecord */

/** @param {unknown} value @returns {Grant} */
export function parseGrant(value) {
  const object = exactObject(value, [
    'schema',
    'schema_version',
    'metrics',
    'sources',
    'dates',
    'times',
    'detail_levels',
    'bulk_download',
  ]);
  if (object.schema !== grantSchema || object.schema_version !== schemaVersion)
    invalid('unsupported grant');
  const levels = object.detail_levels;
  if (
    !Array.isArray(levels) ||
    levels.length === 0 ||
    new Set(levels).size !== levels.length ||
    !levels.every((level) => detailLevels.has(level))
  )
    invalid('invalid detail levels');
  if (typeof object.bulk_download !== 'boolean') invalid('invalid bulk download');
  return {
    metrics: idSelection(object.metrics, 'metric_ids'),
    sources: idSelection(object.sources, 'source_ids'),
    dates: dateSelection(object.dates),
    times: timeSelection(object.times),
    detailLevels: new Set(/** @type {DetailLevel[]} */ (levels)),
    bulkDownload: object.bulk_download,
  };
}
/** @param {Grant} grant @param {ShareRecord} record */
export function grantAllows(grant, record) {
  return (
    grant.detailLevels.has(record.detailLevel) &&
    hasEvery(grant.metrics, record.metricIds) &&
    has(grant.sources, record.sourceId) &&
    dateMatches(grant.dates, record.ownerDate) &&
    timeMatches(grant.times, record.startTime, record.endTime)
  );
}
/** Agent Data v1 bulk rule: whole artifacts only under an unrestricted grant with bulk download.
 * @param {Grant} grant */
function allowsFullArtifacts(grant) {
  return (
    grant.bulkDownload &&
    grant.metrics.kind === 'all_available' &&
    grant.sources.kind === 'all_available' &&
    grant.dates.kind === 'all_available' &&
    grant.times.kind === 'all_available' &&
    grant.detailLevels.size === detailLevels.size
  );
}
/** @param {unknown} value @returns {RecordRequest} */
export function parseRecordRequest(value) {
  const object = exactObject(value, ['metrics', 'sources', 'dates', 'times', 'detail_level']);
  if (typeof object.detail_level !== 'string' || !detailLevels.has(object.detail_level))
    invalid('invalid detail level');
  return {
    metrics: idSelection(object.metrics, 'metric_ids'),
    sources: idSelection(object.sources, 'source_ids'),
    dates: dateSelection(object.dates),
    times: timeSelection(object.times),
    detailLevel: /** @type {DetailLevel} */ (object.detail_level),
  };
}
/** @param {RecordRequest} request @param {ShareRecord} record */
export function requestMatches(request, record) {
  return (
    record.detailLevel === request.detailLevel &&
    hasEvery(request.metrics, record.metricIds) &&
    has(request.sources, record.sourceId) &&
    dateMatches(request.dates, record.ownerDate) &&
    timeMatches(request.times, record.startTime, record.endTime)
  );
}
/** @param {unknown} value @returns {ShareRecord} */
export function parseRecord(value) {
  const object = exactObject(value, [
    'record_id',
    'artifact_id',
    'metric_ids',
    'source_id',
    'detail_level',
    'owner_date',
    'start_time',
    'end_time',
    'sensitivity',
  ]);
  const sensitivity = object.sensitivity;
  if (
    sensitivity !== null &&
    (!Array.isArray(sensitivity) ||
      new Set(sensitivity).size !== sensitivity.length ||
      !sensitivity.every((item) => sensitiveClasses.has(item)))
  )
    invalid('invalid sensitivity');
  if (typeof object.detail_level !== 'string' || !detailLevels.has(object.detail_level))
    invalid('invalid detail level');
  if (typeof object.record_id !== 'string' || typeof object.artifact_id !== 'string')
    invalid('invalid record id');
  if (typeof object.source_id !== 'string') invalid('invalid source id');
  return {
    recordId: object.record_id,
    artifactId: object.artifact_id,
    metricIds: identifiers(object.metric_ids),
    sourceId: object.source_id,
    detailLevel: /** @type {DetailLevel} */ (object.detail_level),
    ownerDate: object.owner_date === null ? null : civilDate(object.owner_date),
    startTime: object.start_time === null ? null : instant(object.start_time),
    endTime: object.end_time === null ? null : instant(object.end_time),
    sensitivity: sensitivity === null ? null : new Set(sensitivity),
  };
}

// ---------------------------------------------------------------- shares and directory

/** @typedef {{type:'person',account:string}|{type:'family',familyId:string}} Audience */
/** @typedef {{shareId:string,owner:string,audience:Audience,revision:number,expiresAt:number|null,grant:Grant,sensitiveClasses:ReadonlySet<SensitiveClass>}} DataShare */
/** One account as the family directory knows it. Never taken from a request.
 * @typedef {{familyId:string|null,guardian:string|null,consentAgeReached:boolean}} DirectoryAccount */
/** @typedef {ReadonlyMap<string, DirectoryAccount>} Directory */

/** @param {unknown} value @returns {Audience} */
function parseAudience(value) {
  if (isObject(value) && value.type === 'person') {
    const object = exactObject(value, ['type', 'account']);
    return { type: 'person', account: accountId(object.account) };
  }
  if (isObject(value) && value.type === 'family') {
    const object = exactObject(value, ['type', 'family_id']);
    return { type: 'family', familyId: accountId(object.family_id) };
  }
  return invalid('invalid audience');
}
/** @param {unknown} value @returns {DataShare} */
export function parseDataShare(value) {
  const object = exactObject(value, [
    'schema',
    'schema_version',
    'share_id',
    'owner',
    'audience',
    'revision',
    'expires_at',
    'grant',
    'sensitive_classes',
  ]);
  if (object.schema !== dataShareSchema || object.schema_version !== schemaVersion)
    invalid('unsupported data share');
  const owner = accountId(object.owner);
  const audience = parseAudience(object.audience);
  if (audience.type === 'person' && audience.account === owner)
    invalid('a share needs two different accounts');
  const revision = object.revision;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1)
    invalid('invalid revision');
  const classes = object.sensitive_classes;
  if (
    !Array.isArray(classes) ||
    new Set(classes).size !== classes.length ||
    !classes.every((item) => sensitiveClasses.has(item))
  )
    invalid('invalid sensitive classes');
  return {
    shareId: accountId(object.share_id),
    owner,
    audience,
    revision,
    expiresAt: object.expires_at === null ? null : instant(object.expires_at),
    grant: parseGrant(object.grant),
    sensitiveClasses: new Set(classes),
  };
}
/** @param {DataShare} share @param {ShareRecord} record */
export function sensitivityAllows(share, record) {
  // Unclassified metrics never ride along with "all": the owner must name them.
  if (record.sensitivity === null) return share.grant.metrics.kind !== 'all_available';
  for (const item of record.sensitivity) if (!share.sensitiveClasses.has(item)) return false;
  return true;
}
/** @param {unknown} value @returns {Directory} */
export function parseDirectory(value) {
  if (!isObject(value)) invalid('invalid directory');
  /** @type {Map<string, DirectoryAccount>} */
  const directory = new Map();
  for (const [key, item] of Object.entries(value)) {
    const object = exactObject(item, ['family_id', 'guardian', 'consent_age_reached']);
    if (typeof object.consent_age_reached !== 'boolean') invalid('invalid consent flag');
    directory.set(accountId(key), {
      familyId: object.family_id === null ? null : accountId(object.family_id),
      guardian: object.guardian === null ? null : accountId(object.guardian),
      consentAgeReached: object.consent_age_reached,
    });
  }
  return directory;
}

// ---------------------------------------------------------------- visibility

/**
 * Whether `share` is active and covers `viewer` at `now`.
 * @param {DataShare} share @param {Directory} directory @param {string} viewer @param {number} now
 */
function shareReaches(share, directory, viewer, now) {
  const ownerAccount = directory.get(share.owner);
  const viewerAccount = directory.get(viewer);
  if (!ownerAccount || !viewerAccount || viewer === share.owner) return false;
  if (share.expiresAt !== null && now >= share.expiresAt) return false;
  if (share.audience.type === 'person') {
    if (share.audience.account !== viewer) return false;
    // Below the age of digital consent, data arrives only from the viewer's own family.
    return (
      viewerAccount.consentAgeReached ||
      (viewerAccount.familyId !== null && viewerAccount.familyId === ownerAccount.familyId)
    );
  }
  // A family share covers current members only: leaving the family ends it at once.
  const family = share.audience.familyId;
  return ownerAccount.familyId === family && viewerAccount.familyId === family;
}
/**
 * Every share from `owner` that covers `viewer` now. Two shares for one owner and audience make
 * the store invalid: this throws instead of choosing one (fail closed).
 * @param {readonly DataShare[]} shares @param {Directory} directory @param {string} owner @param {string} viewer @param {number} now
 */
export function activeShares(shares, directory, owner, viewer, now) {
  const seen = new Set();
  for (const share of shares) {
    if (share.owner !== owner) continue;
    const key =
      share.audience.type === 'person'
        ? `person:${share.audience.account}`
        : `family:${share.audience.familyId}`;
    if (seen.has(key)) invalid('more than one share for one owner and audience');
    seen.add(key);
  }
  return shares.filter(
    (share) => share.owner === owner && shareReaches(share, directory, viewer, now),
  );
}
/**
 * The owner always; anyone else through any one active share that allows the record.
 * @param {ShareRecord} record @param {string} owner @param {string} viewer @param {readonly DataShare[]} shares @param {Directory} directory @param {number} now
 */
export function recordVisible(record, owner, viewer, shares, directory, now) {
  if (viewer === owner) return true;
  return activeShares(shares, directory, owner, viewer, now).some(
    (share) => grantAllows(share.grant, record) && sensitivityAllows(share, record),
  );
}
/** @param {string} a @param {string} b */
function byCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
/**
 * Record ids from `owner`'s store that `viewer` may read for `request`, sorted: the owner's
 * store, limited by the shares, limited by the request.
 * @param {readonly ShareRecord[]} store @param {string} owner @param {string} viewer @param {readonly DataShare[]} shares @param {Directory} directory @param {RecordRequest} request @param {number} now
 */
export function visibleRecords(store, owner, viewer, shares, directory, request, now) {
  if (viewer === owner)
    return sorted(
      store.filter((r) => requestMatches(request, r)).map((r) => r.recordId),
      byCodePoint,
    );
  const active = activeShares(shares, directory, owner, viewer, now);
  const ids = store
    .filter(
      (record) =>
        requestMatches(request, record) &&
        active.some(
          (share) => grantAllows(share.grant, record) && sensitivityAllows(share, record),
        ),
    )
    .map((r) => r.recordId);
  return sorted(ids, byCodePoint);
}
/**
 * Whole-artifact ids `viewer` may download byte for byte, sorted. One active share must allow
 * the whole artifact on its own: bulk access is never assembled from several shares.
 * @param {readonly ShareRecord[]} store @param {string} owner @param {string} viewer @param {readonly DataShare[]} shares @param {Directory} directory @param {number} now
 */
export function visibleArtifacts(store, owner, viewer, shares, directory, now) {
  const artifacts = sorted([...new Set(store.map((r) => r.artifactId))], byCodePoint);
  if (viewer === owner) return artifacts;
  const bulk = activeShares(shares, directory, owner, viewer, now).filter((share) =>
    allowsFullArtifacts(share.grant),
  );
  return artifacts.filter((artifact) =>
    bulk.some((share) =>
      store.every((r) => r.artifactId !== artifact || sensitivityAllows(share, r)),
    ),
  );
}

// ---------------------------------------------------------------- insights

/** A stored finding and the records it cites, one entry per owner.
 * @typedef {{insightId:string,inputs:ReadonlyArray<{owner:string,recordIds:readonly string[]}>}} Insight */

/** @param {unknown} value @returns {Insight} */
export function parseInsight(value) {
  const object = exactObject(value, ['insight_id', 'inputs']);
  if (typeof object.insight_id !== 'string') invalid('invalid insight id');
  const inputs = object.inputs;
  if (!Array.isArray(inputs) || inputs.length === 0) invalid('an insight cites at least one input');
  const parsed = inputs.map((item) => {
    const input = exactObject(item, ['owner', 'record_ids']);
    return { owner: accountId(input.owner), recordIds: identifiers(input.record_ids) };
  });
  if (new Set(parsed.map((input) => input.owner)).size !== parsed.length)
    invalid('one input per owner');
  return { insightId: object.insight_id, inputs: parsed };
}
/**
 * A finding is visible only if the viewer can read every record it cites, now. A cited record
 * that no longer exists hides the finding from everyone until it is recomputed.
 * @param {Insight} insight @param {string} viewer @param {ReadonlyMap<string, readonly ShareRecord[]>} stores @param {readonly DataShare[]} shares @param {Directory} directory @param {number} now
 */
export function insightVisible(insight, viewer, stores, shares, directory, now) {
  return insight.inputs.every(({ owner, recordIds }) => {
    const byId = new Map((stores.get(owner) ?? []).map((r) => [r.recordId, r]));
    return recordIds.every((recordId) => {
      const record = byId.get(recordId);
      return record !== undefined && recordVisible(record, owner, viewer, shares, directory, now);
    });
  });
}

// ---------------------------------------------------------------- authority

/** @typedef {'person'|'agent'|'upload_token'} Principal */
/** @typedef {'read'|'manage'|'ingest'} Operation */
/** @typedef {'share_widen'|'share_narrow'|'delete'} ManageAction */
/** @type {Readonly<Record<Principal, ReadonlySet<Operation>>>} */
const operations = {
  person: new Set(['read', 'manage']),
  // The person's own assistant over OAuth MCP, or an in-app or scheduled agent.
  agent: new Set(['read']),
  upload_token: new Set(['ingest']),
};
const manageActions = new Set(['share_widen', 'share_narrow', 'delete']);

/** @param {unknown} value @returns {value is Principal} */
function isPrincipal(value) {
  return value === 'person' || value === 'agent' || value === 'upload_token';
}
/** @param {unknown} principal @param {unknown} operation */
export function operationAllowed(principal, operation) {
  if (!isPrincipal(principal)) invalid('invalid principal');
  return operations[principal].has(/** @type {Operation} */ (operation));
}
/**
 * Who may change `owner`'s shares or delete `owner`'s data. Only a signed-in person, never an
 * agent or upload credential. Below the age of digital consent the guardian widens shares; the
 * child and the guardian may both narrow and delete. From that age on, only the owner.
 * @param {string} actor @param {unknown} principal @param {unknown} action @param {string} owner @param {Directory} directory
 */
export function mayManage(actor, principal, action, owner, directory) {
  if (!isPrincipal(principal) || typeof action !== 'string' || !manageActions.has(action))
    invalid('invalid management request');
  if (principal !== 'person') return false;
  const account = directory.get(owner);
  if (!account) return false;
  if (account.consentAgeReached) return actor === owner;
  const isGuardian = account.guardian !== null && actor === account.guardian;
  if (action === 'share_widen') return isGuardian;
  return isGuardian || actor === owner;
}

/** @typedef {{tokenHash:string,account:string,app:UploadApp,device:string,profile:string,lastUsedAt:number,revoked:boolean,deviceConnected:boolean}} UploadToken */

/** @param {unknown} value @returns {UploadToken} */
export function parseUploadToken(value) {
  const object = exactObject(value, [
    'token_hash',
    'account',
    'app',
    'device',
    'profile',
    'last_used_at',
    'revoked',
    'device_connected',
  ]);
  if (typeof object.token_hash !== 'string' || !/^[0-9a-f]{64}$/.test(object.token_hash))
    invalid('invalid token hash');
  if (typeof object.app !== 'string' || !uploadApps.has(/** @type {UploadApp} */ (object.app)))
    invalid('invalid app');
  if (typeof object.revoked !== 'boolean' || typeof object.device_connected !== 'boolean')
    invalid('invalid token flags');
  return {
    tokenHash: object.token_hash,
    account: accountId(object.account),
    app: /** @type {UploadApp} */ (object.app),
    device: accountId(object.device),
    profile: accountId(object.profile),
    lastUsedAt: instant(object.last_used_at),
    revoked: object.revoked,
    deviceConnected: object.device_connected,
  };
}
/**
 * Transport-level admission of one ingest request, before v1 receipt classification. The owner
 * always comes from the credential, never the manifest. Neither error is a receipt.
 * @param {readonly UploadToken[]} tokens @param {string|null} presentedHash @param {string} artifactApp @param {number} byteCount @param {number} usedBytes @param {number} quotaBytes @param {number} now
 * @returns {{outcome:'unauthorized'|'quota_exceeded',owner:null}|{outcome:'admit',owner:string}}
 */
export function classifyUpload(
  tokens,
  presentedHash,
  artifactApp,
  byteCount,
  usedBytes,
  quotaBytes,
  now,
) {
  if (!presentedHash) return { outcome: 'unauthorized', owner: null };
  const token = tokens.find((t) => t.tokenHash === presentedHash);
  if (
    !token ||
    token.revoked ||
    !token.deviceConnected ||
    token.app !== artifactApp ||
    now - token.lastUsedAt > uploadTokenInactivityMicros
  )
    return { outcome: 'unauthorized', owner: null };
  if (usedBytes + byteCount > quotaBytes) return { outcome: 'quota_exceeded', owner: null };
  return { outcome: 'admit', owner: token.account };
}

// ---------------------------------------------------------------- deletion

/** @typedef {{type:'all'}|{type:'dates',start:string,end:string}|{type:'metrics',metricIds:ReadonlySet<string>}} DeleteSelection */

/** @param {unknown} value @returns {DeleteSelection} */
export function parseDeleteSelection(value) {
  if (isObject(value) && Object.keys(value).length === 1 && value.type === 'all')
    return { type: 'all' };
  if (isObject(value) && value.type === 'dates') {
    const object = exactObject(value, ['type', 'start_date', 'end_date']);
    const start = civilDate(object.start_date);
    const end = civilDate(object.end_date);
    if (start > end) invalid('invalid date range');
    return { type: 'dates', start, end };
  }
  if (isObject(value) && value.type === 'metrics') {
    const object = exactObject(value, ['type', 'metric_ids']);
    return { type: 'metrics', metricIds: new Set(identifiers(object.metric_ids, noLimit)) };
  }
  return invalid('invalid delete selection');
}
/** @param {ShareRecord} record @param {DeleteSelection} selection */
export function deleteRemoves(record, selection) {
  if (selection.type === 'all') return true;
  if (selection.type === 'dates')
    return (
      record.ownerDate !== null &&
      selection.start <= record.ownerDate &&
      record.ownerDate <= selection.end
    );
  // A record attributed to any deleted metric goes, even if it also carries others.
  return record.metricIds.some((id) => selection.metricIds.has(id));
}
/**
 * @param {readonly ShareRecord[]} store @param {DeleteSelection} selection
 * @returns {{remaining:ShareRecord[],removed:string[]}}
 */
export function applyDelete(store, selection) {
  const removed = sorted(
    store.filter((r) => deleteRemoves(r, selection)).map((r) => r.recordId),
    byCodePoint,
  );
  const gone = new Set(removed);
  return { remaining: store.filter((r) => !gone.has(r.recordId)), removed };
}
