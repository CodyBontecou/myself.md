// Agent Data v1 record indexing: splits one stored artifact into records (record id preimage,
// metric ids, source id, locator, owner date, times). Health.md artifacts follow the reference
// directory reader exactly (health-md apps/cli/crates/healthmd-cli/src/mcp/data_backend.rs,
// checked against its output by scripts/verify-agent-data-records.js). Whereday and
// screentime.md artifacts use the rules in docs/cloud/app-api.md (Indexing).
// Pure: callers decode bytes as UTF-8 and hash the identity preimage.

/** @typedef {{type:'json_pointer',pointer:string}|{type:'ndjson_line',line:number}} RecordLocator */
/** @typedef {'common'|'lossless'} DetailLevel */
/**
 * @typedef {{
 *   locator: RecordLocator,
 *   metric_ids: string[],
 *   source_id: string,
 *   schema: string,
 *   schema_version: number|null,
 *   detail_level: DetailLevel,
 *   owner_date: string|null,
 *   start_time: string|null,
 *   end_time: string|null,
 *   capture_status: string,
 *   byte_length: number,
 * }} ParsedRecord
 * @typedef {{schemas:{schema:string,schema_version:number|null}[], capture_status:string, detail_levels:DetailLevel[], records:ParsedRecord[]}} ParsedArtifact
 */

const maxNdjsonLineBytes = 2 * 1_048_576;
const dailyReservedFields = new Set([
  'schema',
  'schema_version',
  'date',
  'type',
  'units',
  'unit_system',
  'raw_capture_status',
  'time_context',
  'metadata',
  'schemaProfile',
  'schemaVersion',
  'healthkit_record_archive',
]);
const startKeys = [
  'start_date',
  'startDate',
  'startTimeISO',
  'startTime',
  'start_time',
  'timestamp',
  'scheduledDate',
  'fetched_at',
  'observedAt',
];
const endKeys = ['end_date', 'endDate', 'endTimeISO', 'endTime', 'end_time'];

class Unindexable extends Error {}
/** @returns {never} */
function fail() {
  throw new Unindexable();
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** @param {unknown} value @returns {string|null} */
function str(value) {
  return typeof value === 'string' ? value : null;
}
/** serde_json `as_u64`. @param {unknown} value */
function u64(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
/** @param {unknown} value @param {string} pointer */
function at(value, pointer) {
  return jsonPointer(value, pointer);
}

/** Bytes of a string as UTF-8. @param {string} text */
export function utf8Length(text) {
  let length = 0;
  for (const char of text) {
    const code = /** @type {number} */ (char.codePointAt(0));
    length += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return length;
}

/** Order by Unicode code point, which equals UTF-8 byte order (Rust's String order).
 * @param {string} left @param {string} right */
function byCodePoint(left, right) {
  const a = [...left];
  const b = [...right];
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const difference =
      /** @type {number} */ (a[index]?.codePointAt(0)) -
      /** @type {number} */ (b[index]?.codePointAt(0));
    if (difference) return difference;
  }
  return a.length - b.length;
}

/** RFC 6901 lookup (serde_json `Value::pointer`). @param {unknown} document @param {string} pointer @returns {unknown} */
function jsonPointer(document, pointer) {
  if (pointer === '') return document;
  if (!pointer.startsWith('/')) return undefined;
  /** @type {unknown} */
  let current = document;
  for (const raw of pointer.slice(1).split('/')) {
    const token = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9]\d*)$/.test(token)) return undefined;
      current = current[Number(token)];
    } else if (isObject(current) && Object.hasOwn(current, token)) {
      current = current[token];
    } else return undefined;
    if (current === undefined) return undefined;
  }
  return current;
}

/** @param {string} value */
function escapePointer(value) {
  return value.replaceAll('~', '~0').replaceAll('/', '~1');
}

/** @param {number} value */
function pad(value) {
  return String(value).padStart(2, '0');
}

/** Days in a month. @param {number} year @param {number} month */
function daysIn(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
/** @param {number} year @param {number} month @param {number} day */
function formatDate(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** chrono `NaiveDate::parse_from_str(value, "%Y-%m-%d")`. @param {unknown} value @returns {string|null} */
function parseDate(value) {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value) : null;
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month)) return null;
  return formatDate(year, month, day);
}

