// Late phone use (docs/cloud/sharing-api.md, `screentime.late_phone_minutes`): a number per evening
// worked out from the screen time of that day and the next morning. It must show only to someone
// who may read both. Runs while ben and kid are in ana's family (`insightPeople`).
import assert from 'node:assert/strict';
import { lateDay } from './world.js';

/** @typedef {import('./world.js').Person} Person */
/** @typedef {{date:string, value:number, provisional:boolean}} Evening */

const metric = 'screentime.late_phone_minutes';
const [first, second, third] = /** @type {const} */ (['2026-06-10', '2026-06-11', '2026-06-12']);
// Every day has 20 minutes at 01:00 and 30 at 23:00; the last evening's next morning is missing.
const evenings = [
  { date: first, value: 50, provisional: false },
  { date: second, value: 50, provisional: false },
  { date: third, value: 30, provisional: true },
];
const screen = { type: 'some', categories: ['screen_time'], metric_ids: [] };
const range = `metric=${metric}&start=${first}&end=${third}`;

/** What `person` gets of `owner`'s evenings; a refusal is nothing. @param {Person} person
 * @param {string|null} owner @param {'web'|'assistant'|'mcp'} [via] @returns {Promise<Evening[]>} */
async function eveningsOf(person, owner, via = 'web') {
  if (via === 'mcp') {
    const result = await person.tool('myselfmd_daily_series', {
      metric,
      start: first,
      end: third,
      people: [owner ?? 'me'],
    });
    return result.structuredContent?.series?.[0]?.days ?? [];
  }
  const answer = await person.call(
    `/api/cloud/series?${range}${owner ? `&owner=${encodeURIComponent(owner)}` : ''}`,
    { as: via },
  );
  assert.ok(answer.status < 500, `${person.name}: ${answer.status} ${answer.text.slice(0, 200)}`);
  return answer.value?.series?.[0]?.days ?? [];
}
/** Wait for the store to have worked out these evenings. @param {Person} person @param {Evening[]} expected */
async function settled(person, expected) {
  const until = Date.now() + 30_000;
  let now = await eveningsOf(person, null);
  while (JSON.stringify(now) !== JSON.stringify(expected) && Date.now() < until) {
    // oxlint-disable-next-line no-await-in-loop -- polling
    await new Promise((done) => setTimeout(done, 300));
    // oxlint-disable-next-line no-await-in-loop
    now = await eveningsOf(person, null);
  }
  assert.deepEqual(now, expected, `${person.name}'s own evenings`);
}

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function lateUseCases({ test, world, people, connections }, { kid }) {
  const { ana, ben, eve } = people;
  /** @param {Record<string, unknown>} [choice] @param {string} [query] */
  const shareScreen = async (choice = {}, query = '') => {
    const answer = await ana.share(
      { audience: { type: 'family' }, what: screen, ...choice },
      query,
    );
    assert.equal(answer.status, 200, answer.text);
  };
  /** Ben sees exactly these evenings of `owner`, whichever way he reads. @param {Person} owner @param {readonly Evening[]} expected @param {string} when */
  const benSees = async (owner, expected, when) => {
    const handle = await ben.handleOf(owner);
    assert.ok(handle, `ben knows ${owner.name}`);
    for (const via of /** @type {const} */ (['web', 'assistant', 'mcp']))
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await eveningsOf(ben, handle, via), expected, `${when}, over ${via}`);
  };

  test('late phone use: nobody sees it without a share of screen time', async () => {
    await ana.stopAll();
    const kidScreen = await kid.connect('screentime_md');
    for (const date of [first, second, third])
      // oxlint-disable-next-line no-await-in-loop
      await Promise.all([
        ana.send(connections.anaScreen, lateDay(ana, date)),
        kid.send(kidScreen, lateDay(kid, date)),
      ]);
    // Their own evenings show, so nothing below passes because there was nothing to see.
    await Promise.all([settled(ana, evenings), settled(kid, evenings)]);
    await benSees(ana, [], 'without a share');
    const sleep = { type: 'some', categories: ['sleep', 'activity'], metric_ids: [] };
    await shareScreen({ what: sleep });
    await benSees(ana, [], 'sleep and activity only');
    // It can't be shared on its own either: refused, or it opens nothing.
    const alone = { type: 'some', categories: ['sleep'], metric_ids: [metric] };
    await ana.share({ audience: { type: 'family' }, what: alone });
    await benSees(ana, [], 'the measure alone');
  });

  test('late phone use: shows with screen time, and an evening only with the next morning', async () => {
    await shareScreen();
    await benSees(ana, evenings, 'screen time shared');
    const anas = String(await ben.handleOf(ana));
    for (const guess of [anas, ana.subject]) {
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await eveningsOf(eve, guess), [], 'a stranger with her handle or name');
    }
    await shareScreen({ from: second });
    await benSees(ana, evenings.slice(1), 'from the second day');
    const until = Date.now() + 6000;
    await shareScreen({ until: new Date(until).toISOString() });
    assert.deepEqual(await eveningsOf(ben, anas), evenings, 'shared again');
    await new Promise((done) => setTimeout(done, until - Date.now() + 1000));
    await benSees(ana, [], 'expired');
    await shareScreen();
    await benSees(ana, evenings, 'shared once more');
    await ana.stopAll();
    await benSees(ana, [], 'stopped');
  });

  test('late phone use: looking is in the access log, without the minutes', async () => {
    const { entries } = await ana.ok('/api/cloud/access-log?limit=200');
    const reads = entries.filter(
      (/** @type {any} */ entry) =>
        entry.viewer.name === ben.subject && entry.categories.includes('screen_time'),
    );
    assert.ok(reads.length > 0, "ben's reads are listed");
    assert.ok(!/"(?:value|minutes|provisional)"/.test(JSON.stringify(reads)));
    assert.ok(!entries.some((/** @type {any} */ entry) => entry.viewer.name === eve.subject));
  });

  test("late phone use: a child's shows only by the guardian's share, never to an assistant of theirs", async () => {
    const ward = await ana.handleOf(kid);
    assert.deepEqual(await eveningsOf(ana, ward), [], 'a guardian without a share');
    await benSees(kid, [], 'without a share');
    await shareScreen({}, `?owner=${ward}`);
    await benSees(kid, evenings, 'the guardian shared it');
    await shareScreen();
    const anas = await kid.handleOf(ana);
    assert.ok(anas, 'the child knows ana');
    assert.deepEqual(await eveningsOf(kid, anas), evenings, 'the child, on the web');
    for (const via of /** @type {const} */ (['assistant', 'mcp']))
      for (const owner of [null, anas])
        // oxlint-disable-next-line no-await-in-loop
        assert.deepEqual(await eveningsOf(kid, owner, via), [], `the child's assistant, ${via}`);
  });

  test('late phone use: deleted screen time leaves the evenings it was part of', async () => {
    await benSees(ana, evenings, 'before');
    /** @param {string} date */
    const remove = (date) =>
      ana.ok('/api/cloud/delete', {
        body: { selection: { type: 'dates', start_date: date, end_date: date }, confirm: 'delete' },
      });
    await remove(third);
    const left = [evenings[0], { date: second, value: 30, provisional: true }];
    await settled(ana, /** @type {Evening[]} */ (left));
    await benSees(ana, /** @type {Evening[]} */ (left), 'a next morning deleted');
    // Gone when the delete is accepted, not when it is done.
    const { hold } = world.target;
    const device = ana.canary('device', '2026-01-01');
    await hold?.(device, 0);
    try {
      const job = await remove(first);
      await benSees(ana, /** @type {Evening[]} */ (left.slice(1)), 'an evening deleted');
      await hold?.(device, null);
      await ana.removed(job);
    } finally {
      await hold?.(device, null);
    }
    await benSees(ana, /** @type {Evening[]} */ (left.slice(1)), 'once it is done');
    await ana.stopAll();
  });
}
