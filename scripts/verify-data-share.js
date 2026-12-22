// Runs the myself.md Cloud sharing v1 contract against core/data-share.js:
// 1. every language-neutral vector in docs/cloud/vectors/cloud-sharing-v1.json, exactly;
// 2. seeded randomized isolation checks (a port of the contract's test_reference.py), which
//    state the guarantees directly: a viewer never reads outside store ∩ shares ∩ request.
// Synthetic accounts and records only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { sorted } from '../core/collections.js';
import * as share from '../core/data-share.js';
import * as registry from '../core/metric-registry.js';
import * as registryData from '../core/metric-registry-data.js';

const vectorsUrl = new URL('../docs/cloud/vectors/cloud-sharing-v1.json', import.meta.url);
// Pinned to health-md cloud @ 4e3ce8561 (PR #915 merged). Update both together.
const vectorsSha256 = '01fcd7041ef046b7fb97ab3886d2a0c4d437c1ac5bb81bf09b7eb2687842ad26';
const text = await readFile(vectorsUrl, 'utf8');
assert.equal(
  createHash('sha256').update(text).digest('hex'),
  vectorsSha256,
  'Vendored vectors changed: copy them from health-md and update the pinned hash.',
);
const vectors = /** @type {any} */ (share.strictJson(text));
assert.equal(vectors.schema, 'healthmd.cloud_sharing_vectors');

/** @param {any} vectorCase */
function world(vectorCase) {
  const directory = share.parseDirectory(vectorCase.directory ?? vectors.world.directory);
  /** @type {Map<string, share.ShareRecord[]>} */
  const stores = new Map(
    Object.entries(vectors.world.stores).map(([owner, records]) => [
      owner,
      /** @type {unknown[]} */ (records).map(share.parseRecord),
    ]),
  );
  const shares = /** @type {unknown[]} */ (vectorCase.shares ?? vectors.world.shares).map(
    share.parseDataShare,
  );
  return { directory, stores, shares };
}

/** @param {any} c */
function runCase(c) {
  switch (c.kind) {
    case 'parse_share': {
      let valid = true;
      try {
        share.parseDataShare(c.share);
      } catch (error) {
        assert.ok(error instanceof share.DataShareError, String(error));
        valid = false;
      }
      assert.equal(valid, c.expected_valid);
      return;
    }
    case 'operation_allowed':
      assert.equal(share.operationAllowed(c.principal, c.operation), c.expected);
      return;
    case 'classify_upload': {
      const tokens = /** @type {unknown[]} */ (vectors.upload_tokens).map(share.parseUploadToken);
      const got = share.classifyUpload(
        tokens,
        c.presented_hash || null,
        c.artifact_app,
        c.byte_count,
        c.used_bytes,
        c.quota_bytes,
        share.instant(c.now),
      );
      assert.deepEqual(got, c.expected);
      return;
    }
  }
  const { directory, stores, shares } = world(c);
  const store = stores.get(c.owner) ?? [];
  switch (c.kind) {
    case 'may_manage':
      assert.equal(share.mayManage(c.actor, c.principal, c.action, c.owner, directory), c.expected);
      return;
    case 'visible_records':
      assert.deepEqual(
        share.visibleRecords(
          store,
          c.owner,
          c.viewer,
          shares,
          directory,
          share.parseRecordRequest(c.request),
          share.instant(c.now),
        ),
        c.expected,
      );
      return;
    case 'visible_artifacts':
      assert.deepEqual(
        share.visibleArtifacts(store, c.owner, c.viewer, shares, directory, share.instant(c.now)),
        c.expected,
      );
      return;
    case 'insight_visible':
      assert.equal(
        share.insightVisible(
          share.parseInsight(c.insight),
          c.viewer,
          stores,
          shares,
          directory,
          share.instant(c.now),
        ),
        c.expected,
      );
      return;
    case 'apply_delete':
      assert.deepEqual(
        share.applyDelete(store, share.parseDeleteSelection(c.selection)).removed,
        c.expected_removed,
      );
      return;
    case 'delete_then_insight': {
      stores.set(
        c.owner,
        share.applyDelete(store, share.parseDeleteSelection(c.selection)).remaining,
      );
      assert.equal(
        share.insightVisible(
          share.parseInsight(c.insight),
          c.viewer,
          stores,
          shares,
          directory,
          share.instant(c.now),
        ),
        c.expected,
      );
      return;
    }
    default:
      assert.fail(`unknown vector kind ${c.kind}`);
  }
}

