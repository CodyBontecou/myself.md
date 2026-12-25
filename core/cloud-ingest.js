// myself.md Cloud ingest: the phone-to-store wire rules from docs/cloud/app-api.md.
// Health.md keeps healthmd.agent_data_ingest v1 unchanged; Whereday and screentime.md use
// myselfmd.app_data_ingest v1, which has the same fields and grammar with other kinds and
// platforms. Receipts are healthmd.agent_ingest_response v1. Pure: no I/O, no hashing.

/** @typedef {'health_md'|'whereday'|'screentime_md'} CloudApp */
/** @typedef {'truncated'|'transient'|'checksum_invalid'|'manifest_incomplete'} RejectionCode */
/** @typedef {{type:'complete'}|{type:'partial',finalized:true,covered_owner_dates:string[]}} Completeness */
/** @typedef {{schema:string,schema_version:1,artifact_kind:string,platform:string,artifact_schema:string,artifact_schema_version:number,owner_date:string,physical_format:'json'|'ndjson',media_type:string,byte_count:number,sha256:string,record_count?:number,completeness:Completeness}} IngestManifest */
/** @typedef {{revision_id:string,completeness:Completeness,sequence:number}} StoredRevision */
/** @typedef {{owner_date:string,authoritative:{revision_id:string,completeness:Completeness},complete_revision_present:boolean,partial_revision_present:boolean}} PartitionView */

const maxArtifactBytes = 64 * 1024 * 1024;
/** Manifest line plus overhead allowed on top of the artifact (Agent Data v1 transport). */
const maxManifestBytes = 64 * 1024;
const uploadIdleDays = 30;
const maxIdentifierChars = 128;
const maxCoveredDates = 400;

const healthKinds = ['health_data_daily', 'external_provider_daily', 'raw_snapshot', 'raw_changes'];
/** Every manifest schema and what it allows. A kind belongs to exactly one app. */
const manifestSchemas = {
  'healthmd.agent_data_ingest': {
    kinds: Object.fromEntries(
      healthKinds.map((kind) => [
        kind,
        {
          app: /** @type {CloudApp} */ ('health_md'),
          platforms: ['apple', 'android'],
          formats: ['json', 'ndjson'],
          artifactSchema: null,
          complete: kind.startsWith('raw_'),
        },
      ]),
    ),
  },
  'myselfmd.app_data_ingest': {
    kinds: {
      whereday_visits_daily: {
        app: /** @type {CloudApp} */ ('whereday'),
        platforms: ['apple', 'android'],
        formats: ['json'],
        artifactSchema: 'whereday.visits',
        complete: false,
      },
      whereday_points_daily: {
        app: /** @type {CloudApp} */ ('whereday'),
        platforms: ['apple', 'android'],
        formats: ['json'],
        artifactSchema: 'whereday.points',
        complete: false,
      },
      screentime_device_day: {
        app: /** @type {CloudApp} */ ('screentime_md'),
        platforms: ['apple', 'android', 'macos'],
        formats: ['json'],
        artifactSchema: 'screentime.md.device-day',
        complete: false,
      },
    },
  },
};
/** @type {Record<string, {app:CloudApp}>} */
const kinds = Object.assign({}, ...Object.values(manifestSchemas).map((schema) => schema.kinds));

/** The app that may upload an artifact kind, or null for an unknown kind.
 * @param {unknown} kind @returns {CloudApp|null} */
export function appOfKind(kind) {
  return typeof kind === 'string' && Object.hasOwn(kinds, kind) ? (kinds[kind]?.app ?? null) : null;
}

/** Split one request body into its manifest line and artifact bytes. Returns null when no
 * newline ends a manifest within the allowed manifest size.
 * @param {Uint8Array} body */
export function splitUpload(body) {
  const end = body.subarray(0, maxManifestBytes).indexOf(10);
  if (end < 0) return null;
  return { manifestLine: body.subarray(0, end), artifact: body.subarray(end + 1) };
}

/** The artifact kind's app, read loosely before strict validation so the credential check can
 * run first. Null when the line isn't a JSON object with a known kind.
 * @param {string} line */
export function declaredApp(line) {
  try {
    const value = /** @type {unknown} */ (JSON.parse(line));
    return value && typeof value === 'object' && 'artifact_kind' in value
      ? appOfKind(value.artifact_kind)
      : null;
  } catch {
    return null;
  }
}

