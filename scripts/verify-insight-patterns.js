// The rules that turn daily records into weekly insight patterns (core/insight-patterns.js), and
// the check on a model's wording. Fictional values only.
import assert from 'node:assert/strict';
import {
  dailySeries,
  findPatterns,
  patternDays,
  wordingProblem,
} from '../core/insight-patterns.js';
import { sorted } from '../core/collections.js';
import { combineDaily, dailyName, shiftDate } from '../core/daily-names.js';

const end = '2026-03-31';
const start = shiftDate(end, 1 - patternDays);
const dates = Array.from({ length: patternDays }, (_, index) => shiftDate(start, index));
let next = 0;
/** @param {string} metric @param {string} date @param {unknown} value @param {Record<string, any>} [change] */
const record = (metric, date, value, change = {}) => ({
  record_id: `r${(next += 1)}`,
  source_id: 'phone',
  metric_ids: [metric],
  owner_date: date,
  capture_status: 'complete',
  inline: true,
  value,
  artifact: { artifact_id: `a-${date}`, schema_version: 8 },
  ...change,
});
const sleepId = 'healthmd.health_data#/sleep/totalDuration';
const stepsId = 'healthmd.health_data#/activity/steps';
/** @param {ReturnType<typeof record>[]} items @param {string} key @param {string} [owner] */
const seriesOf = (items, key, owner = 'me') =>
  dailySeries(owner, items).find((one) => one.measure.key === key)?.days ?? new Map();