/** Canonical UTC instant as chrono serializes `DateTime<Utc>` (AutoSi fraction, `Z`).
 * @param {number} seconds Unix seconds @param {number} nanos */
function formatInstant(seconds, nanos) {
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  if (year < 0 || year > 9999) return null;
  const fraction =
    nanos === 0
      ? ''
      : nanos % 1_000_000 === 0
        ? `.${String(nanos / 1_000_000).padStart(3, '0')}`
        : nanos % 1000 === 0
          ? `.${String(nanos / 1000).padStart(6, '0')}`
          : `.${String(nanos).padStart(9, '0')}`;
  return `${formatDate(year, date.getUTCMonth() + 1, date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}${fraction}Z`;
}

/** chrono `parse_instant` in the reference reader: RFC 3339 text, or `{epochSecond[Exact], nano}`.
 * @param {unknown} value @returns {string|null} */
export function parseInstant(value) {
  if (typeof value === 'string') {
    const match =
      /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/.exec(
        value,
      );
    if (!match) return null;
    const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
    if (
      year === undefined ||
      month === undefined ||
      day === undefined ||
      hour === undefined ||
      minute === undefined ||
      second === undefined ||
      month < 1 ||
      month > 12 ||
      day < 1 ||
      day > daysIn(year, month) ||
      hour > 23 ||
      minute > 59 ||
      second > 59
    )
      return null;
    const offsetHours = Number(match[10] ?? 0);
    const offsetMinutes = Number(match[11] ?? 0);
    if (offsetHours > 23 || offsetMinutes > 59) return null;
    const offset = (match[9] === '-' ? -1 : 1) * (offsetHours * 3600 + offsetMinutes * 60);
    const nanos = Number((match[7] ?? '').slice(0, 9).padEnd(9, '0'));
    const seconds =
      Date.UTC(year, month - 1, day, hour, minute, second) / 1000 - (match[8] ? 0 : offset);
    return formatInstant(seconds, nanos);
  }
  if (!isObject(value)) return null;
  const exact = str(value.epochSecondExact);
  const seconds =
    exact !== null && /^[+-]?\d+$/.test(exact)
      ? Number(exact)
      : typeof value.epochSecond === 'number' && Number.isSafeInteger(value.epochSecond)
        ? value.epochSecond
        : null;
  if (seconds === null || !Number.isSafeInteger(seconds)) return null;
  const nano = u64(value.nano) ?? 0;
  if (nano >= 1_000_000_000) return null;
  return formatInstant(seconds, nano);
}

/** @param {unknown} value @returns {[string|null, string|null]} */
function recordTimes(value) {
  if (!isObject(value)) return [null, null];
  /** @param {string[]} keys */
  const first = (keys) => {
    for (const key of keys) {
      const instant = parseInstant(value[key]);
      if (instant) return instant;
    }
    return null;
  };
  return [first(startKeys), first(endKeys)];
}

/** @param {ParsedArtifact} parsed @param {string} schema @param {number|null} version */
function pushSchema(parsed, schema, version) {
  if (parsed.schemas.some((item) => item.schema === schema && item.schema_version === version))
    return;
  parsed.schemas.push({ schema, schema_version: version });
  parsed.schemas.sort(
    (left, right) =>
      byCodePoint(left.schema, right.schema) ||
      (left.schema_version ?? -1) - (right.schema_version ?? -1),
  );
}
/** @param {ParsedArtifact} parsed @param {DetailLevel} level */
function addLevel(parsed, level) {
  if (!parsed.detail_levels.includes(level)) parsed.detail_levels.push(level);
  parsed.detail_levels.sort();
}
/** @param {string} current @param {string} next */
function mergeCaptureStatus(current, next) {
  if (current === 'partial' || next === 'partial') return 'partial';
  if (current === '') return next;
  if (current === 'complete' || next === 'complete') return 'complete';
  return next;
}

/** @returns {ParsedArtifact} */
function emptyParsed() {
  return { schemas: [], capture_status: '', detail_levels: [], records: [] };
}

/**
 * @param {Omit<ParsedRecord,'byte_length'|'start_time'|'end_time'>} fields
 * @param {unknown} value the record's JSON value
 * @param {[string|null,string|null]} [times]
 * @returns {ParsedRecord}
 */