const names = vectors.cases.map((/** @type {any} */ c) => c.name);
assert.equal(new Set(names).size, names.length, 'vector names must be unique');
assert.deepEqual(
  new Set(vectors.cases.map((/** @type {any} */ c) => c.kind)),
  new Set([
    'visible_records',
    'visible_artifacts',
    'insight_visible',
    'may_manage',
    'operation_allowed',
    'classify_upload',
    'apply_delete',
    'delete_then_insight',
    'parse_share',
  ]),
);
for (const c of vectors.cases) {
  try {
    runCase(c);
  } catch (error) {
    throw new Error(`vector "${c.name}" failed`, { cause: error });
  }
}
for (const item of vectors.world.shares) {
  share.parseDataShare(item);
  share.parseGrant(item.grant);
}

// ---------------------------------------------------------------- parser guarantees

assert.throws(() => share.strictJson('{"a": 1, "a": 2}'), share.DataShareError);
assert.throws(() => share.strictJson('{"a": 1} x'), share.DataShareError);
assert.throws(
  () => share.strictJson('"a\u0001b"'.replace('\\u0001', '\u0001')),
  share.DataShareError,
);
assert.deepEqual(share.strictJson(' {"a": [1, "x\\n", true, null, {"b": -2.5e3}]} '), {
  a: [1, 'x\n', true, null, { b: -2500 }],
});
assert.equal(
  /** @type {any} */ (share.strictJson('{"__proto__": {"polluted": true}}')).polluted,
  undefined,
);
assert.throws(() => share.civilDate('2026-02-30'), share.DataShareError);
assert.throws(() => share.instant('2026-03-01T24:00:00Z'), share.DataShareError);
assert.throws(() => share.instant('2026-03-01T10:00:00'), share.DataShareError);
assert.equal(share.instant('2026-03-01T10:00:00+02:00'), share.instant('2026-03-01T08:00:00Z'));
assert.equal(
  share.instant('2026-03-01T08:00:00.000001Z') - share.instant('2026-03-01T08:00:00Z'),
  1,
);
/** @param {string} start @param {string|null} end */
const timedRecord = (start, end) =>
  share.parseRecord({
    record_id: 'r',
    artifact_id: 'x',
    metric_ids: ['m'],
    source_id: 's',
    detail_level: 'common',
    owner_date: null,
    start_time: start,
    end_time: end,
    sensitivity: [],
  });
// Instant boundaries (not pinned by the contract vectors): selections are [start, end), and an
// interval record matches only if it overlaps; a point record must fall inside.
{
  const at = share.instant;
  const request = share.parseRecordRequest({
    metrics: { type: 'all_available' },
    sources: { type: 'all_available' },
    dates: { type: 'all_available' },
    times: {
      type: 'exact',
      start_inclusive: '2026-03-01T10:00:00Z',
      end_exclusive: '2026-03-01T11:00:00Z',
    },
    detail_level: 'common',
  });
  const matches = (/** @type {string} */ start, /** @type {string|null} */ end) =>
    share.requestMatches(request, timedRecord(start, end));
  assert.equal(matches('2026-03-01T09:30:00Z', '2026-03-01T10:00:00Z'), false, 'ends at start');
  assert.equal(matches('2026-03-01T11:00:00Z', '2026-03-01T11:30:00Z'), false, 'starts at end');
  assert.equal(matches('2026-03-01T09:30:00Z', '2026-03-01T10:00:01Z'), true, 'overlaps start');
  assert.equal(matches('2026-03-01T10:59:59Z', '2026-03-01T12:00:00Z'), true, 'overlaps end');
  assert.equal(matches('2026-03-01T10:00:00Z', null), true, 'point at start');
  assert.equal(matches('2026-03-01T11:00:00Z', null), false, 'point at end');
  assert.ok(at('2026-03-01T10:00:00Z') < at('2026-03-01T10:00:00.5Z'));
}
{
  const { directory, shares } = world({});
  const first = /** @type {share.DataShare} */ (shares[0]);
  assert.throws(
    () =>
      share.activeShares(
        [...shares, { ...first, shareId: 'dup' }],
        directory,
        'parent_a',
        'parent_b',
        0,
      ),
    share.DataShareError,
    'two shares for one owner and audience fail closed',
  );
  assert.throws(
    () =>
      share.parseInsight({
        insight_id: 'i',
        inputs: [
          { owner: 'a', record_ids: ['x'] },
          { owner: 'a', record_ids: ['y'] },
        ],
      }),
    share.DataShareError,
  );
}

