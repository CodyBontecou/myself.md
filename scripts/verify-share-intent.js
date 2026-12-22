// Checks core/share-intent.js: the share screen's choices produce contract shares that expose
// exactly the chosen categories, never more. Uses the contract vectors' synthetic world.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sorted } from '../core/collections.js';
import * as share from '../core/data-share.js';
import { metricCategory, recordSensitivity, shareCategories } from '../core/metric-registry.js';
import {
  effectiveAccess,
  intentApps,
  intentMetricIds,
  intentNarrows,
  materializeShare,
  parseShareIntent,
  shareGridRow,
} from '../core/share-intent.js';

const vectors = /** @type {any} */ (
  share.strictJson(
    await readFile(new URL('../docs/cloud/vectors/cloud-sharing-v1.json', import.meta.url), 'utf8'),
  )
);
const directory = share.parseDirectory(vectors.world.directory);
/** Records of parent_a, with sensitivity taken from the registry as the Read API will. */
const store = /** @type {any[]} */ (vectors.world.stores.parent_a).map((raw) => {
  const record = share.parseRecord(raw);
  return Object.assign(record, { sensitivity: recordSensitivity(record.metricIds) });
});
const catalog = [...new Set(store.flatMap((r) => r.metricIds))];
const now = share.instant('2026-03-19T12:00:00Z');
const everything = share.parseRecordRequest({
  metrics: { type: 'all_available' },
  sources: { type: 'all_available' },
  dates: { type: 'all_available' },
  times: { type: 'all_available' },
  detail_level: 'common',
});
const lossless = { ...everything, detailLevel: /** @type {const} */ ('lossless') };

/** @param {Partial<import('../core/share-intent.js').ShareIntent>} overrides */
function intent(overrides) {
  return parseShareIntent({
    audience: { type: 'person', account: 'parent_b' },
    what: { type: 'all' },
    sensitive: [],
    from: null,
    until: null,
    detail: 'summary',
    bulkDownload: false,
    ...overrides,
  });
}
/** @param {import('../core/share-intent.js').ShareIntent} chosen @param {string} [viewer] */
function seen(chosen, viewer = 'parent_b') {
  const document = materializeShare(chosen, {
    shareId: 's1',
    owner: 'parent_a',
    revision: 1,
    catalog,
  });
  if (document === null) return null;
  const parsed = share.parseDataShare(document);
  return sorted([
    ...share.visibleRecords(store, 'parent_a', viewer, [parsed], directory, everything, now),
    ...share.visibleRecords(store, 'parent_a', viewer, [parsed], directory, lossless, now),
  ]);
}

// All: everything plain, nothing sensitive, nothing unclassified.
assert.deepEqual(seen(intent({})), ['r_multi_15', 'r_sleep_15', 'r_steps_15']);
assert.deepEqual(seen(intent({ detail: 'full' })), [
  'r_hr_16_lossless',
  'r_multi_15',
  'r_sleep_15',
  'r_steps_15',
]);
// All plus one sensitive class.
assert.deepEqual(seen(intent({ sensitive: ['reproductive_health'] })), [
  'r_cycle_16',
  'r_multi_15',
  'r_sleep_15',
  'r_steps_15',
]);
// Some: one category; a sensitive category through its class; a named unclassified metric.
const activity = { type: 'some', categories: ['activity'], metricIds: [] };
assert.deepEqual(seen(intent({ what: /** @type {any} */ (activity) })), [
  'r_multi_15',
  'r_steps_15',
]);
assert.deepEqual(
  seen(
    intent({
      what: /** @type {any} */ ({ type: 'some', categories: [], metricIds: [] }),
      sensitive: ['mental_health'],
    }),
  ),
  ['r_mood_17'],
);
assert.deepEqual(
  seen(
    intent({
      what: /** @type {any} */ ({
        type: 'some',
        categories: [],
        metricIds: ['provider:whoop#/recovery/score'],
      }),
    }),
  ),
  ['r_whoop_17'],
);
// Nothing chosen is "None": no share.
assert.equal(
  seen(intent({ what: /** @type {any} */ ({ type: 'some', categories: [], metricIds: [] }) })),
  null,
);
// From a date: earlier days are hidden.
assert.deepEqual(seen(intent({ from: '2026-03-16' })), []);
assert.deepEqual(seen(intent({ from: '2026-03-15' })), ['r_multi_15', 'r_sleep_15', 'r_steps_15']);
// Until: an expired share shows nothing.
assert.deepEqual(seen(intent({ until: '2026-03-19T12:00:00Z' })), []);
// The person share reaches only the named person, and never a minor outside the family.
assert.deepEqual(seen(intent({}), 'friend_e'), []);
assert.deepEqual(
  seen(intent({ audience: { type: 'person', account: 'kid_h' } }), 'kid_h'),
  [],
  'minor outside the family',
);