function record(fields, value, times = recordTimes(value)) {
  return {
    ...fields,
    start_time: times[0],
    end_time: times[1],
    byte_length: utf8Length(JSON.stringify(value) ?? 'null'),
  };
}

// ---------------------------------------------------------------- Health.md JSON

/** @param {unknown} value */
function isDailyRecord(value) {
  return (
    isObject(value) &&
    typeof value.date === 'string' &&
    (value.schema === 'healthmd.health_data' || value.type === 'health-data')
  );
}

/** Object keys in serde_json's default (BTreeMap) order. @param {Record<string, unknown>} object */
function sortedKeys(object) {
  // oxlint-disable-next-line no-array-sort -- The array is a fresh copy owned here; ES2022 types do not include toSorted.
  return Object.keys(object).sort(byCodePoint);
}

/** @param {unknown} value @param {string} base @param {ParsedArtifact} parsed */
function indexDailyRecord(value, base, parsed) {
  if (!isObject(value)) fail();
  addLevel(parsed, 'common');
  const ownerDate = parseDate(value.date) ?? fail();
  const schema = str(value.schema) ?? 'healthmd.health_data';
  const version = u64(value.schema_version ?? value.schemaVersion);
  pushSchema(parsed, schema, version);
  const captureStatus = str(value.raw_capture_status) ?? 'legacy_unavailable';
  parsed.capture_status = mergeCaptureStatus(parsed.capture_status, captureStatus);
  for (const key of sortedKeys(value)) {
    if (dailyReservedFields.has(key)) continue;
    indexCommonValue(
      value[key],
      `${base}/${escapePointer(key)}`,
      schema,
      version,
      ownerDate,
      captureStatus,
      parsed.records,
    );
  }
  if (value.healthkit_record_archive !== undefined)
    indexHealthkitArchive(
      value.healthkit_record_archive,
      `${base}/healthkit_record_archive`,
      ownerDate,
      captureStatus,
      parsed,
    );
}

/**
 * @param {unknown} value @param {string} pointer @param {string} schema @param {number|null} version
 * @param {string} ownerDate @param {string} captureStatus @param {ParsedRecord[]} records
 */
function indexCommonValue(value, pointer, schema, version, ownerDate, captureStatus, records) {
  const fields = {
    metric_ids: [`${schema}#${pointer}`],
    source_id: schema,
    schema,
    schema_version: version,
    detail_level: /** @type {const} */ ('common'),
    owner_date: ownerDate,
    capture_status: captureStatus,
  };
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      records.push(
        record(
          { ...fields, locator: { type: 'json_pointer', pointer: `${pointer}/${index}` } },
          item,
        ),
      );
    });
  } else if (isObject(value)) {
    for (const key of sortedKeys(value))
      indexCommonValue(
        value[key],
        `${pointer}/${escapePointer(key)}`,
        schema,
        version,
        ownerDate,
        captureStatus,
        records,
      );
  } else if (value !== null) {
    records.push(
      record({ ...fields, locator: { type: 'json_pointer', pointer } }, value, [null, null]),
    );
  }
}

/** @param {unknown} value @param {string} fallback */
function healthkitMetricIds(value, fallback) {
  /** @type {string[]} */
  const ids = [];
  for (const pointer of [
    '/metric_attribution/direct_metric_ids',
    '/metric_attribution/dependency_metric_ids',
    '/selected_metric_ids',
  ]) {
    const list = at(value, pointer);
    if (Array.isArray(list))
      for (const metric of list)
        if (typeof metric === 'string') ids.push(`healthmd.healthkit_records#metric:${metric}`);
  }
  if (!ids.length) ids.push(`healthmd.healthkit_records#kind:${fallback}`);
  return ids;
}

