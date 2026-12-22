// Checks core/agent-data-records.js against the Health.md reference reader's output for a
// synthetic corpus (scripts/fixtures/agent-data-records; regenerate with
// scripts/generate-agent-data-records-vectors.js), and the Whereday and screentime.md rules.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  indexArtifact,
  parseInstant,
  recordIdentity,
  recordValue,
  utf8Length,
} from '../core/agent-data-records.js';

const directory = 'scripts/fixtures/agent-data-records';
const expected = /** @type {Record<string, any[]>} */ (
  JSON.parse(readFileSync(join(directory, 'expected.json'), 'utf8'))
);

/** @param {string|Uint8Array} value */
function sha(value) {
  return createHash('sha256').update(value).digest('hex');
}

let checked = 0;
for (const [name, records] of Object.entries(expected)) {
  const bytes = readFileSync(join(directory, 'corpus', name));
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const artifactId = sha(bytes);
  const parsed = indexArtifact(
    {
      artifact_schema: 'healthmd.health_data',
      artifact_schema_version: 8,
      owner_date: '2026-03-15',
      physical_format: name.endsWith('.ndjson') ? 'ndjson' : 'json',
    },
    text,
  );
  if (!records.length) {
    assert.ok(!parsed || parsed.records.length === 0, `${name}: nothing to index`);
    continue;
  }
  assert.ok(parsed, `${name}: indexable`);
  const ours = parsed.records
    .map((record) => {
      const value = recordValue(text, record.locator);
      assert.equal(record.byte_length, utf8Length(JSON.stringify(value)), `${name}: byte length`);
      return {
        artifact: {
          artifact_id: artifactId,
          schema: record.schema,
          schema_version: record.schema_version,
        },
        capture_status: record.capture_status,
        detail_level: record.detail_level,
        end_time: record.end_time,
        locator: record.locator,
        metric_ids: record.metric_ids,
        owner_date: record.owner_date,
        record_id: sha(recordIdentity(artifactId, record.locator, record.metric_ids)),
        source_id: record.source_id,
        start_time: record.start_time,
        value,
      };
    })
    // oxlint-disable-next-line no-array-sort -- The mapped array is owned here; ES2022 types do not include toSorted.
    .sort((a, b) => (a.record_id < b.record_id ? -1 : 1));
  assert.deepEqual(ours, records, `${name}: records match the reference reader`);
  checked += records.length;
}
assert.ok(checked >= 70, 'the corpus covers every reference rule');

// Instants the reference rejects stay null.
for (const bad of ['2026-02-30T00:00:00Z', '2026-03-15T24:00:00Z', '2026-03-15T10:00:00', 'x'])
  assert.equal(parseInstant(bad), null, bad);
assert.equal(parseInstant('2026-03-15 10:00:00+00:30'), '2026-03-15T09:30:00Z');

// ---------------------------------------------------------------- Whereday and screentime.md
const visits = JSON.stringify({
  schema: 'whereday.visits',
  schema_version: 1,
  date: '2026-03-15',
  timezone: 'Etc/UTC',
  places: [{ id: 'p1', name: 'Fixture Cafe', latitude: 0, longitude: 0, radius_meters: 150 }],
  visits: [
    {
      id: 'v1',
      place_id: 'p1',
      arrivedAt: '2026-03-15T09:00:00Z',
      departedAt: '2026-03-15T10:00:00Z',
    },
    { id: 'v2', arrivedAt: '2026-03-15T11:00:00+01:00' },
  ],
});
const visitManifest = /** @type {const} */ ({
  artifact_schema: 'whereday.visits',
  artifact_schema_version: 1,
  owner_date: '2026-03-15',
  physical_format: 'json',
});
const indexed = indexArtifact(visitManifest, visits);
assert.ok(indexed);
assert.deepEqual(
  indexed.records.map((r) => [r.metric_ids, r.locator, r.start_time, r.end_time, r.source_id]),
  [
    [
      ['whereday.visits#place'],
      { type: 'json_pointer', pointer: '/places/0' },
      null,
      null,
      'whereday.visits',
    ],
    [
      ['whereday.visits#visit'],
      { type: 'json_pointer', pointer: '/visits/0' },
      '2026-03-15T09:00:00Z',
      '2026-03-15T10:00:00Z',
      'whereday.visits',
    ],
    [
      ['whereday.visits#visit'],
      { type: 'json_pointer', pointer: '/visits/1' },
      '2026-03-15T10:00:00Z',
      null,
      'whereday.visits',
    ],
  ],
);
assert.ok(
  indexed.records.every((r) => r.owner_date === '2026-03-15' && r.detail_level === 'common'),
);
assert.deepEqual(recordValue(visits, { type: 'json_pointer', pointer: '/visits/1' }), {
  id: 'v2',
  arrivedAt: '2026-03-15T11:00:00+01:00',
});

const points = indexArtifact(
  { ...visitManifest, artifact_schema: 'whereday.points' },
  JSON.stringify({
    schema: 'whereday.points',
    schema_version: 1,
    date: '2026-03-15',
    totalPoints: 1,
    points: [{ latitude: 0, longitude: 0, timestamp: '2026-03-15T08:00:00Z', isOutlier: false }],
  }),
);
assert.deepEqual(
  points?.records.map((r) => [r.metric_ids, r.start_time, r.detail_level]),
  [[['whereday.points#point'], '2026-03-15T08:00:00Z', 'lossless']],
);

const usage = indexArtifact(
  { ...visitManifest, artifact_schema: 'screentime.md.device-day' },
  JSON.stringify({
    format: 'screentime.md.device-day.v1',
    date: '2026-03-15',
    partial: true,
    records: [
      { type: 'applications', start: '2026-03-15T09:00:00Z', end: '2026-03-15T09:30:00Z' },
      { type: 'web', start: '2026-03-15T10:00:00Z', end: '2026-03-15T10:05:00Z' },
    ],
  }),
);
assert.deepEqual(
  usage?.records.map((r) => [r.metric_ids, r.capture_status, r.source_id, r.detail_level]),
  [
    [['screentime.md.device-day#applications'], 'partial', 'screentime.md.device-day', 'common'],
    [['screentime.md.device-day#web'], 'partial', 'screentime.md.device-day', 'common'],
  ],
);

// Malformed new-kind artifacts stay stored but unindexed.
assert.equal(indexArtifact(visitManifest, '{"visits":{}}'), null);
assert.equal(indexArtifact(visitManifest, 'not json'), null);

console.log(`agent data record checks passed (${checked} reference records)`);