// Refused intents.
for (const bad of [
  { bulkDownload: true },
  { bulkDownload: true, detail: 'full', from: '2026-01-01' },
  { what: { type: 'some', categories: ['places'], metricIds: [] } },
  { what: { type: 'some', categories: ['not_a_category'], metricIds: [] } },
  { what: { type: 'some', categories: ['sleep', 'sleep'], metricIds: [] } },
  { sensitive: ['politics'] },
  { detail: 'everything' },
  { from: '2026-02-30' },
  { until: 'tomorrow' },
  { extra: true },
])
  assert.throws(() => intent(/** @type {any} */ (bad)), share.DataShareError, JSON.stringify(bad));
assert.ok(intent({ bulkDownload: true, detail: 'full' }).bulkDownload);
// No limit on how many metrics one share names (owner decision; contract vector too).
const many = Array.from({ length: 2000 }, (_, i) => `healthmd.health_data#/activity/m${i}`);
{
  const document = /** @type {any} */ (
    materializeShare(intent({ what: /** @type {any} */ (activity) }), {
      shareId: 's',
      owner: 'parent_a',
      revision: 1,
      catalog: many,
    })
  );
  assert.equal(document.grant.metrics.metric_ids.length, 2000);
  share.parseDataShare(document);
}

// Every metric can be shared (owner decision): each one through the way the design offers for
// it. A category for ordinary metrics, the class switch for sensitive ones, and naming it for
// unclassified ones. Checked end to end: intent → contract share → the record is visible.
{
  const { appleRegistryCategories, androidRegistryCategories } =
    await import('../core/metric-registry-data.js');
  const everyMetric = [
    ...Object.keys(appleRegistryCategories).map((id) => `healthmd.healthkit_records#metric:${id}`),
    ...Object.keys(androidRegistryCategories).map((id) => `healthmd.raw-snapshot#wire:${id}`),
    ...[
      '/activity/steps',
      '/sleep/total_hours',
      '/heart/resting',
      '/vitals/blood_glucose',
      '/body/weight',
      '/nutrition/protein',
      '/mindfulness/minutes',
      '/mindfulness/daily_mood',
      '/reproductiveHealth/flow',
      '/symptoms/headache',
      '/medications/doses',
      '/workouts/0/route',
      '/unknownSection/x',
    ].map((pointer) => `healthmd.health_data#${pointer}`),
    'whereday.visits#visit',
    'whereday.points#point',
    'screentime.md.device-day#total',
    'provider:whoop#/recovery/score',
  ];
  const classOfCategory = new Map(shareCategories.map((c) => [c.id, c.sensitive]));
  const atNoon = Date.parse('2026-03-19T12:00:00Z') * 1000;
  let sensitiveCount = 0;
  let unclassifiedCount = 0;
  for (const metricId of everyMetric) {
    const category = metricCategory(metricId);
    const sensitive = category === null ? null : (classOfCategory.get(category) ?? null);
    if (sensitive) sensitiveCount += 1;
    if (category === null) unclassifiedCount += 1;
    const chosen = intent({
      what: /** @type {any} */ ({
        type: 'some',
        categories: category !== null && !sensitive ? [category] : [],
        metricIds: category === null ? [metricId] : [],
      }),
      sensitive: sensitive ? [sensitive] : [],
      detail: 'full',
    });
    const document = materializeShare(chosen, {
      shareId: 's_every',
      owner: 'parent_a',
      revision: 1,
      catalog: everyMetric,
    });
    assert.ok(document, metricId);
    const parsed = share.parseDataShare(document);
    /** @type {share.ShareRecord} */
    const record = {
      recordId: 'r_every',
      artifactId: 'a_every',
      metricIds: [metricId],
      sourceId: 'healthmd.health_data',
      detailLevel: 'common',
      ownerDate: '2026-03-15',
      startTime: null,
      endTime: null,
      sensitivity: recordSensitivity([metricId]),
    };
    assert.ok(
      share.recordVisible(record, 'parent_a', 'parent_b', [parsed], directory, atNoon),
      `${metricId} (${category ?? 'unclassified'}) can be shared`,
    );
  }
  assert.ok(
    sensitiveCount > 20 && unclassifiedCount >= 2,
    `${sensitiveCount} ${unclassifiedCount}`,
  );
}