/** @param {unknown} archive @param {string} base @param {string} ownerDate @param {string} fallbackStatus @param {ParsedArtifact} parsed */
function indexHealthkitArchive(archive, base, ownerDate, fallbackStatus, parsed) {
  if (!isObject(archive) || archive.schema !== 'healthmd.healthkit_records') fail();
  const schema = 'healthmd.healthkit_records';
  const version = u64(archive.schema_version);
  pushSchema(parsed, schema, version);
  addLevel(parsed, 'lossless');
  const captureStatus = str(archive.capture_status) ?? fallbackStatus;
  for (const [collection, fallback] of [
    ['records', 'record'],
    ['external_records', 'external_record'],
    ['medication_inventory', 'medications'],
  ]) {
    const values = archive[/** @type {string} */ (collection)];
    if (!Array.isArray(values)) continue;
    values.forEach((value, index) => {
      parsed.records.push(
        record(
          {
            locator: { type: 'json_pointer', pointer: `${base}/${collection}/${index}` },
            metric_ids: healthkitMetricIds(value, /** @type {string} */ (fallback)),
            source_id: schema,
            schema,
            schema_version: version,
            detail_level: 'lossless',
            owner_date: ownerDate,
            capture_status: captureStatus,
          },
          value,
        ),
      );
    });
  }
}

/** @param {unknown} value @param {string} pointer @param {ParsedArtifact} parsed */
function indexProviderRecord(value, pointer, parsed) {
  if (!isObject(value) || value.schema !== 'healthmd.external_provider_daily') fail();
  const schema = 'healthmd.external_provider_daily';
  const version = u64(value.schema_version);
  const provider = str(value.provider);
  if (!provider) fail();
  const ownerDate = parseDate(value.date);
  pushSchema(parsed, schema, version);
  addLevel(parsed, 'lossless');
  if (!Array.isArray(value.payloads)) return;
  value.payloads.forEach((payload, index) => {
    const name = (isObject(payload) ? str(payload.name) : null) ?? 'payload';
    parsed.records.push(
      record(
        {
          locator: { type: 'json_pointer', pointer: `${pointer}/payloads/${index}` },
          metric_ids: [`${schema}#provider:${provider}/payload:${name}`],
          source_id: `provider:${provider}`,
          schema,
          schema_version: version,
          detail_level: 'lossless',
          owner_date: ownerDate,
          capture_status: 'complete',
        },
        payload,
      ),
    );
  });
}

/** @param {Record<string, unknown>} value @returns {ParsedArtifact} */
function parseApiExport(value) {
  const failed = value.failed_date_details;
  /** @type {ParsedArtifact} */
  const parsed = {
    schemas: [
      {
        schema: str(value.schema) ?? 'healthmd.api_export',
        schema_version: u64(value.schema_version),
      },
    ],
    capture_status: Array.isArray(failed) && failed.length === 0 ? 'complete' : 'partial',
    detail_levels: ['common'],
    records: [],
  };
  if (!Array.isArray(value.records)) fail();
  value.records.forEach((daily, index) => {
    if (!isDailyRecord(daily)) fail();
    indexDailyRecord(daily, `/records/${index}`, parsed);
  });
  if (Array.isArray(value.external_records))
    value.external_records.forEach((external, index) => {
      indexProviderRecord(external, `/external_records/${index}`, parsed);
    });
  return parsed;
}

/** @param {string} schema @param {number|null} version @returns {ParsedArtifact} */
function rawParsed(schema, version) {
  return {
    schemas: [{ schema, schema_version: version }],
    capture_status: 'complete',
    detail_levels: ['lossless'],
    records: [],
  };
}

/** @param {Record<string, unknown>} value @returns {ParsedArtifact} */
function parseRawSnapshot(value) {
  const snapshotId = str(at(value, '/header/snapshotId'));
  if (
    at(value, '/manifest/status') !== 'COMPLETE' ||
    at(value, '/manifest/schema') !== 'healthmd.raw-snapshot.manifest' ||
    u64(at(value, '/header/version')) !== 1 ||
    u64(at(value, '/manifest/version')) !== 1 ||
    snapshotId === null ||
    snapshotId !== str(at(value, '/manifest/snapshotId'))
  )
    fail();
  const schema = 'healthmd.raw-snapshot';
  const parsed = rawParsed(schema, 1);
  if (!Array.isArray(value.records)) fail();
  if (u64(at(value, '/manifest/recordCount')) !== value.records.length) fail();
  value.records.forEach((item, index) => {
    const wireType = isObject(item) ? str(item.wireType) : null;
    if (!wireType) fail();
    const times = recordTimes(item);
    parsed.records.push(
      record(
        {
          locator: { type: 'json_pointer', pointer: `/records/${index}` },
          metric_ids: [`${schema}#wire:${wireType}`],
          source_id: schema,
          schema,
          schema_version: 1,
          detail_level: 'lossless',
          owner_date: times[0]?.slice(0, 10) ?? null,
          capture_status: 'complete',
        },
        item,
        times,
      ),
    );
  });
  return parsed;
}