/** Strictly parse one manifest line under the gateway policy: an explicitly unfinalized
 * partial is `transient`; any other invalid shape is `manifest_incomplete`.
 * @param {string} line
 * @returns {{ok:true,manifest:IngestManifest,app:CloudApp}|{ok:false,code:RejectionCode}} */
export function parseManifest(line) {
  /** @type {unknown} */
  let value;
  try {
    if (hasDuplicateKeys(line)) return { ok: false, code: 'manifest_incomplete' };
    value = JSON.parse(line);
  } catch {
    return { ok: false, code: 'manifest_incomplete' };
  }
  if (!isObject(value)) return { ok: false, code: 'manifest_incomplete' };
  const completeness = value.completeness;
  if (isObject(completeness) && completeness.type === 'partial' && completeness.finalized === false)
    return { ok: false, code: 'transient' };
  const manifest = validManifest(value);
  return manifest
    ? { ok: true, manifest, app: /** @type {CloudApp} */ (appOfKind(manifest.artifact_kind)) }
    : { ok: false, code: 'manifest_incomplete' };
}

const required = [
  'schema',
  'schema_version',
  'artifact_kind',
  'platform',
  'artifact_schema',
  'artifact_schema_version',
  'owner_date',
  'physical_format',
  'media_type',
  'byte_count',
  'sha256',
  'completeness',
];

/** @param {Record<string, unknown>} value @returns {IngestManifest|null} */
function validManifest(value) {
  const keys = Object.keys(value);
  if (
    !required.every((key) => keys.includes(key)) ||
    !keys.every((key) => required.includes(key) || key === 'record_count')
  )
    return null;
  const schema = typeof value.schema === 'string' ? value.schema : '';
  if (!Object.hasOwn(manifestSchemas, schema) || value.schema_version !== 1) return null;
  /** @type {Record<string, {platforms:string[],formats:string[],artifactSchema:string|null,complete:boolean}>} */
  const allowed = manifestSchemas[/** @type {keyof typeof manifestSchemas} */ (schema)].kinds;
  const kind = typeof value.artifact_kind === 'string' ? value.artifact_kind : '';
  const rule = Object.hasOwn(allowed, kind) ? allowed[kind] : null;
  if (!rule) return null;
  if (typeof value.platform !== 'string' || !rule.platforms.includes(value.platform)) return null;
  if (typeof value.physical_format !== 'string' || !rule.formats.includes(value.physical_format))
    return null;
  if (!identifier(value.artifact_schema) || !identifier(value.media_type)) return null;
  if (rule.artifactSchema && value.artifact_schema !== rule.artifactSchema) return null;
  if (!positiveInteger(value.artifact_schema_version)) return null;
  if (rule.artifactSchema && value.artifact_schema_version !== 1) return null;
  if (rule.artifactSchema && value.media_type !== 'application/json') return null;
  if (!strictDate(value.owner_date)) return null;
  if (!positiveInteger(value.byte_count) || Number(value.byte_count) > maxArtifactBytes)
    return null;
  if (typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.sha256)) return null;
  if ('record_count' in value && !positiveInteger(value.record_count)) return null;
  const completeness = validCompleteness(value.completeness);
  if (!completeness || (rule.complete && completeness.type !== 'complete')) return null;
  return /** @type {IngestManifest} */ ({ ...value, completeness });
}

/** @param {unknown} value @returns {Completeness|null} */
function validCompleteness(value) {
  if (!isObject(value)) return null;
  const keys = Object.keys(value);
  if (value.type === 'complete') return keys.length === 1 ? { type: 'complete' } : null;
  if (value.type !== 'partial' || keys.length !== 3 || value.finalized !== true) return null;
  const dates = value.covered_owner_dates;
  if (
    !Array.isArray(dates) ||
    dates.length < 1 ||
    dates.length > maxCoveredDates ||
    !dates.every(strictDate) ||
    new Set(dates).size !== dates.length
  )
    return null;
  return { type: 'partial', finalized: true, covered_owner_dates: dates.map(String) };
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** @param {unknown} value */
function identifier(value) {
  return typeof value === 'string' && value.length > 0 && [...value].length <= maxIdentifierChars;
}
/** @param {unknown} value */
function positiveInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
/** A real calendar date written YYYY-MM-DD.
 * @param {unknown} value */
function strictDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** True when any JSON object in `text` repeats a key. JSON.parse keeps the last value silently;
 * the v1 manifest grammar rejects duplicates. Assumes otherwise well-formed JSON; malformed text
 * is left for JSON.parse to reject.
 * @param {string} text */
export function hasDuplicateKeys(text) {
  /** @type {Array<Set<string>|null>} */
  const stack = [];
  let expectKey = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      let end = index + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      const top = stack.at(-1);
      if (expectKey && top) {
        const key = /** @type {string} */ (JSON.parse(text.slice(index, end + 1)));
        if (top.has(key)) return true;
        top.add(key);
        expectKey = false;
      }
      index = end;
    } else if (char === '{') {
      stack.push(new Set());
      expectKey = true;
    } else if (char === '[') {
      stack.push(null);
      expectKey = false;
    } else if (char === '}' || char === ']') {
      stack.pop();
    } else if (char === ',') {
      expectKey = stack.at(-1) instanceof Set;
    }
  }
  return false;
}