// Grid and "what each person ends up seeing" over the vectors' shares.
const shares = /** @type {unknown[]} */ (vectors.world.shares).map(share.parseDataShare);
const ownShares = shares.filter((s) => s.owner === 'parent_a');
const familyShare = /** @type {share.DataShare} */ (
  ownShares.find((s) => s.shareId === 's_a_fam1')
);
const familyRow = shareGridRow(familyShare, catalog);
assert.equal(familyRow.sleep, 'all');
assert.equal(familyRow.activity, 'off');
assert.equal(familyRow.cycle, 'off');
const access = effectiveAccess('parent_a', ownShares, directory, catalog, now);
const byViewer = new Map(access.map((a) => [a.viewer, a]));
assert.ok(!byViewer.has('parent_a'), 'the owner is never listed');
assert.deepEqual(byViewer.get('parent_b')?.shareIds, sorted(['s_a_b', 's_a_fam1']));
assert.equal(byViewer.get('parent_b')?.categories.activity, 'all');
assert.equal(byViewer.get('parent_b')?.categories.cycle, 'off');
for (const entry of access)
  for (const id of entry.shareIds)
    assert.ok(
      share
        .activeShares(ownShares, directory, 'parent_a', entry.viewer, now)
        .some((s) => s.shareId === id),
    );

// Soundness over every intent shape: a viewer never sees a metric outside what was chosen.
const plain = shareCategories.filter((c) => c.sensitive === null).map((c) => c.id);
const classes = sorted([...share.sensitiveClasses]);
let checked = 0;
for (let mask = 0; mask < 1 << plain.length; mask += 3)
  for (let classMask = 0; classMask < 1 << classes.length; classMask += 5)
    for (const named of [[], ['provider:whoop#/recovery/score']]) {
      const categories = plain.filter((_, i) => mask & (1 << i));
      const sensitive = classes.filter((_, i) => classMask & (1 << i));
      const chosen = intent({
        what: /** @type {any} */ ({ type: 'some', categories, metricIds: named }),
        sensitive: /** @type {any} */ (sensitive),
        detail: 'full',
      });
      const allowed = new Set(intentMetricIds(chosen, catalog));
      for (const id of seen(chosen) ?? []) {
        const record = /** @type {any} */ (store.find((r) => r.recordId === id));
        for (const metric of record.metricIds) {
          assert.ok(allowed.has(metric), `${metric} not chosen`);
          const category = metricCategory(metric);
          assert.ok(
            named.includes(metric) ||
              (category !== null &&
                (categories.includes(category) ||
                  sensitive.some(
                    (c) => shareCategories.find((s) => s.id === category)?.sensitive === c,
                  ))),
          );
        }
      }
      checked += 1;
    }
// Narrowing (what a child below the age of consent may do alone): only ever shows less.
{
  const base = intent({
    what: /** @type {any} */ ({ type: 'some', categories: ['sleep', 'activity'], metricIds: [] }),
    from: '2026-01-01',
    until: '2027-01-01T00:00:00Z',
  });
  /** @param {Record<string, unknown>} change */
  const narrows = (change) =>
    intentNarrows(base, intent({ what: base.what, from: base.from, until: base.until, ...change }));
  assert.equal(intentNarrows(null, base), false, 'a new share widens');
  assert.equal(narrows({}), true, 'unchanged');
  assert.equal(narrows({ what: { type: 'some', categories: ['sleep'], metricIds: [] } }), true);
  assert.equal(narrows({ what: { type: 'some', categories: ['heart'], metricIds: [] } }), false);
  assert.equal(narrows({ what: { type: 'all' } }), false);
  assert.equal(narrows({ from: '2026-06-01' }), true, 'later from');
  assert.equal(narrows({ from: null }), false, 'all history');
  assert.equal(narrows({ until: '2026-06-01T00:00:00Z' }), true, 'earlier end');
  assert.equal(narrows({ until: null }), false, 'no end');
  assert.equal(narrows({ detail: 'full' }), false);
  assert.equal(narrows({ sensitive: ['location'] }), false);
  assert.equal(narrows({ audience: { type: 'person', account: 'teen_c' } }), false, 'other person');
  const all = intent({});
  assert.equal(
    intentNarrows(
      all,
      intent({ what: /** @type {any} */ ({ type: 'some', categories: ['sleep'], metricIds: [] }) }),
    ),
    true,
  );
  assert.equal(
    intentNarrows(
      all,
      intent({
        what: /** @type {any} */ ({
          type: 'some',
          categories: [],
          metricIds: ['provider:whoop#/recovery/score'],
        }),
      }),
    ),
    false,
    'All never included unclassified metrics',
  );
  assert.deepEqual(intentApps(all), ['health_md', 'screentime_md']);
  assert.deepEqual(intentApps(intent({ sensitive: ['location'] })), [
    'health_md',
    'screentime_md',
    'whereday',
  ]);
  assert.deepEqual(
    intentApps(
      intent({
        what: /** @type {any} */ ({ type: 'some', categories: ['screen_time'], metricIds: [] }),
      }),
    ),
    ['screentime_md'],
  );
}
console.log(`share intent: fixed cases and ${checked} intent shapes passed`);