/** @param {Record<string, unknown>} value @returns {ParsedArtifact} */
function parseRawChanges(value) {
  const header = (/** @type {string} */ field) => at(value, `/header/${field}`);
  const manifest = (/** @type {string} */ field) => at(value, `/manifest/${field}`);
  if (
    manifest('status') !== 'COMPLETE' ||
    manifest('schema') !== 'healthmd.raw-changes.manifest' ||
    u64(header('version')) !== 1 ||
    u64(manifest('version')) !== 1 ||
    str(header('archiveId')) === null ||
    str(header('chainId')) === null ||
    u64(header('sequence')) === null ||
    str(header('archiveId')) !== str(manifest('archiveId')) ||
    str(header('chainId')) !== str(manifest('chainId')) ||
    u64(header('sequence')) !== u64(manifest('sequence'))
  )
    fail();
  const schema = 'healthmd.raw-changes';
  const parsed = rawParsed(schema, 1);
  if (!Array.isArray(value.events)) fail();
  if (u64(manifest('eventCount')) !== value.events.length) fail();
  value.events.forEach((event, index) => {
    const item = isObject(event) && event.record !== undefined ? event.record : event;
    const wireType =
      (isObject(item) ? str(item.wireType) : null) ??
      (isObject(event) ? str(event.wireType) : null) ??
      'unknown_deletion';
    const [start, end] = recordTimes(item);
    const startTime = start ?? (isObject(event) ? parseInstant(event.observedAt) : null);
    parsed.records.push(
      record(
        {
          locator: { type: 'json_pointer', pointer: `/events/${index}` },
          metric_ids: [`${schema}#wire:${wireType}`],
          source_id: schema,
          schema,
          schema_version: 1,
          detail_level: 'lossless',
          owner_date: startTime?.slice(0, 10) ?? null,
          capture_status: 'complete',
        },
        event,
        [startTime, end],
      ),
    );
  });
  return parsed;
}

/** @param {unknown} value @returns {ParsedArtifact|null} */
function parseJsonArtifact(value) {
  if (isObject(value) && value.schema === 'healthmd.api_export') return parseApiExport(value);
  if (isDailyRecord(value)) {
    const parsed = emptyParsed();
    indexDailyRecord(value, '', parsed);
    return parsed;
  }
  if (isObject(value) && at(value, '/header/schema') === 'healthmd.raw-snapshot')
    return parseRawSnapshot(value);
  if (isObject(value) && at(value, '/header/schema') === 'healthmd.raw-changes')
    return parseRawChanges(value);
  if (Array.isArray(value) && value.every(isDailyRecord)) {
    const parsed = emptyParsed();
    value.forEach((daily, index) => indexDailyRecord(daily, `/${index}`, parsed));
    return parsed;
  }
  return null;
}

/** NDJSON lines as the reference reader splits them: `\n`-terminated, `\r` trimmed.
 * @param {string} text @returns {{text:string, bytes:number}[]} */
function ndjsonLines(text) {
  const parts = text.split('\n');
  if (parts.at(-1) === '') parts.pop();
  return parts.map((part, index) => {
    const terminated = index < parts.length - 1 || text.endsWith('\n');
    return {
      text: part.endsWith('\r') && terminated ? part.slice(0, -1) : part,
      bytes: utf8Length(part) + (terminated ? 1 : 0),
    };
  });
}

