// Daily names (docs/cloud/sharing-api.md, series; core/daily-names.js): one number per day put
// together from several records, some of them re-dated. Only what the viewer may read of those
// records may count. Runs while ben and kid are in ana's family (`insightPeople`).
import assert from 'node:assert/strict';
import { nightDay } from './world.js';

/** @typedef {import('./world.js').Person} Person */
/** @typedef {{date:string, value:number}} Day */

const [first, second, third, morning] = /** @type {const} */ ([
  '2026-07-10',
  '2026-07-11',
  '2026-07-12',
  '2026-07-13',
]);
const sleep = 'health.sleep_minutes';
const steps = 'health.steps';
// The first night is stored twice, and the two differ. The third is filed under its morning.
const nights = [
  { date: first, value: 420 },
  { date: second, value: 360 },
  { date: third, value: 450 },
];
const walked = [
  { date: first, value: 1000 },
  { date: second, value: 2000 },
];

/** What `person` gets of `owner`'s days; a refusal is nothing. @param {Person} person
 * @param {string|null} owner @param {string} metric @param {'web'|'assistant'|'mcp'} [via]
 * @returns {Promise<Day[]>} */
async function daysOf(person, owner, metric, via = 'web') {
  const range = { metric, start: first, end: third };
  if (via === 'mcp') {
    const input = { ...range, people: [owner ?? 'me'] };
    const result = await person.tool('myselfmd_daily_series', input);
    return result.structuredContent?.series?.[0]?.days ?? [];
  }
  const query = new URLSearchParams({ ...range, ...(owner ? { owner } : {}) });
  const answer = await person.call(`/api/cloud/series?${query}`, { as: via });
  assert.ok(answer.status < 500, `${person.name}: ${answer.status} ${answer.text.slice(0, 200)}`);
  return answer.value?.series?.[0]?.days ?? [];
}

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function dailyNameCases({ test, people, connections }, { kid }) {
  const { ana, ben, eve } = people;
  /** @param {{categories?:string[], metric_ids?:string[]}} what @param {Record<string, unknown>} [choice] @param {string} [query] */
  const share = async (what, choice = {}, query = '') => {
    const answer = await ana.share(
      {
        audience: { type: 'family' },
        what: { type: 'some', categories: [], metric_ids: [], ...what },
        ...choice,
      },
      query,
    );
    assert.equal(answer.status, 200, answer.text);
  };
  /** @param {Person} owner @param {readonly Day[]} slept @param {readonly Day[]} went @param {string} when */
  const benSees = async (owner, slept, went, when) => {
    const handle = await ben.handleOf(owner);
    assert.ok(handle, `ben knows ${owner.name}`);
    for (const via of /** @type {const} */ (['web', 'assistant', 'mcp'])) {
      // oxlint-disable-next-line no-await-in-loop
      const got = await Promise.all([sleep, steps].map((name) => daysOf(ben, handle, name, via)));
      assert.deepEqual(got, [slept, went], `${when}, over ${via}`);
    }
  };

  test('daily names: only what is shared counts, in every category and date', async () => {
    await ana.stopAll();
    const kidHealth = await kid.connect('health_md');
    for (const [person, connection] of /** @type {const} */ ([
      [ana, connections.anaHealth],
      [kid, kidHealth],
    ]))
      for (const file of [
        nightDay(person, first, { sleep: { totalDuration: 25_200, total_hours: 5 }, steps: 1000 }),
        nightDay(person, second, { sleep: { total_hours: 6 }, steps: 2000 }),
        nightDay(person, morning, { sleep: { totalDuration: 27_000 }, steps: 3000 }, 11),
      ])
        // oxlint-disable-next-line no-await-in-loop
        await person.send(connection, file);
    // Their own days show, so nothing below passes because there was nothing to see.
    for (const person of [ana, kid]) {
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await daysOf(person, null, sleep), nights, person.name);
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await daysOf(person, null, steps), walked, person.name);
    }
    await benSees(ana, [], [], 'without a share');
    await share({ categories: ['activity'] });
    await benSees(ana, [], walked, 'activity only');
    await share({ categories: ['sleep'] });
    await benSees(ana, nights, [], 'sleep only');
    const anas = String(await ben.handleOf(ana));
    for (const guess of [anas, ana.subject])
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await daysOf(eve, guess, sleep), [], 'a stranger with her handle or name');
    await share({ categories: ['sleep', 'activity'] }, { from: second });
    await benSees(ana, nights.slice(1), walked.slice(1), 'from the second day');
    // One of the two sources: the other one's number must not show through.
    await share({ metric_ids: ['healthmd.health_data#/sleep/total_hours'] });
    const hours = [
      { date: first, value: 300 },
      { date: second, value: 360 },
    ];
    await benSees(ana, hours, [], 'only the hours');
    await ana.stopAll();
    await benSees(ana, [], [], 'stopped');
  });

  test("daily names: a child's show only by the guardian's share, never to an assistant of theirs", async () => {
    const ward = await ana.handleOf(kid);
    const owner = `?owner=${ward}`;
    await share({ categories: ['screen_time'] }, {}, owner);
    assert.deepEqual(await daysOf(ana, ward, sleep), [], 'a guardian without a share');
    await benSees(kid, [], [], 'without a share of them');
    await share({ categories: ['sleep'] }, {}, owner);
    await benSees(kid, nights, [], 'the guardian shared sleep');
    await share({ categories: ['sleep'] });
    const anas = await kid.handleOf(ana);
    assert.deepEqual(await daysOf(kid, anas, sleep), nights, 'the child, on the web');
    for (const via of /** @type {const} */ (['assistant', 'mcp']))
      for (const whose of [null, anas])
        for (const name of [sleep, steps])
          // oxlint-disable-next-line no-await-in-loop
          assert.deepEqual(await daysOf(kid, whose, name, via), [], `the child's, ${via}`);
    await ana.stopAll();
  });
}
