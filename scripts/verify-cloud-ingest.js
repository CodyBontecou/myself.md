// Runtime checks for core/cloud-ingest.js against the frozen Agent Data v1 ingest fixtures and
// the manifest cases of the Rust reference gateway (health-md apps/cli .../mcp/ingest.rs).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  acceptedReceipt,
  appOfKind,
  artifactRejection,
  authoritativeRevision,
  declaredApp,
  hasDuplicateKeys,
  parseManifest,
  partitionView,
  rejectedReceipt,
  splitUpload,
  transportError,
  unauthorizedReason,
} from '../core/cloud-ingest.js';

const fixtures = new URL('./fixtures/agent-data-v1/', import.meta.url);
/** @param {string} name @returns {any} */
const fixture = (name) => JSON.parse(readFileSync(new URL(name, fixtures), 'utf8'));
/** @param {object} value */
const line = (value) => JSON.stringify(value);

// Every v1 request fixture parses, unchanged, as a Health.md manifest.
for (const name of readdirSync(fixtures).filter((file) => file.startsWith('ingest-request-'))) {
  const parsed = parseManifest(line(fixture(name)));
  assert.ok(parsed.ok, name);
  assert.equal(parsed.ok && parsed.app, 'health_md', name);
}

const complete = fixture('ingest-request-complete.json');
const partial = fixture('ingest-request-partial.json');
/** @param {object} base @param {Record<string, unknown>} overrides */
const withFields = (base, overrides) => line({ ...base, ...overrides });

const rejected = [
  withFields(complete, { schema: 'healthmd.other' }),
  withFields(complete, { schema_version: 2 }),
  withFields(complete, { schema_version: '1' }),
  withFields(complete, { extra: null }),
  withFields(complete, { artifact_kind: 'embedded_records' }),
  withFields(complete, { platform: 'watchos' }),
  withFields(complete, { physical_format: 'xml' }),
  withFields(complete, { artifact_schema: '' }),
  withFields(complete, { artifact_schema: 'x'.repeat(129) }),
  withFields(complete, { artifact_schema_version: 0 }),
  withFields(complete, { media_type: '' }),
  withFields(complete, { media_type: 'x'.repeat(129) }),
  withFields(complete, { owner_date: '2026-3-15' }),
  withFields(complete, { owner_date: '2026-02-30' }),
  withFields(complete, { owner_date: 'not-a-date' }),
  withFields(complete, { byte_count: 0 }),
  withFields(complete, { byte_count: 67_108_865 }),
  withFields(complete, { byte_count: 1.5 }),
  withFields(complete, { record_count: 0 }),
  withFields(complete, { sha256: 'A'.repeat(64) }),
  withFields(complete, { sha256: 'abc' }),
  withFields(complete, { sha256: 'z'.repeat(64) }),
  withFields(complete, {
    completeness: { type: 'partial', finalized: true, covered_owner_dates: [] },
  }),
  withFields(complete, {
    completeness: {
      type: 'partial',
      finalized: true,
      covered_owner_dates: ['2026-03-15', '2026-03-15'],
    },
  }),
  withFields(complete, {
    completeness: { type: 'partial', finalized: true, covered_owner_dates: ['bad-date'] },
  }),
  withFields(complete, {
    completeness: { type: 'partial', finalized: true, covered_owner_dates: ['2026-03-15'], x: 1 },
  }),
  withFields(complete, { completeness: { type: 'complete', covered_owner_dates: [] } }),
  withFields(complete, {
    completeness: {
      type: 'partial',
      finalized: true,
      covered_owner_dates: Array.from(
        { length: 401 },
        (_, day) =>
          `2025-${String(((day / 28) | 0) % 12 || 12).padStart(2, '0')}-${String((day % 28) + 1).padStart(2, '0')}`,
      ),
    },
  }),
  line({ type: 'complete' }),
  withFields(partial, { artifact_kind: 'raw_snapshot' }),
  withFields(partial, { artifact_kind: 'raw_changes' }),
  // Health.md kinds can't use the new schema, and new kinds can't use the frozen v1 schema.
  withFields(complete, { schema: 'myselfmd.app_data_ingest' }),
  withFields(complete, { artifact_kind: 'whereday_visits_daily' }),
  // Not JSON, or not an object, or duplicate keys.
  '{',
  '[]',
  line(complete).replace('"platform":"apple"', '"platform":"apple","platform":"apple"'),
];
for (const [index, text] of rejected.entries())
  assert.deepEqual(
    parseManifest(text),
    { ok: false, code: 'manifest_incomplete' },
    `case ${index}`,
  );