/** @param {string} text @returns {ParsedArtifact|null} */
function parseNdjsonArtifact(text) {
  const parsed = emptyParsed();
  let sawHeader = false;
  let sawManifest = false;
  /** @type {string|null} */
  let snapshotId = null;
  let recordCount = 0;
  let lineNumber = 0;
  for (const line of ndjsonLines(text)) {
    lineNumber += 1;
    if (line.bytes > maxNdjsonLineBytes || line.text === '' || sawManifest) fail();
    /** @type {unknown} */
    let value;
    try {
      value = JSON.parse(line.text);
    } catch {
      fail();
    }
    const kind = isObject(value) ? value.kind : undefined;
    if (!isObject(value)) fail();
    if (kind === 'header' && lineNumber === 1) {
      const header = value.header;
      if (header === undefined) fail();
      if (!isObject(header) || header.schema !== 'healthmd.raw-snapshot') return null;
      sawHeader = true;
      if (u64(header.version) !== 1) fail();
      snapshotId = str(header.snapshotId);
      if (snapshotId === null) fail();
      parsed.schemas.push({ schema: 'healthmd.raw-snapshot', schema_version: 1 });
      parsed.capture_status = 'complete';
      addLevel(parsed, 'lossless');
    } else if (kind === 'record' && sawHeader) {
      recordCount += 1;
      const item = value.record;
      if (item === undefined) fail();
      const wireType = isObject(item) ? str(item.wireType) : null;
      if (!wireType) fail();
      const times = recordTimes(item);
      parsed.records.push(
        record(
          {
            locator: { type: 'ndjson_line', line: lineNumber },
            metric_ids: [`healthmd.raw-snapshot#wire:${wireType}`],
            source_id: 'healthmd.raw-snapshot',
            schema: 'healthmd.raw-snapshot',
            schema_version: 1,
            detail_level: 'lossless',
            owner_date: times[0]?.slice(0, 10) ?? null,
            capture_status: 'complete',
          },
          item,
          times,
        ),
      );
    } else if (kind === 'issue' && sawHeader) {
      // Issues are not records.
    } else if (kind === 'manifest' && sawHeader) {
      const manifest = value.manifest;
      if (
        !isObject(manifest) ||
        manifest.schema !== 'healthmd.raw-snapshot.manifest' ||
        u64(manifest.version) !== 1 ||
        manifest.status !== 'COMPLETE' ||
        str(manifest.snapshotId) !== snapshotId ||
        u64(manifest.recordCount) !== recordCount
      )
        fail();
      sawManifest = true;
    } else fail();
  }
  if (!sawHeader || !sawManifest) fail();
  return parsed;
}

// ---------------------------------------------------------------- Whereday and screentime.md

/** @param {Record<string, unknown>} value @param {string} schema @param {number} version @param {string} ownerDate */
function parseWhereday(value, schema, version, ownerDate) {
  // Places and visits are the day's summary (common, shown by Summary shares); the GPS trail
  // is full detail only (lossless).
  /** @type {DetailLevel} */
  const level = schema === 'whereday.points' ? 'lossless' : 'common';
  /** @type {ParsedArtifact} */
  const parsed = {
    schemas: [{ schema, schema_version: version }],
    capture_status: 'complete',
    detail_levels: [level],
    records: [],
  };
  const base = {
    source_id: schema,
    schema,
    schema_version: version,
    detail_level: level,
    owner_date: ownerDate,
    capture_status: 'complete',
  };
  /** @param {string} collection @param {string} metric @param {(item:Record<string, unknown>)=>[string|null,string|null]} times */
  const each = (collection, metric, times) => {
    const list = value[collection];
    if (list === undefined) return;
    if (!Array.isArray(list)) fail();
    list.forEach((item, index) => {
      if (!isObject(item)) fail();
      parsed.records.push(
        record(
          {
            ...base,
            locator: { type: 'json_pointer', pointer: `/${collection}/${index}` },
            metric_ids: [`${schema}#${metric}`],
          },
          item,
          times(item),
        ),
      );
    });
  };
  if (schema === 'whereday.visits') {
    each('places', 'place', () => [null, null]);
    each('visits', 'visit', (item) => [
      parseInstant(item.arrivedAt),
      parseInstant(item.departedAt),
    ]);
  } else each('points', 'point', (item) => [parseInstant(item.timestamp), null]);
  return parsed;
}

/** @param {Record<string, unknown>} value @param {number} version @param {string} ownerDate */
function parseScreentime(value, version, ownerDate) {
  const schema = 'screentime.md.device-day';
  /** @type {ParsedArtifact} */
  const parsed = {
    schemas: [{ schema, schema_version: version }],
    capture_status: value.partial === true ? 'partial' : 'complete',
    detail_levels: ['common'],
    records: [],
  };
  if (value.records === undefined) return parsed;
  if (!Array.isArray(value.records)) fail();
  value.records.forEach((item, index) => {
    const type = isObject(item) ? str(item.type) : null;
    if (!isObject(item) || !type) fail();
    parsed.records.push(
      record(
        {
          locator: { type: 'json_pointer', pointer: `/records/${index}` },
          metric_ids: [`${schema}#${type}`],
          source_id: schema,
          schema,
          schema_version: version,
          detail_level: 'common',
          owner_date: ownerDate,
          capture_status: parsed.capture_status,
        },
        item,
        [parseInstant(item.start), parseInstant(item.end)],
      ),
    );
  });
  return parsed;
}

