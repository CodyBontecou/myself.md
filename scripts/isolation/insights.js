// Weekly insights (docs/cloud/agents.md): a finding about two people shows only while the reader
// may see everything it cites. The person's own finding is the control: it stays when a relative's
// data goes, so an empty list never passes for a hidden one. Runs after the family cases, when
// every adult is out of ana's family and kid is a child in none.
import assert from 'node:assert/strict';
import { sleepDay } from './world.js';
import { japaneseTeen, joinFamily } from './cast.js';

/** @typedef {import('./world.js').Person} Person */

/** @param {number} back days before today (UTC) */
const dateOf = (back) => new Date(Date.now() - back * 86_400_000);
const day = (/** @type {Date} */ date) => date.toISOString().slice(0, 10);
const wait = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));
const sleep = { type: 'some', categories: ['sleep'], metric_ids: [] };
const family = { audience: { type: 'family' }, what: sleep };

/** Eight weeks of sleep with short Sundays, up to yesterday: enough for a pattern on any weekday.
 * @param {Person} person @param {import('./world.js').Connection} connection */
async function eightWeeks(person, connection) {
  const days = Array.from({ length: 56 }, (_, index) => index + 1);
  while (days.length)
    // oxlint-disable-next-line no-await-in-loop -- a few at a time, as an app would
    await Promise.all(
      days.splice(0, 8).map((back) => {
        const date = dateOf(back);
        const seconds = 27_000 + (back % 5) * 120 - (date.getUTCDay() === 0 ? 5400 : 0);
        return person.send(connection, sleepDay(person, day(date), seconds));
      }),
    );
}
/** @param {Person} person @returns {Promise<any[]>} */
const list = async (person) => (await person.ok('/api/cloud/insights?limit=50')).insights;
/** Findings that name `other`. @param {any[]} insights @param {Person} other */
const about = (insights, other) =>
  insights.filter((insight) =>
    insight.people.some((/** @type {any} */ person) => person.name === other.subject),
  );
/** Start a run and wait until it has stored something new. @param {Person} person */
async function runFor(person) {
  const before = new Set((await list(person)).map((insight) => insight.id));
  await person.ok('/api/cloud/insights/run', { method: 'POST' });
  const begin = performance.now();
  while (performance.now() - begin < 120_000) {
    // oxlint-disable-next-line no-await-in-loop -- polling
    const now = await list(person);
    if (now.some((insight) => !before.has(insight.id))) {
      console.log(`     a weekly run took ${Math.round(performance.now() - begin)} ms`);
      return now;
    }
    // oxlint-disable-next-line no-await-in-loop
    await wait(500);
  }
  throw new Error(`${person.name}'s weekly run stored nothing in two minutes`);
}

/** Reads of `owner`'s data by `reader`'s weekly run. @param {Person} owner @param {Person} reader */
const scheduledReads = async (owner, reader) =>
  (await owner.ok('/api/cloud/access-log?limit=200')).entries.filter(
    (/** @type {any} */ entry) =>
      entry.client.kind === 'scheduled' && entry.viewer.name === reader.subject,
  );