// The gateway classifies an explicitly unfinalized partial as transient, before the grammar.
assert.deepEqual(
  parseManifest(
    withFields(complete, {
      completeness: { type: 'partial', finalized: false, covered_owner_dates: ['2026-03-15'] },
    }),
  ),
  { ok: false, code: 'transient' },
);
// A missing finalized is a grammar violation, not the transient shape.
assert.deepEqual(
  parseManifest(
    withFields(complete, {
      completeness: { type: 'partial', covered_owner_dates: ['2026-03-15'] },
    }),
  ),
  { ok: false, code: 'manifest_incomplete' },
);

// Whereday and screentime.md manifests.
const visits = {
  schema: 'myselfmd.app_data_ingest',
  schema_version: 1,
  artifact_kind: 'whereday_visits_daily',
  platform: 'apple',
  artifact_schema: 'whereday.visits',
  artifact_schema_version: 1,
  owner_date: '2026-12-20',
  physical_format: 'json',
  media_type: 'application/json',
  byte_count: 5120,
  sha256: 'a'.repeat(64),
  completeness: { type: 'partial', finalized: true, covered_owner_dates: ['2026-12-20'] },
};
const usage = {
  ...visits,
  artifact_kind: 'screentime_device_day',
  platform: 'macos',
  artifact_schema: 'screentime.md.device-day',
  completeness: { type: 'complete' },
};
assert.equal(/** @type {any} */ (parseManifest(line(visits))).app, 'whereday');
assert.equal(
  /** @type {any} */ (
    parseManifest(
      withFields(visits, {
        artifact_kind: 'whereday_points_daily',
        artifact_schema: 'whereday.points',
      }),
    )
  ).app,
  'whereday',
);
assert.equal(/** @type {any} */ (parseManifest(line(usage))).app, 'screentime_md');
for (const text of [
  withFields(visits, { platform: 'macos' }),
  withFields(visits, { artifact_schema: 'whereday.points' }),
  withFields(visits, { artifact_schema_version: 2 }),
  withFields(visits, { physical_format: 'ndjson' }),
  withFields(visits, { media_type: 'text/plain' }),
  withFields(visits, { schema: 'healthmd.agent_data_ingest' }),
  withFields(usage, { platform: 'windows' }),
  withFields(usage, { artifact_schema: 'screentime.md/day.v1' }),
])
  assert.deepEqual(parseManifest(text), { ok: false, code: 'manifest_incomplete' }, text);

// Kind ownership decides which credential may upload; loose reading tolerates bad manifests.
assert.equal(appOfKind('raw_changes'), 'health_md');
assert.equal(appOfKind('screentime_device_day'), 'screentime_md');
assert.equal(appOfKind('constructor'), null);
assert.equal(declaredApp(withFields(visits, { extra: 1 })), 'whereday');
assert.equal(declaredApp('not json'), null);

// Duplicate-key scanner: nested objects, arrays, escaped quotes.
assert.equal(hasDuplicateKeys('{"a":{"b":1,"b":2}}'), true);
assert.equal(hasDuplicateKeys('{"a":{"b":1},"c":{"b":2}}'), false);
assert.equal(hasDuplicateKeys('{"a":["a","a"],"b":"\\"a\\""}'), false);
assert.equal(hasDuplicateKeys('{"a\\"":1,"a\\"":2}'), true);