// ---------------------------------------------------------------- entry points

/**
 * Index one stored artifact. Returns null when the bytes aren't an indexable artifact (they
 * stay stored and readable as a whole artifact, with no records).
 * @param {{artifact_schema:string, artifact_schema_version:number, owner_date:string, physical_format:'json'|'ndjson'}} manifest
 * @param {string} text the artifact bytes decoded as UTF-8
 * @returns {ParsedArtifact|null}
 */
export function indexArtifact(manifest, text) {
  try {
    if (manifest.physical_format === 'ndjson') return finish(parseNdjsonArtifact(text));
    /** @type {unknown} */
    const value = JSON.parse(text);
    if (
      manifest.artifact_schema === 'whereday.visits' ||
      manifest.artifact_schema === 'whereday.points'
    )
      return isObject(value)
        ? finish(
            parseWhereday(
              value,
              manifest.artifact_schema,
              manifest.artifact_schema_version,
              manifest.owner_date,
            ),
          )
        : null;
    if (manifest.artifact_schema === 'screentime.md.device-day')
      return isObject(value)
        ? finish(parseScreentime(value, manifest.artifact_schema_version, manifest.owner_date))
        : null;
    return finish(parseJsonArtifact(value));
  } catch (error) {
    if (error instanceof Unindexable || error instanceof SyntaxError) return null;
    throw error;
  }
}

/** Sort and dedupe metric ids, as the reference does before hashing. @param {ParsedArtifact|null} parsed */
function finish(parsed) {
  if (!parsed) return null;
  for (const item of parsed.records)
    // oxlint-disable-next-line no-array-sort -- The array is a fresh copy owned here; ES2022 types do not include toSorted.
    item.metric_ids = [...new Set(item.metric_ids)].sort(byCodePoint);
  return parsed;
}

/** The bytes hashed (SHA-256, hex) into a v1 record id.
 * @param {string} artifactId @param {RecordLocator} locator @param {readonly string[]} metricIds */
export function recordIdentity(artifactId, locator, metricIds) {
  const locatorJson =
    locator.type === 'json_pointer'
      ? JSON.stringify({ type: 'json_pointer', pointer: locator.pointer })
      : JSON.stringify({ type: 'ndjson_line', line: locator.line });
  return `healthmd.agent-data.record.v1\n${artifactId}${locatorJson}${JSON.stringify(metricIds)}`;
}

/**
 * `recordValue` for many records of one artifact: the text is parsed once, on first use.
 * @param {string} text @returns {(locator: RecordLocator) => unknown}
 */
export function recordValues(text) {
  /** @type {{json?: unknown, lines?: {text:string, bytes:number}[], failed?: boolean}} */
  const parsed = {};
  return (locator) => {
    try {
      if (parsed.failed) return undefined;
      if (locator.type === 'json_pointer') {
        if (!('json' in parsed)) parsed.json = JSON.parse(text);
        return jsonPointer(parsed.json, locator.pointer);
      }
      parsed.lines ??= ndjsonLines(text);
      const line = parsed.lines[locator.line - 1];
      if (!line) return undefined;
      const wrapper = /** @type {unknown} */ (JSON.parse(line.text));
      return isObject(wrapper) ? wrapper.record : undefined;
    } catch {
      if (locator.type === 'json_pointer') parsed.failed = true;
      return undefined;
    }
  };
}

/** A record's value from the artifact text, or undefined when the locator doesn't resolve.
 * @param {string} text @param {RecordLocator} locator @returns {unknown} */
export function recordValue(text, locator) {
  try {
    if (locator.type === 'json_pointer') return jsonPointer(JSON.parse(text), locator.pointer);
    const line = ndjsonLines(text)[locator.line - 1];
    if (!line) return undefined;
    const wrapper = /** @type {unknown} */ (JSON.parse(line.text));
    return isObject(wrapper) ? wrapper.record : undefined;
  } catch {
    return undefined;
  }
}