/** Ben and kid join ana's family again, each with eight weeks of sleep; kid's is shared with it.
 * @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function insightPeople({ test, people, connections }, { kid }) {
  const { ana, ben, cat } = people;
  test('agents: a family with eight weeks of data', async () => {
    await cat.call(`/api/cloud/family/members/${await cat.handleOf(kid)}`, { method: 'DELETE' });
    await ana.stopAll();
    await joinFamily(ana, ben, { role: 'member' });
    await joinFamily(ana, kid, japaneseTeen);
    const [benHealth, kidHealth] = await Promise.all([
      ben.connect('health_md'),
      kid.connect('health_md'),
    ]);
    await Promise.all([
      eightWeeks(ana, connections.anaHealth),
      eightWeeks(ben, benHealth),
      eightWeeks(kid, kidHealth),
    ]);
    const ward = await ana.handleOf(kid);
    assert.equal((await ana.share(family, `?owner=${ward}`)).status, 200, "the child's share");
  });
}

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function insightCases({ test, world, people }, { kid }) {
  const { ana, ben, eve } = people;
  /** Ben's own findings always show; those about ana show or don't. @param {boolean} shown @param {string} when */
  const aboutAna = async (shown, when) => {
    const insights = await list(ben);
    assert.ok(
      insights.some((insight) => insight.people.length === 0),
      `${when}: ben still has his own findings`,
    );
    assert.equal(about(insights, ana).length > 0, shown, `${when}: findings about ana`);
    const tool = await ben.tool('myselfmd_list_insights', { limit: 50 });
    assert.deepEqual(
      tool.structuredContent.insights.map((/** @type {any} */ insight) => insight.id),
      insights.map((insight) => insight.id),
      `${when}: ben's assistant sees the same list`,
    );
    if (!shown) assert.ok(!JSON.stringify(insights).includes(ana.subject), `${when}: her name`);
  };
  /** @param {Record<string, unknown>} [choice] */
  const anaShares = async (choice = {}) => {
    const answer = await ana.share({ ...family, ...choice });
    assert.equal(answer.status, 200, answer.text);
  };

  test('insights: a finding uses what a relative shares, and only its reader sees it', async () => {
    await anaShares({ sensitive: ['symptoms'] });
    const insights = await runFor(ben);
    await aboutAna(true, 'while shared');
    assert.deepEqual(about(insights, kid), [], "a child's data is in nobody else's finding");
    assert.ok(!/symptom|headache/i.test(JSON.stringify(insights)), 'nothing sensitive');
    for (const other of [ana, eve, kid])
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await list(other), [], `${other.name} doesn't see ben's findings`);
  });

  test("insights: an export holds only findings about the person's own data", async () => {
    await aboutAna(true, 'while shared');
    const insights = await list(ben);
    const shared = about(insights, ana);
    const own = insights.filter((insight) => insight.people.length === 0);
    const { status, text } = await ben.download((await ben.export()).parts[0].url);
    assert.equal(status, 200);
    // A file can't be hidden again when the share ends.
    for (const { id } of own) assert.ok(text.includes(id), 'his own finding is there');
    for (const { id } of shared) assert.ok(!text.includes(id), 'a finding about ana is not');
    assert.ok(!text.includes(ana.subject), 'nor her name');
    assert.ok(!text.includes('{{person'), 'nor a finding with a gap where a name goes');
  });

  test("insights: the run's reads are in the relative's access log, without sensitive data", async () => {
    const { entries } = await ana.ok('/api/cloud/access-log?limit=200');
    const reads = entries.filter((/** @type {any} */ entry) => entry.client.kind === 'scheduled');
    assert.ok(reads.length > 0);
    for (const entry of reads) {
      assert.equal(entry.viewer.name, ben.subject);
      assert.equal(entry.principal, 'agent');
      assert.ok(!entry.categories.includes('symptoms'), 'it never asks for symptoms');
    }
    const kids = await kid.ok('/api/cloud/access-log?limit=200');
    assert.ok(
      !kids.entries.some((/** @type {any} */ entry) => entry.client.kind === 'scheduled'),
      "a child's data is never read for a relative's insights",
    );
  });

  test('insights: a narrowed, expired or stopped share hides the finding at once', async () => {
    await anaShares({ what: { ...sleep, categories: ['activity'] } });
    await aboutAna(false, 'narrowed to activity');
    const from = day(dateOf(3));
    await anaShares({ from });
    await aboutAna(false, 'narrowed to three days');
    const until = Date.now() + 6000;
    await anaShares({ until: new Date(until).toISOString() });
    await aboutAna(true, 'shared again');
    await wait(until - Date.now() + 1000);
    await aboutAna(false, 'expired');
    await anaShares();
    await aboutAna(true, 'shared once more');
    await ana.stopAll();
    await aboutAna(false, 'stopped');
  });

  test('insights: leaving the family hides the finding', async () => {
    await anaShares();
    await aboutAna(true, 'in the family');
    await ben.ok('/api/cloud/family/leave', { body: { confirm: 'leave' } });
    await aboutAna(false, 'after leaving');
    await joinFamily(ana, ben, { role: 'member' });
    await aboutAna(true, 'back in the family');
  });

  test('insights: a child gets no run and no list, in a family or not', async () => {
    for (const when of ['in the family', 'removed from it']) {
      if (when !== 'in the family')
        // oxlint-disable-next-line no-await-in-loop
        await ana.ok(`/api/cloud/family/members/${await ana.handleOf(kid)}`, { method: 'DELETE' });
      // oxlint-disable-next-line no-await-in-loop
      await kid.call('/api/cloud/insights/run', { method: 'POST' });
      // Ben's run starts later and finishes, so the child's had its chance.
      // oxlint-disable-next-line no-await-in-loop
      await runFor(ben);
      // oxlint-disable-next-line no-await-in-loop
      await wait(world.target.local ? 1000 : 10_000);
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await list(kid), [], when);
      // oxlint-disable-next-line no-await-in-loop
      const tool = await kid.tool('myselfmd_list_insights');
      assert.ok(tool.isError || tool.structuredContent.insights.length === 0, `${when}: assistant`);
      // oxlint-disable-next-line no-await-in-loop
      const reads = await scheduledReads(ana, kid);
      assert.deepEqual(reads, [], `${when}: nothing was read for the child`);
    }
  });

  test('insights: deleting one cited day hides the finding, for good', async () => {
    await aboutAna(true, 'before');
    const cited = Array.from({ length: 7 }, (_, index) => dateOf(index + 1)).find(
      (date) => date.getUTCDay() === 0,
    );
    assert.ok(cited);
    const date = day(cited);
    await ana.ok('/api/cloud/delete', {
      body: { selection: { type: 'dates', start_date: date, end_date: date }, confirm: 'delete' },
    });
    await aboutAna(false, 'after deleting a Sunday');
  });

  test("insights: deleting the relative's account hides the finding", async () => {
    await runFor(ben);
    await aboutAna(true, 'a new run without the deleted day');
    await ana.erase();
    await aboutAna(false, 'after deleting the account');
  });
}