// ---------------------------------------------------------------- randomized isolation

/** Deterministic PRNG (mulberry32) so a failure reproduces from the seed. @param {number} seed */
function random(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  /** @param {number} n */
  const below = (n) => Math.floor(next() * n);
  /** @template T @param {readonly T[]} items @returns {T} */
  const choice = (items) => /** @type {T} */ (items[below(items.length)]);
  /** @template T @param {readonly T[]} items @param {number} k @returns {T[]} */
  const sample = (items, k) => {
    const pool = [...items];
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = below(i + 1);
      [pool[i], pool[j]] = [/** @type {T} */ (pool[j]), /** @type {T} */ (pool[i])];
    }
    return pool.slice(0, k);
  };
  return { next, below, choice, sample };
}
const rng = random(20261221);
const metrics = ['m:steps', 'm:sleep', 'm:heart', 'm:cycle', 'm:mood', 'm:route', 'm:provider'];
/** @type {Record<string, share.SensitiveClass[]|null>} */
const sensitivity = {
  'm:cycle': ['reproductive_health'],
  'm:mood': ['mental_health'],
  'm:route': ['location'],
  'm:provider': null,
};
const sources = ['healthmd.health_data', 'provider:whoop'];
const hour = 3_600_000_000;
const base = share.instant('2026-03-01T00:00:00Z');
const now = share.instant('2026-03-20T12:00:00Z');
/** @param {number} offset */
const day = (offset) => `2026-03-${String(1 + offset).padStart(2, '0')}`;
/** @type {{kind:'all_available'}} */
const all = { kind: 'all_available' };

/** @param {number} index @param {string} owner @returns {share.ShareRecord} */
function randomRecord(index, owner) {
  const ids = rng.sample(metrics, rng.choice([1, 1, 1, 2]));
  /** @type {Set<share.SensitiveClass>} */
  const classes = new Set();
  let unclassified = false;
  for (const id of ids) {
    const value = sensitivity[id];
    if (value === null) unclassified = true;
    else for (const item of value ?? []) classes.add(item);
  }
  const offset = rng.below(10);
  const timed = rng.next() < 0.5;
  const start = base + offset * 24 * hour + rng.below(24) * hour;
  return {
    recordId: `${owner}-r${index}`,
    artifactId: `${owner}-art${index % 4}`,
    metricIds: ids,
    sourceId: rng.choice(sources),
    detailLevel: rng.choice(['common', 'lossless']),
    ownerDate: rng.next() < 0.1 ? null : day(offset),
    startTime: timed ? start : null,
    endTime: timed ? start + rng.below(90) * 60_000_000 : null,
    sensitivity: unclassified ? null : classes,
  };
}
/** @param {string[]} pool @returns {share.IdSelection} */
function randomIds(pool) {
  if (rng.next() < 0.4) return all;
  return { kind: 'explicit', values: new Set(rng.sample(pool, 1 + rng.below(pool.length))) };
}
/** @returns {share.DateSelection} */
function randomDates() {
  if (rng.next() < 0.5) return all;
  const [a, b] = sorted([rng.below(10), rng.below(10)], (x, y) => x - y);
  return { kind: 'exact', start: day(a ?? 0), end: day(b ?? 0) };
}
/** @returns {share.TimeSelection} */
function randomTimes() {
  if (rng.next() < 0.7) return all;
  const start = base + rng.below(240) * hour;
  return { kind: 'exact', start, end: start + (1 + rng.below(71)) * hour };
}
/** @returns {share.Grant} */
function randomGrant() {
  return {
    metrics: randomIds(metrics),
    sources: randomIds(sources),
    dates: randomDates(),
    times: randomTimes(),
    detailLevels: new Set(rng.choice([['common'], ['lossless'], ['common', 'lossless']])),
    bulkDownload: rng.next() < 0.3,
  };
}
/** @returns {share.RecordRequest} */
function randomRequest() {
  return {
    metrics: randomIds(metrics),
    sources: randomIds(sources),
    dates: randomDates(),
    times: randomTimes(),
    detailLevel: rng.choice(['common', 'lossless']),
  };
}
const classList = /** @type {share.SensitiveClass[]} */ (sorted([...share.sensitiveClasses]));
const directory = share.parseDirectory({
  a: { family_id: 'fam', guardian: null, consent_age_reached: true },
  b: { family_id: 'fam', guardian: null, consent_age_reached: true },
  c: { family_id: 'other', guardian: null, consent_age_reached: true },
  k: { family_id: 'other', guardian: 'c', consent_age_reached: false },
});
function scenario() {
  /** @type {Map<string, share.ShareRecord[]>} */
  const stores = new Map(
    ['a', 'b', 'c'].map((owner) => [
      owner,
      Array.from({ length: 1 + rng.below(11) }, (_, i) => randomRecord(i, owner)),
    ]),
  );
  /** @type {share.DataShare} */
  const person = {
    shareId: 's1',
    owner: 'a',
    audience: { type: 'person', account: 'b' },
    revision: 1,
    expiresAt: rng.next() < 0.7 ? null : now + (rng.below(96) - 48) * hour,
    grant: randomGrant(),
    sensitiveClasses: new Set(rng.sample(classList, rng.below(3))),
  };
  /** @type {share.DataShare} */
  const family = {
    shareId: 's2',
    owner: 'a',
    audience: { type: 'family', familyId: 'fam' },
    revision: 1,
    expiresAt: null,
    grant: randomGrant(),
    sensitiveClasses: new Set(rng.sample(classList, rng.below(3))),
  };
  return {
    stores,
    store: /** @type {share.ShareRecord[]} */ (stores.get('a')),
    person,
    family,
    request: randomRequest(),
  };
}
/** @param {share.ShareRecord[]} store @param {string} viewer @param {share.DataShare[]} shares @param {share.RecordRequest} request */
const read = (store, viewer, shares, request, owner = 'a') =>
  new Set(share.visibleRecords(store, owner, viewer, shares, directory, request, now));