/** Repeatable noise in [-1, 1]. @param {number} seed */
function noise(seed) {
  let state = seed;
  return () => {
    // mulberry32
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return (((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

// ---------------------------------------------------------------- daily numbers

// A night is keyed by the day it begins, whichever way the app files it.
for (const [version, night] of [
  [5, '2026-03-10'],
  [8, '2026-03-10'],
  [12, '2026-03-10'],
  [6, '2026-03-09'],
  [11, '2026-03-09'],
])
  assert.deepEqual(
    [
      ...seriesOf(
        [
          record(sleepId, '2026-03-10', 25200, {
            artifact: { artifact_id: 'a', schema_version: version },
          }),
        ],
        'sleep',
      ).keys(),
    ],
    [night],
    `schema version ${version}`,
  );
// Sleep and steps are the numbers the charts show, whatever order the records come in.
for (const [name, key, scale, ids] of /** @type {const} */ ([
  ['health.sleep_minutes', 'sleep', 60, [sleepId, 'healthmd.health_data#/sleep/total_hours']],
  ['health.steps', 'steps', 1, [stepsId]],
])) {
  const items = ids.flatMap((id, index) =>
    ['watch', 'phone', 'ring'].map((source, at) =>
      record(id, '2026-03-10', (index ? 7 : 25200) + at, {
        source_id: source,
        artifact: { artifact_id: source, schema_version: source === 'ring' ? 6 : 8 },
      }),
    ),
  );
  const daily = dailyName(name);
  assert.ok(daily);
  const chart = combineDaily(
    daily,
    daily.sources.map(({ metric }) =>
      items
        .filter((item) => item.metric_ids[0] === metric)
        .map((item) => ({
          date: item.owner_date,
          sourceId: item.source_id,
          value: Number(item.value),
          schemaVersion: item.artifact.schema_version,
        })),
    ),
    '2026-03-01',
    '2026-03-31',
  );
  assert.ok(chart.length > 0);
  for (const order of [items, sorted(items, (a, b) => (a.source_id < b.source_id ? -1 : 1))]) {
    const days = [...seriesOf(order, key)].map(([date, day]) => [date, Math.round(day.value)]);
    assert.deepEqual(
      sorted(days, ([one], [two]) => (String(one) < String(two) ? -1 : 1)),
      chart.map(({ date, value }) => [date, Math.round(value * scale)]),
      name,
    );
  }
}
// Two devices: the first record counts, not the sum. Sensitive and unknown metrics are ignored.
{
  const items = [
    record(stepsId, '2026-03-10', 4000),
    record(stepsId, '2026-03-10', 4100),
    record('healthmd.health_data#/reproductiveHealth/menstrualFlow', '2026-03-10', 2),
    record('healthmd.health_data#/symptoms/headache', '2026-03-10', 1),
    record('healthmd.health_data#/mindfulness/averageValence', '2026-03-10', 0.2),
  ];
  assert.deepEqual(dailySeries('me', items).length, 1);
  assert.equal(seriesOf(items, 'steps').get('2026-03-10').value, 4000);
}
// Screen time: app totals before sessions, a phone's own records before other devices' copies,
// summed over devices, one citation per device and metric. A partial day is left out.
{
  const day = '2026-03-10';
  /** @param {string} type @param {number} minutes @param {string} device @param {object} [native] @param {object} [change] */
  const used = (type, minutes, device, native = {}, change = {}) =>
    record(
      `screentime.md.device-day#${type}`,
      day,
      { type, native: { durationMs: minutes * 60000, ...native } },
      { artifact: { artifact_id: device, schema_version: 1 }, ...change },
    );
  const items = [
    used('applications', 30, 'phone', { ownDevice: true }),
    used('applications', 20, 'phone', { ownDevice: true }),
    used('applications', 500, 'phone', { ownDevice: false }),
    used('sessions', 45, 'phone'),
    used('sessions', 60, 'mac'),
  ];
  const found = seriesOf(items, 'screen').get(day);
  assert.equal(found.value, 110 * 60);
  assert.equal(found.records.length, 2);
  assert.equal(
    seriesOf([...items, used('sessions', 1, 'mac', {}, { capture_status: 'partial' })], 'screen')
      .size,
    0,
  );
}
// Time away needs a home, and a day with a visit that never ended is unknown.
{
  /** @param {string} date @param {string|null} home @param {string|null} left */
  const day = (date, home, left) => [
    ...(home ? [record('whereday.visits#place', date, { id: home, kind: 'home' })] : []),
    record('whereday.visits#visit', date, {
      place_id: 'home',
      arrivedAt: `${date}T00:00:00Z`,
      departedAt: `${date}T08:00:00Z`,
    }),
    record('whereday.visits#visit', date, {
      place_id: null,
      arrivedAt: `${date}T09:00:00Z`,
      departedAt: left,
    }),
  ];
  assert.equal(seriesOf(day('2026-03-10', null, '2026-03-10T12:00:00Z'), 'away').size, 0);
  const days = seriesOf(
    [...day('2026-03-10', 'home', '2026-03-10T12:00:00Z'), ...day('2026-03-11', 'home', null)],
    'away',
  );
  assert.deepEqual(
    [...days].map(([date, { value }]) => [date, value]),
    [['2026-03-10', 3 * 3600]],
  );
}

// ---------------------------------------------------------------- patterns

/** @param {string} metric @param {(date:string, index:number)=>number|null} value */
const daily = (metric, value) =>
  dates.flatMap((date, index) => {
    const found = value(date, index);
    return found === null ? [] : [record(metric, date, found)];
  });
/** @param {ReturnType<typeof record>[]} mine @param {ReturnType<typeof record>[]} [theirs] */
const patternsOf = (mine, theirs = []) =>
  findPatterns('me', [...dailySeries('me', mine), ...dailySeries('other', theirs)], end);
/** @param {string} date */
const sunday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() === 0;

// Noise alone: 1000 people with 4 unrelated measures get next to nothing.
{
  let found = 0;
  for (let person = 0; person < 1000; person += 1) {
    const random = noise(person * 7919 + 1);
    found += patternsOf([
      ...daily(sleepId, () => 25200 + 3600 * random()),
      ...daily(stepsId, () => 8000 + 4000 * random()),
      ...daily('healthmd.health_data#/heart/restingHeartRate', () => 60 + 6 * random()),
      ...daily('healthmd.health_data#/heart/hrv', () => 50 + 20 * random()),
    ]).length;
  }
  console.log(`unrelated data: ${found} patterns over 1000 people`);
  assert.ok(found <= 100, `${found} false patterns`);
}
// A change between the two halves; the numbers are the averages.
{
  const random = noise(3);
  const [change] = patternsOf(
    daily(sleepId, (_, index) => (index < 28 ? 27000 : 24600) + 300 * Math.sign(random())),
  );
  assert.equal(change?.kind, 'change');
  assert.match(change.facts.difference ?? '', /^\d+ min less$/);
  assert.deepEqual(change.basis, { count: 56, of: 56, unit: 'nights' });
  assert.equal(change.inputs[0]?.record_ids.length, 56);
}
// A night goes with the day before it, and a day with the night before it.
{
  const random = noise(5);
  const walked = dates.map(() => (random() > 0 ? 12000 : 4000) + 500 * random());
  const nights = patternsOf([
    ...daily(stepsId, (_, index) => walked[index] ?? 0),
    ...daily(sleepId, (_, index) => ((walked[index] ?? 0) > 8000 ? 28800 : 25200) + 600 * random()),
  ]).find((pattern) => pattern.facts.when?.startsWith('nights after days with at least'));
  assert.match(nights?.facts.difference ?? '', / min more$|^1 h more$/);
  const slept = dates.map(() => (random() > 0 ? 28800 : 21600) + 600 * random());
  const days = patternsOf([
    ...daily(sleepId, (_, index) => slept[index] ?? 0),
    ...daily(stepsId, (_, index) =>
      index ? ((slept[index - 1] ?? 0) > 25200 ? 11000 : 6000) + 500 * random() : null,
    ),
  ]).find((pattern) => pattern.facts.when?.startsWith('days after nights'));
  assert.match(days?.facts.difference ?? '', /^[45],\d00 steps more$/);
}
// Someone else's data appears only next to the person's own.
{
  const random = noise(11);
  /** @param {number} dip */
  const nights = (dip) =>
    daily(sleepId, (date) => 27000 - (sunday(date) ? dip : 0) + 900 * random());
  assert.deepEqual(patternsOf([], nights(3600)), []);
  const both = patternsOf(nights(3600), nights(3000)).find((p) => p.kind === 'together');
  assert.ok(both?.plain.includes('{{person:1}}') && both.facts.when === 'Sunday nights');
  assert.deepEqual(
    both?.inputs.map((input) => input.owner),
    ['me', 'other'],
  );
  assert.ok(!patternsOf(nights(3600), nights(-3000)).some((p) => p.kind === 'together'));
}

// ---------------------------------------------------------------- wording

{
  const random = noise(13);
  const nights = (/** @type {number} */ dip) =>
    daily(sleepId, (date) => 27000 - (sunday(date) ? dip : 0) + 900 * random());
  const found = patternsOf(nights(3600), nights(3000));
  const own = found.find((pattern) => pattern.kind === 'weekday');
  const both = found.find((pattern) => pattern.kind === 'together');
  assert.ok(own && both);
  for (const pattern of found) assert.equal(wordingProblem(pattern.plain, pattern), null);
  const { on_those: then, difference } = own.facts;
  assert.equal(wordingProblem(`You slept ${then} on Sunday nights, ${difference}.`, own), null);
  assert.equal(
    wordingProblem('You sleep less on Sunday nights. You could try winding down earlier.', own),
    null,
  );
  for (const [text, problem] of [
    ['', 'length'],
    ['a'.repeat(301), 'length'],
    ['You slept 3 h 7 min on Sunday nights.', 'number'],
    [`You slept 1${then} on Sunday nights.`, 'number'],
    [`You slept ${then} on 5 Sunday nights.`, 'number'],
    ['Work stress causes your short Sunday nights.', 'words'],
    ['This could be a sign of insomnia.', 'words'],
    ['You should see a doctor about your sleep.', 'words'],
    ['You and {{person:1}} sleep less on Sunday nights.', 'person'],
    ['You sleep less on Sunday nights {{name}}.', 'person'],
  ])
    assert.equal(wordingProblem(String(text), own), problem, String(text));
  assert.equal(wordingProblem('You both sleep less on Sunday nights.', both), 'person');
}
console.log('insight patterns verified: daily numbers, thresholds, citations and wording rules');