/** @param {StoredRevision[]} list */
function newest(list) {
  return list.reduce(
    (/** @type {StoredRevision|null} */ best, revision) =>
      !best || revision.sequence > best.sequence ? revision : best,
    null,
  );
}

/** v1 promotion inside one partition: the newest complete revision, else the newest partial.
 * A partial never displaces a complete revision.
 * @param {StoredRevision[]} revisions */
export function authoritativeRevision(revisions) {
  return (
    newest(revisions.filter((revision) => revision.completeness.type === 'complete')) ??
    newest(revisions)
  );
}

/** The receipt's view of one partition, or null when it holds no revision.
 * @param {string} ownerDate @param {StoredRevision[]} revisions @returns {PartitionView|null} */
export function partitionView(ownerDate, revisions) {
  const authoritative = authoritativeRevision(revisions);
  if (!authoritative) return null;
  return {
    owner_date: ownerDate,
    authoritative: {
      revision_id: authoritative.revision_id,
      completeness: authoritative.completeness,
    },
    complete_revision_present: revisions.some((r) => r.completeness.type === 'complete'),
    partial_revision_present: revisions.some((r) => r.completeness.type === 'partial'),
  };
}

/** @param {IngestManifest} manifest @param {PartitionView} partition */
export function acceptedReceipt(manifest, partition) {
  return {
    schema: 'healthmd.agent_ingest_response',
    schema_version: 1,
    outcome: 'accepted',
    stored: {
      revision_id: manifest.sha256,
      byte_count: manifest.byte_count,
      completeness: manifest.completeness,
    },
    partition,
  };
}

/** @param {RejectionCode} code @param {PartitionView|null} [partition] */
export function rejectedReceipt(code, partition = null) {
  return {
    schema: 'healthmd.agent_ingest_response',
    schema_version: 1,
    outcome: 'rejected',
    rejection: { code },
    ...(partition ? { partition } : {}),
  };
}

/** Classify verified artifact bytes against an accepted manifest, before promotion.
 * Length differs from byte_count: truncated. Digest differs: checksum_invalid.
 * @param {IngestManifest} manifest @param {number} byteLength @param {string} sha256
 * @returns {RejectionCode|null} */
export function artifactRejection(manifest, byteLength, sha256) {
  if (byteLength !== manifest.byte_count) return 'truncated';
  if (sha256 !== manifest.sha256) return 'checksum_invalid';
  return null;
}

/** @typedef {'signed_out'|'disconnected'|'wrong_app'|'storage_full'|'plan_inactive'|'app_plan_inactive'|'guardian_consent_required'|'history_limit'} TransportReason */

/** Health-free body of the transport errors; none is a receipt. A child's upload that needs a
 * guardian's verified consent (docs/cloud/child-data-law.md) links to the family page.
 * @param {'unauthorized'|'quota_exceeded'|'consent_required'|'history_limit'} error @param {TransportReason} reason @param {string} origin */
export function transportError(error, reason, origin) {
  return {
    schema: 'myselfmd.transport_error',
    schema_version: 1,
    error,
    reason,
    fix_url: `${origin}/dashboard/${error === 'consent_required' ? 'family' : 'apps'}`,
  };
}

/** Why a known credential is refused, refining the contract's single `unauthorized` outcome.
 * The outcome itself comes from the contract's classify_upload.
 * @param {{revoked:boolean,device_connected:boolean,app:string,last_used_at:number}|null} credential
 * @param {CloudApp|null} artifactApp @param {number} now @returns {TransportReason|null} */
export function unauthorizedReason(credential, artifactApp, now) {
  if (!credential) return 'signed_out';
  if (!credential.device_connected) return 'disconnected';
  if (credential.revoked || now - credential.last_used_at > uploadIdleDays * 86_400_000)
    return 'signed_out';
  if (artifactApp && credential.app !== artifactApp) return 'wrong_app';
  return null;
}