const iterations = 400;
for (let i = 0; i < iterations; i += 1) {
  const { stores, store, person, family, request } = scenario();
  const byId = new Map(store.map((r) => [r.recordId, r]));

  // Only store ∩ share ∩ request; an expired share shows nothing.
  const got = read(store, 'b', [person], request);
  for (const id of got) {
    const record = byId.get(id);
    assert.ok(record, 'never outside the owner store');
    assert.ok(share.grantAllows(person.grant, record));
    assert.ok(share.requestMatches(request, record));
    assert.ok(share.sensitivityAllows(person, record));
  }
  if (person.expiresAt !== null && now >= person.expiresAt) assert.equal(got.size, 0);

  // Shares add up, and nothing more.
  const both = read(store, 'b', [person, family], request);
  assert.deepEqual(both, new Set([...got, ...read(store, 'b', [family], request)]));
  assert.equal(read(store, 'c', [family], request).size, 0, 'family share stays in the family');

  // No share, no data; a person share names one account; minors only from their family.
  assert.equal(read(store, 'b', [], request).size, 0);
  assert.equal(read(store, 'c', [person], request).size, 0);
  const toMinor = { ...person, audience: { type: 'person', account: 'k' }, expiresAt: null };
  assert.equal(read(store, 'k', [/** @type {share.DataShare} */ (toMinor)], request).size, 0);
  const storeB = /** @type {share.ShareRecord[]} */ (stores.get('b'));
  assert.equal(read(storeB, 'a', [person], request, 'b').size, 0, 'never opens b to a');

  // Narrowing never reveals more.
  const fewer = {
    ...person,
    sensitiveClasses: new Set([...person.sensitiveClasses].slice(0, -1)),
  };
  const oneLevel = {
    ...person,
    grant: {
      ...person.grant,
      detailLevels: new Set(sorted([...person.grant.detailLevels]).slice(0, 1)),
    },
  };
  for (const narrowed of [fewer, oneLevel])
    for (const id of read(store, 'b', [/** @type {share.DataShare} */ (narrowed)], request))
      assert.ok(got.has(id), 'narrowing revealed a record');

  // Whole artifacts never carry a record the viewer could not read.
  for (const artifact of share.visibleArtifacts(store, 'a', 'b', [person], directory, now))
    for (const record of store)
      if (record.artifactId === artifact)
        assert.ok(share.recordVisible(record, 'a', 'b', [person], directory, now));

  // Deleted records are gone for everyone.
  const selection = /** @type {share.DeleteSelection} */ ({
    type: 'metrics',
    metricIds: new Set(rng.sample(metrics, 2)),
  });
  const { remaining, removed } = share.applyDelete(store, selection);
  for (const record of store)
    assert.equal(share.deleteRemoves(record, selection), removed.includes(record.recordId));
  for (const viewer of ['a', 'b'])
    for (const id of read(remaining, viewer, [person], request))
      assert.ok(!removed.includes(id), 'deleted record still readable');

  // A visible finding implies every cited record is visible; outsiders never see it.
  const citedA = rng.sample(store, 1).map((r) => r.recordId);
  const citedB = rng.sample(storeB, 1).map((r) => r.recordId);
  /** @type {share.Insight} */
  const insight = {
    insightId: 'i',
    inputs: [
      { owner: 'a', recordIds: citedA },
      { owner: 'b', recordIds: citedB },
    ],
  };
  if (share.insightVisible(insight, 'b', stores, [person], directory, now))
    for (const id of citedA)
      assert.ok(
        share.recordVisible(
          /** @type {share.ShareRecord} */ (byId.get(id)),
          'a',
          'b',
          [person],
          directory,
          now,
        ),
      );
  assert.equal(share.insightVisible(insight, 'c', stores, [person], directory, now), false);
}

