// The health explorer (docs/cloud/explorer.md) on the real upload route, CloudStore and routes under
// Node (cloud-world.js): daily numbers from sealed values and from files, night dating, one day
// hour by hour, patterns and reviews, notes and pins, what a delete and an export do with them,
// and that nobody else reaches any of it. Synthetic accounts and fictional values only.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { shiftDate } from '../core/daily-names.js';
import { clockInstant } from '../core/day-timeline.js';
import { placeOf, usualRange } from '../core/explore.js';
import { explorerMetric, explorerMetrics } from '../core/explorer-metrics.js';
import { periodOf, periodsUntil } from '../core/explore-review.js';
import {
  connect,
  directoryDb,
  env,
  manifestOf,
  regionOf,
  stores,
  storeOf,
  upload,
  workerModule,
} from './cloud-world.js';

const { cloudSharingRequest } = await workerModule('../worker/cloud/sharing-routes.js');
const { openNotes } = await workerModule('../worker/cloud/explorer-store.js');

/** @param {string} account @param {string} path @param {{method?:string, body?:unknown, client?:string}} [options] */
async function call(account, path, { method = 'GET', body, client = 'myselfmd-dashboard' } = {}) {
  const response = await cloudSharingRequest(
    new Request(`https://cloud.test/api/cloud/${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
    { subject: `subject-${account}`, client, country: 'US' },
  );
  assert.ok(response, path);
  return { status: response.status, body: /** @type {any} */ (await response.json()) };
}
/** @param {string} account */
const rawStore = (account) =>
  /** @type {any} */ (stores.get(regionOf(account) === 'eu' ? `eu/${account}` : account));

const today = new Date().toISOString().slice(0, 10);
const count = 70;
const first = shiftDate(today, -count);
/** Every third day has exercise, and a longer night after it. @param {number} index */
const fact = (index) => ({
  exercise: index % 3 === 0 ? 45 : 10,
  sleep: (index % 3 === 0 ? 480 : 420) + (index % 7),
  steps: 6000 + (index % 5) * 100,
});
/** @param {string} date @param {number} index @param {number} [version] */
function file(date, index, version = 8) {
  const { exercise, sleep, steps } = fact(index);
  const next = shiftDate(date, 1);
  return new TextEncoder().encode(
    JSON.stringify({
      schema: 'healthmd.health_data',
      schema_version: version,
      date,
      time_context: { calendar_timezone: 'America/New_York', timestamp_timezone: 'UTC' },
      sleep: {
        totalDuration: sleep * 60,
        deepSleep: 3600,
        sleepStages: [
          { stage: 'inBed', startDate: `${next}T03:00:00Z`, endDate: `${next}T11:00:00Z` },
          { stage: 'core', startDate: `${next}T04:00:00Z`, endDate: `${next}T05:00:00Z` },
          { stage: 'deep', startDate: `${next}T05:00:00Z`, endDate: `${next}T06:00:00Z` },
        ],
      },
      activity: {
        steps,
        exerciseMinutes: exercise,
        vo2Max: 40,
        vo2MaxCarriedForward: index % 2 === 1,
      },
      heart: {
        restingHeartRate: 55 + (index % 3),
        heartRateSamples: [
          { timestamp: `${date}T16:01:00Z`, value: 70 },
          { timestamp: `${date}T16:04:00.123456789Z`, value: 80 },
        ],
      },
      vitals: { bloodOxygen: 0.97 },
      workouts: [
        {
          type: 'Walking "loop"',
          startTimeISO: `${date}T18:00:00Z`,
          endTimeISO: `${date}T18:50:00Z`,
          duration: 3000,
          distance: 4000,
          avgHeartRate: 104,
          route: [{ latitude: 1, longitude: 2 }],
        },
      ],
      healthkit_record_archive: {
        schema: 'healthmd.healthkit_records',
        schema_version: 1,
        capture_status: 'complete',
        // A phone and a watch counting the same walk.
        records: [
          ['iPhone', 1000],
          ['Watch', 1200],
        ].map(([model, value]) => ({
          object_type_identifier: 'HKQuantityTypeIdentifierStepCount',
          device: { model },
          start_date: `${date}T18:00:00.000000000Z`,
          end_date: `${date}T19:00:00.000000000Z`,
          selected_metric_ids: ['steps'],
          payload: { type: 'quantity', unit: 'count', value, sum: { unit: 'count', value } },
          record_kind: 'quantity',
        })),
      },
    }),
  );
}

// ---------------------------------------------------------------- the rules on their own
{
  const ids = explorerMetrics.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length, 'metric ids are unique');
  const metric = explorerMetric('health.resting_heart_rate');
  assert.ok(metric);
  const days = new Map(
    Array.from({ length: 20 }, (_, i) => [shiftDate('2026-06-01', -1 - i), 50 + (i % 10)]),
  );
  assert.equal(usualRange(days, '2026-06-01'), null, '20 days are too few for a usual range');
  days.set('2026-05-01', 55);
  const usual = usualRange(days, '2026-06-01');
  assert.ok(usual && usual[0] >= 50 && usual[1] <= 59);
  days.set('2026-06-01', 500);
  assert.deepEqual(usualRange(days, '2026-06-01'), usual, 'the day itself doesn’t count');
  assert.equal(placeOf(metric, 58.4, [50, 58]), 'in', 'judged on the number shown');
  assert.equal(placeOf(metric, 59, [50, 58]), 'above');
  assert.equal(placeOf(metric, 59, null), null);
  assert.equal(
    new Date(clockInstant('2026-03-08', 6, 'America/New_York')).toISOString(),
    '2026-03-08T10:00:00.000Z',
  );
  assert.equal(
    new Date(clockInstant('2026-03-07', 6, 'America/New_York')).toISOString(),
    '2026-03-07T11:00:00.000Z',
  );
  assert.deepEqual(
    [
      periodOf('2026-W53')?.start,
      periodOf('2026-W01')?.start,
      periodOf('2027-W53'),
      periodOf('2026-13'),
    ],
    ['2026-12-28', '2025-12-29', null, null],
  );
  assert.equal(periodsUntil('2027-01-02', '2026-11-20').weeks[0]?.id, '2026-W53');
  console.log('PASS rules: usual range, comparison as shown, clocks and periods');
}

// ---------------------------------------------------------------- before the first upload
{
  const none = await call('stranger_g', `daily?start=${first}&end=${today}`);
  assert.deepEqual([none.status, none.body.metrics], [200, []]);
  assert.deepEqual((await call('nobody', 'notes')).body, { notes: [] });
  assert.equal((await call('nobody', `day?date=${today}`)).status, 404);
}

const credential = await connect('parent_a', 'health_md');
for (let index = 0; index < count; index += 1) {
  const date = shiftDate(first, index);
  const bytes = file(date, index);
  // oxlint-disable-next-line no-await-in-loop -- uploads in order
  await upload(credential, manifestOf(bytes, date), bytes);
}
const range = `start=${first}&end=${shiftDate(today, -1)}`;
/** @param {any} body @param {string} id */
const daysOf = (body, id) =>
  body.metrics.find((/** @type {any} */ item) => item.metric_id === id)?.days;

// ---------------------------------------------------------------- daily numbers
{
  const all = await call('parent_a', `daily?${range}`);
  assert.equal(all.status, 200);
  assert.equal(all.body.pending_days, 0);
  assert.equal(all.body.first_date, first);
  assert.deepEqual(all.body.sent_by, ['Synthetic device']);
  assert.deepEqual(daysOf(all.body, 'health.sleep_minutes')[3], {
    date: shiftDate(first, 3),
    value: fact(3).sleep,
  });
  assert.equal(daysOf(all.body, 'health.steps').length, count);
  assert.equal(daysOf(all.body, 'health.blood_oxygen')[0].value, 97);
  assert.equal(
    daysOf(all.body, 'health.cardio_fitness').length,
    count / 2,
    'repeated cardio fitness estimates are left out',
  );
  assert.equal(daysOf(all.body, 'health.weight'), undefined, 'metrics without data are left out');

  // The same answer from the files, in steps, as before the sealed values are filled in.
  const store = rawStore('parent_a');
  const held = store.sql
    .exec('SELECT series_id, sealed FROM series WHERE sealed IS NOT NULL')
    .toArray();
  store.sql.exec('UPDATE series SET sealed = NULL');
  const pending = [];
  let slow;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each answer reads the next files
    slow = await call('parent_a', `daily?${range}`);
    pending.push(slow.body.pending_days);
    if (pending.length === 1)
      assert.ok(
        daysOf(slow.body, 'health.steps').some(
          (/** @type {any} */ day) => day.date === shiftDate(today, -1),
        ),
        'the newest days come first',
      );
  } while (slow.body.pending_days > 0 && pending.length < 10);
  assert.deepEqual(pending, [46, 22, 0]);
  assert.deepEqual(slow.body.metrics, all.body.metrics);
  for (const row of held)
    store.sql.exec('UPDATE series SET sealed = ? WHERE series_id = ?', row.sealed, row.series_id);

  const one = await call('parent_a', `daily?${range}&metric=health.weight&metric=health.steps`);
  assert.deepEqual(
    one.body.metrics.map((/** @type {any} */ item) => [item.metric_id, item.days.length]),
    [
      ['health.weight', 0],
      ['health.steps', count],
    ],
  );
  for (const bad of ['start=2026-02-30&end=2026-03-01', `${range}&metric=health.nope`, 'start=x'])
    // oxlint-disable-next-line no-await-in-loop
    assert.equal((await call('parent_a', `daily?${bad}`)).status, 400, bad);
  console.log('PASS daily numbers: sealed values and files agree, in steps, nights and units');
}

// ---------------------------------------------------------------- one day
{
  const date = shiftDate(first, 10);
  const { status, body } = await call('parent_a', `day?date=${date}&timezone=Europe/Paris`);
  assert.equal(status, 200);
  assert.equal(body.timezone, 'America/New_York', 'the file’s own zone wins');
  assert.equal(new Date(clockInstant(date, 6, 'America/New_York')).toISOString(), body.starts_at);
  const at = (/** @type {string} */ time) =>
    (Date.parse(time) - Date.parse(body.starts_at)) / 60_000;
  const next = shiftDate(date, 1);
  assert.deepEqual(body.sleep, [
    { stage: 'light', from: at(`${next}T04:00:00Z`), to: at(`${next}T05:00:00Z`) },
    { stage: 'deep', from: at(`${next}T05:00:00Z`), to: at(`${next}T06:00:00Z`) },
  ]);
  assert.equal(body.heart[at(`${date}T16:00:00Z`) / 5], 75);
  const half = at(`${date}T18:00:00Z`) / 30;
  assert.deepEqual(
    [body.steps[half - 1], body.steps[half], body.steps[half + 1]],
    [null, 600, 600],
    'two devices counting one walk aren’t added up',
  );
  assert.deepEqual(body.workouts, [
    {
      name: 'Walking "loop"',
      from: half * 30,
      to: half * 30 + 50,
      distance_m: 4000,
      average_heart_rate: 104,
    },
  ]);
  const none = await call('parent_a', 'day?date=2020-01-01&timezone=Europe/Paris');
  assert.deepEqual([none.body.timezone, none.body.sleep], ['Europe/Paris', []]);
  assert.equal((await call('parent_a', 'day?date=nope')).status, 400);
  console.log('PASS one day: stages, heart rate, steps and workouts on the person’s clock');
}

// ---------------------------------------------------------------- patterns and reviews
{
  const { body } = await call('parent_a', 'patterns');
  const slept = body.patterns.find(
    (/** @type {any} */ item) => item.metric_id === 'health.sleep_minutes',
  );
  assert.match(
    slept.text,
    /^You slept 1 h 00 min longer after days with 30 minutes of exercise or more\.$/,
  );
  assert.ok(body.nothing_clear.length > 0);
  const week = periodsUntil(today, first).weeks[2]?.id;
  const review = await call('parent_a', `review?period=${week}`);
  assert.match(review.body.markdown, /^# Week of /);
  assert.match(review.body.markdown, /\| Sleep \| 7 h /);
  assert.equal((await call('parent_a', 'review?period=2031')).status, 400);
  console.log('PASS patterns and reviews');
}

// ---------------------------------------------------------------- notes and pins
const written = 'Zebra crossing words nobody else uses.\nSecond | line';
{
  const date = shiftDate(today, -2);
  const saved = await call('parent_a', `notes/${date}`, {
    method: 'PUT',
    body: { text: ` ${written} ` },
  });
  assert.deepEqual([saved.status, saved.body.text], [200, written]);
  assert.equal((await call('parent_a', 'notes')).body.notes[0].text, written);
  assert.deepEqual(
    (await call('parent_a', 'notes?start=2020-01-01&end=2020-02-01')).body.notes,
    [],
  );
  const stored = rawStore('parent_a').sql.exec('SELECT * FROM day_notes').toArray();
  assert.ok(
    !Buffer.from(stored[0].sealed).toString('latin1').includes('Zebra'),
    'notes are sealed',
  );
  // A note moved to another date doesn't open there.
  rawStore('parent_a').sql.exec('UPDATE day_notes SET date=?', shiftDate(date, -1));
  await assert.rejects(openNotes(rawStore('parent_a'), 'parent_a'));
  rawStore('parent_a').sql.exec('UPDATE day_notes SET date=?', date);
  for (const [path, body] of /** @type {Array<[string, unknown]>} */ ([
    [`notes/${shiftDate(today, 5)}`, { text: 'x' }],
    ['notes/nope', { text: 'x' }],
    [`notes/${date}`, { text: 'x'.repeat(4001) }],
    [`notes/${date}`, { words: 'x' }],
    ['pins', { pins: ['health.nope'] }],
    ['pins', { pins: explorerMetrics.slice(0, 13).map(({ id }) => id) }],
  ]))
    // oxlint-disable-next-line no-await-in-loop
    assert.equal((await call('parent_a', path, { method: 'PUT', body })).status, 400, path);

  const one = `daily?start=${today}&end=${today}`;
  assert.equal((await call('parent_a', one)).body.pins.length, 4, 'the default pins');
  await call('parent_a', 'pins', { method: 'PUT', body: { pins: ['health.steps'] } });
  assert.deepEqual((await call('parent_a', one)).body.pins, ['health.steps']);
  await call('parent_a', 'pins', { method: 'PUT', body: { pins: [] } });
  assert.deepEqual((await call('parent_a', one)).body.pins, [], 'no pins stays no pins');
}

// ---------------------------------------------------------------- who reaches it
{
  const agent = { client: 'an-assistant' };
  assert.equal((await call('parent_a', 'notes', agent)).body.notes[0].text, written);
  for (const [path, method, body] of /** @type {Array<[string, string, unknown]>} */ ([
    [`notes/${today}`, 'PUT', { text: 'x' }],
    [`notes/${shiftDate(today, -2)}`, 'DELETE', undefined],
    ['pins', 'PUT', { pins: [] }],
  ])) {
    // oxlint-disable-next-line no-await-in-loop
    const refused = await call('parent_a', path, { ...agent, method, body });
    assert.deepEqual([refused.status, refused.body.error], [403, 'handoff_required']);
  }
  // The store refuses an assistant by itself too.
  const viewer = {
    account: 'parent_a',
    principal: 'agent',
    client: { kind: 'mcp', id: 'x', name: 'x' },
  };
  assert.equal(
    (await storeOf('parent_a').explorer('set_note', viewer, { date: today, text: 'x' })).refused
      .status,
    403,
  );
  // Another account's store refuses whoever isn't its owner.
  await assert.rejects(async () => {
    const answer = await storeOf('parent_a').explorer(
      'notes',
      { ...viewer, account: 'parent_b', principal: 'person' },
      {},
    );
    if (answer.refused) throw new Error('refused');
  });
  // Family, with everything shared, still sees no notes: there is no way to name someone else.
  assert.deepEqual((await call('parent_b', 'notes?owner=parent_a')).body.notes, []);
  // A child's assistant reads nothing; the child does.
  for (const path of ['notes', 'patterns', `daily?${range}`, `day?date=${today}`])
    // oxlint-disable-next-line no-await-in-loop
    assert.equal((await call('child_d', path, agent)).status, 403, path);
  const child = { ...viewer, account: 'child_d' };
  assert.equal((await storeOf('child_d').explorer('notes', child, {})).refused.status, 403);
  // Without a guardian's consent to storing, a child's note isn't stored.
  assert.equal(
    (await call('child_d', `notes/${today}`, { method: 'PUT', body: { text: 'x' } })).status,
    403,
  );
  assert.equal((await call('child_d', 'notes')).status, 200);
  console.log('PASS notes and pins: sealed, the person’s own, read-only for assistants');
}

// ---------------------------------------------------------------- delete everything
{
  const store = rawStore('parent_a');
  store.hideAccepted('dates', 'parent_a');
  assert.equal((await call('parent_a', 'notes')).body.notes.length, 1, 'deleting days keeps notes');
  store.hideAccepted('all', 'parent_a');
  assert.deepEqual((await call('parent_a', 'notes')).body.notes, []);
  assert.equal((await call('parent_a', `daily?start=${today}&end=${today}`)).body.pins.length, 4);
  console.log('PASS deletes: everything takes the notes and pins, a date range doesn’t');
}
directoryDb.close();