// Framing.
const body = new TextEncoder().encode(`${line(visits)}\nBYTES`);
const split = splitUpload(body);
assert.ok(split);
assert.equal(new TextDecoder().decode(split.artifact), 'BYTES');
assert.equal(splitUpload(new Uint8Array(70_000).fill(32)), null);

// Byte checks: any length other than byte_count is truncated; then the digest.
const manifest = /** @type {any} */ (parseManifest(line(complete))).manifest;
assert.equal(artifactRejection(manifest, 20479, manifest.sha256), 'truncated');
assert.equal(artifactRejection(manifest, 20481, manifest.sha256), 'truncated');
assert.equal(artifactRejection(manifest, 20480, 'f'.repeat(64)), 'checksum_invalid');
assert.equal(artifactRejection(manifest, 20480, manifest.sha256), null);

// Promotion and receipts reproduce the v1 fixtures.
const partialCompleteness = fixture('ingest-request-partial.json').completeness;
const d = 'd'.repeat(64);
const e = 'e'.repeat(64);
assert.deepEqual(
  acceptedReceipt(
    { ...manifest, sha256: d },
    /** @type {any} */ (
      partitionView('2026-03-15', [
        { revision_id: e, completeness: partialCompleteness, sequence: 2 },
        { revision_id: d, completeness: { type: 'complete' }, sequence: 1 },
      ])
    ),
  ),
  fixture('ingest-accepted-complete.json'),
);
const partialManifest = /** @type {any} */ (parseManifest(line(partial))).manifest;
assert.deepEqual(
  acceptedReceipt(
    { ...partialManifest, sha256: e },
    /** @type {any} */ (
      partitionView('2026-03-16', [
        { revision_id: e, completeness: partialCompleteness, sequence: 1 },
      ])
    ),
  ),
  fixture('ingest-accepted-partial.json'),
);
assert.deepEqual(
  rejectedReceipt(
    'checksum_invalid',
    partitionView('2026-03-17', [
      { revision_id: 'f'.repeat(64), completeness: { type: 'complete' }, sequence: 1 },
    ]),
  ),
  fixture('ingest-rejected-checksum-invalid.json'),
);
assert.deepEqual(
  rejectedReceipt('manifest_incomplete'),
  fixture('ingest-rejected-manifest-incomplete.json'),
);
// A newer partial never displaces a complete; the newest complete wins.
assert.equal(
  authoritativeRevision([
    { revision_id: 'old', completeness: { type: 'complete' }, sequence: 1 },
    { revision_id: 'new', completeness: { type: 'complete' }, sequence: 3 },
    { revision_id: 'partial', completeness: partialCompleteness, sequence: 4 },
  ])?.revision_id,
  'new',
);
assert.equal(partitionView('2026-03-15', []), null);

// Transport errors carry no identity and no data.
assert.deepEqual(Object.keys(transportError('quota_exceeded', 'storage_full', 'https://x')), [
  'schema',
  'schema_version',
  'error',
  'reason',
  'fix_url',
]);
const now = Date.parse('2026-03-20T00:00:00Z');
const credential = {
  revoked: false,
  device_connected: true,
  app: 'health_md',
  last_used_at: now - 30 * 86_400_000,
};
assert.equal(unauthorizedReason(null, 'health_md', now), 'signed_out');
assert.equal(unauthorizedReason(credential, 'health_md', now), null);
assert.equal(
  unauthorizedReason({ ...credential, last_used_at: now - 30 * 86_400_000 - 1 }, 'health_md', now),
  'signed_out',
);
assert.equal(
  unauthorizedReason({ ...credential, device_connected: false }, 'health_md', now),
  'disconnected',
);
assert.equal(unauthorizedReason(credential, 'whereday', now), 'wrong_app');

console.log('cloud ingest checks passed');