console.log(
  `data_share v1: ${vectors.cases.length} contract vectors and ${iterations} randomized isolation scenarios passed`,
);

// ---------------------------------------------------------------- metric registry

{
  // The registry must agree with every record the contract vectors classify.
  for (const records of Object.values(vectors.world.stores))
    for (const raw of /** @type {any[]} */ (records)) {
      const got = registry.recordSensitivity(raw.metric_ids);
      assert.deepEqual(
        got === null ? null : sorted([...got]),
        raw.sensitivity === null ? null : sorted(raw.sensitivity),
        `registry sensitivity for ${raw.metric_ids.join(',')}`,
      );
    }
  // Every registry category is placed, so a new one upstream fails here, not silently.
  /** @type {Array<[Readonly<Record<string, string>>, string]>} */
  const tables = [
    [registryData.appleRegistryCategories, 'healthmd.healthkit_records#metric:'],
    [registryData.androidRegistryCategories, 'healthmd.raw-snapshot#wire:'],
  ];
  for (const [table, prefix] of tables)
    for (const [selection, category] of Object.entries(table))
      if (category !== 'Other')
        assert.notEqual(
          registry.metricCategory(`${prefix}${selection}`),
          null,
          `unplaced registry category ${category}`,
        );
  /** @type {Array<[string, string|null]>} */
  const cases = [
    ['healthmd.health_data#/mindfulness/mindful_minutes', 'mindfulness'],
    ['healthmd.health_data#/mindfulness/state_of_mind', 'mental_health'],
    ['healthmd.health_data#/reproductiveHealth/menstrual_flow', 'cycle'],
    ['healthmd.health_data#/workouts/0/route', 'places'],
    ['healthmd.health_data#/unknown_section/x', null],
    ['healthmd.healthkit_records#metric:phq9_assessments', 'mental_health'],
    ['healthmd.healthkit_records#metric:not_a_metric', null],
    ['healthmd.raw-snapshot#wire:steps', 'activity'],
    ['provider:whoop#/recovery/score', null],
    ['whereday.visits#visit', 'places'],
    ['whereday.points#point', 'places'],
    ['screentime.md.device-day#applications', 'screen_time'],
    ['no-fragment', null],
  ];
  for (const [id, category] of cases) assert.equal(registry.metricCategory(id), category, id);
  assert.deepEqual(registry.recordSensitivity(['whereday.visits#visit']), new Set(['location']));
  assert.deepEqual(registry.recordSensitivity(['screentime.md.device-day#sessions']), new Set());
  assert.equal(registry.recordSensitivity(['healthmd.health_data#/activity/steps', 'x#y']), null);
  // Each contract class has exactly one category, so every class can be switched on in the UI.
  const classes = registry.shareCategories.flatMap((c) => (c.sensitive ? [c.sensitive] : []));
  assert.deepEqual(sorted(classes), sorted([...share.sensitiveClasses]));
  console.log('metric registry: vector sensitivities and category coverage match');
}
