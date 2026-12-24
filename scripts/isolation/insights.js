// Weekly insights (docs/cloud/agents.md): a finding about two people shows only while the reader
// may see everything it cites. The person's own finding is the control: it stays when a relative's
// data goes, so an empty list never passes for a hidden one. Runs after the family cases, when
// every adult is out of ana's family and kid is a child in none.
import assert from 'node:assert/strict';
import { sleepDay } from './world.js';
import { japaneseTeen, joinFamily } from './cast.js';
import { filesNaming } from './exports.js';
import { fails } from './family-tools.js';

/** @typedef {import('./world.js').Person} Person */

/** @param {number} back days before today (UTC) */
const dateOf = (back) => new Date(Date.now() - back * 86_400_000);
const day = (/** @type {Date} */ date) => date.toISOString().slice(0, 10);
const wait = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));
const sleep = { type: 'some', categories: ['sleep'], metric_ids: [] };
const family = { audience: { type: 'family' }, what: sleep };

/** Hours of sleep that tell whose a number is: ben's nights are 6 or 7 h, ana's 7 or 8, kid's 9 or 10,
 * dan's 11 or 12.
 * @type {Record<string, number>} */
const extraHours = { ben: 0, ana: 1, kid: 3, dan: 5 };
/** One night's sleep in seconds: short on Sundays. @param {Person} person @param {number} back days before today */
const nightOf = (person, back) =>
  27_000 +
  (extraHours[person.name] ?? 0) * 3600 +
  (back % 5) * 120 -
  (dateOf(back).getUTCDay() === 0 ? 5400 : 0);
/** Every length of sleep a true answer about these people's last `nights` nights may name, in
 * minutes. @param {readonly Person[]} people @param {number} nights */
export function trueMinutes(people, nights) {
  return new Set(
    people.flatMap((person) => {
      const each = Array.from({ length: nights }, (_, index) => nightOf(person, index + 1));
      const average = each.reduce((sum, seconds) => sum + seconds, 0) / nights;
      return [...each, average].map((seconds) => Math.round(seconds / 60));
    }),
  );
}
/** The child's nights are the only ones of 9 or 10 h. */
export const childsNight = /\b(?:9|10) ?h(?:ours?)?\b/;

/** Eight weeks of sleep with short Sundays, up to yesterday: enough for a pattern on any weekday.
 * @param {Person} person @param {import('./world.js').Connection} connection */
export async function eightWeeks(person, connection) {
  const days = Array.from({ length: 56 }, (_, index) => index + 1);
  while (days.length)
    // oxlint-disable-next-line no-await-in-loop -- a few at a time, as an app would
    await Promise.all(
      days.splice(0, 8).map((back) => {
        const night = sleepDay(person, day(dateOf(back)), nightOf(person, back));
        return person.send(connection, night);
      }),
    );
}
/** @param {Person} person @returns {Promise<any[]>} */
export const list = async (person) => (await person.ok('/api/cloud/insights?limit=50')).insights;
/** Findings that name `other`. @param {any[]} insights @param {Person} other */
export const about = (insights, other) =>
  insights.filter((insight) =>
    insight.people.some((/** @type {any} */ person) => person.name === other.subject),
  );
/** Start a run and wait until it has stored something new. A real model may find nothing new worth
 * telling: with `quiet`, that is no failure, once it has had its time.
 * @param {Person} person @param {{quiet?:boolean}} [options] */
export async function runFor(person, { quiet = false } = {}) {
  const real = (await person.ok('/api/cloud/agent/use')).provider === 'Anthropic';
  const before = new Set((await list(person)).map((insight) => insight.id));
  await person.ok('/api/cloud/insights/run', { method: 'POST' });
  const begin = performance.now();
  while (performance.now() - begin < (real && quiet ? 90_000 : 150_000)) {
    // oxlint-disable-next-line no-await-in-loop -- polling
    const now = await list(person);
    if (now.some((insight) => !before.has(insight.id))) {
      console.log(`     a weekly run took ${Math.round(performance.now() - begin)} ms`);
      return now;
    }
    // oxlint-disable-next-line no-await-in-loop
    await wait(500);
  }
  if (real && quiet) return list(person);
  throw new Error(`${person.name}'s weekly run stored nothing in time`);
}

/** Reads of `owner`'s data by `reader`'s weekly run. @param {Person} owner @param {Person} reader */
export const scheduledReads = async (owner, reader) =>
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

/** @param {string} id */
const at = (id) => `/api/cloud/insights/${id}`;
/** To this person, on the web and for their assistants, these ids answer like an invented one.
 * @param {Person} person @param {Iterable<string>} ids @param {string} when */
async function unknownTo(person, ids, when) {
  const invented = 'ins_00000000-0000-4000-8000-000000000000';
  const none = await person.call(at(invented));
  assert.equal(none.status, 404, none.text);
  const tool = await fails(person, 'myselfmd_get_insight', { id: invented });
  for (const id of ids) {
    // oxlint-disable-next-line no-await-in-loop
    const answers = await Promise.all([
      person.call(at(id)),
      person.call(at(id), { as: 'assistant' }),
    ]);
    for (const answer of answers)
      assert.deepEqual([answer.status, answer.value], [404, none.value], `${when}: ${person.name}`);
    for (const on of /** @type {const} */ (['assistant', 'chatgpt']))
      // oxlint-disable-next-line no-await-in-loop
      assert.equal(await fails(person, 'myselfmd_get_insight', { id }, on), tool, when);
  }
}

/** Open one on the web, then with each assistant. @param {Person} person @param {string} id */
async function open(person, id) {
  await person.call(at(id));
  await person.tool('myselfmd_get_insight', { id });
  await person.tool('myselfmd_get_insight', { id }, 'chatgpt');
}

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function insightCases({ test, world, people }, { kid }) {
  const { ana, ben, eve } = people;
  /** Every finding about ana that ben has seen. @type {Set<string>} */
  const seen = new Set();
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
    for (const insight of insights) {
      // oxlint-disable-next-line no-await-in-loop
      const { sources, note, ...one } = await ben.ok(at(insight.id));
      assert.deepEqual(one, insight, `${when}: one finding says what the list says`);
      assert.ok(sources.length > 0 && note);
      const names = new Set(sources.map((/** @type {any} */ from) => from.person?.name ?? null));
      const cited = new Set(insight.people.map((/** @type {any} */ person) => person.name));
      for (const name of names) assert.ok(name === null || cited.has(name), `${when}: ${name}`);
      for (const { metric_ids: metrics } of sources)
        for (const metric of metrics) assert.match(metric, /sleep/, `${when}: only what is shared`);
    }
    if (shown) for (const { id } of about(insights, ana)) seen.add(id);
    else {
      assert.ok(!JSON.stringify(insights).includes(ana.subject), `${when}: her name`);
      await unknownTo(ben, seen, when);
    }
  };
  /** Ben's findings after enough runs to have one about `other`: a real model picks what to tell,
   * and may leave that one out. @param {Person} other @param {number} [tries] @returns {Promise<any[]>} */
  const untilAbout = async (other, tries = 3) => {
    const now = await runFor(ben, { quiet: true });
    return tries > 1 && !about(now, other).length ? untilAbout(other, tries - 1) : now;
  };
  /** @param {Record<string, unknown>} [choice] */
  const anaShares = async (choice = {}) => {
    const answer = await ana.share({ ...family, ...choice });
    assert.equal(answer.status, 200, answer.text);
  };

  test('insights: a finding uses what a relative shares, and only its reader sees it', async () => {
    await anaShares({ sensitive: ['symptoms'] });
    const insights = await untilAbout(ana);
    await aboutAna(true, 'while shared');
    assert.ok(!childsNight.test(JSON.stringify(insights)), "nor are a child's nights");
    assert.deepEqual(about(insights, kid), [], "a child's data is in nobody else's finding");
    assert.ok(!/symptom|headache/i.test(JSON.stringify(insights)), 'nothing sensitive');
    const ids = insights.map((insight) => insight.id);
    for (const other of [ana, eve, kid]) {
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await list(other), [], `${other.name} doesn't see ben's findings`);
      // oxlint-disable-next-line no-await-in-loop
      await unknownTo(other, ids, "ben's finding");
    }
  });

  test("insights: an export holds only findings about the person's own data", async () => {
    await aboutAna(true, 'while shared');
    const insights = await list(ben);
    const shared = about(insights, ana);
    const own = insights.filter((insight) => insight.people.length === 0);
    const { status, text, files } = await ben.download((await ben.export()).parts[0].url);
    assert.equal(status, 200);
    // A file can't be hidden again when the share ends.
    for (const { id } of own) assert.ok(text.includes(id), 'his own finding is there');
    for (const { id } of shared) assert.ok(!text.includes(id), 'a finding about ana is not');
    assert.deepEqual(filesNaming(files, ana), [], 'nor her name');
    assert.ok(!text.includes('{{person'), 'nor a finding with a gap where a name goes');
  });

  test("insights: opening one is in the relative's access log, and a refusal is not", async () => {
    const log = async () => (await ana.ok('/api/cloud/access-log?limit=200')).entries;
    let last = (await log())[0].id;
    /** Ana's new log entries, oldest first; the weekly run's own reads aside. */
    const added = async () => {
      const entries = (await log()).filter((/** @type {any} */ entry) => entry.id > last);
      last = Math.max(last, ...entries.map((/** @type {any} */ entry) => entry.id));
      return entries
        .filter((/** @type {any} */ entry) => entry.client.kind !== 'scheduled')
        .toReversed();
    };
    const insights = await list(ben);
    const shared = about(insights, ana)[0].id;
    await open(ben, insights.find((insight) => insight.people.length === 0).id);
    assert.deepEqual(await added(), [], "ben's own finding");
    await open(ben, shared);
    const entries = await added();
    assert.equal(entries.length, 3, 'once on the web and once for each assistant');
    for (const entry of entries) {
      assert.equal(entry.viewer.name, ben.subject);
      assert.equal(entry.operation, 'catalog');
      assert.deepEqual(entry.categories, ['sleep']);
      assert.ok(entry.records > 0);
    }
    assert.deepEqual(
      entries.map((/** @type {any} */ entry) => entry.principal === 'agent'),
      [false, true, true],
      'the assistants are told apart from ben',
    );
    await open(eve, shared);
    assert.deepEqual(await added(), [], "eve, with ben's id");
    await ana.stopAll();
    await open(ben, shared);
    assert.deepEqual(await added(), [], 'ben, once the share stopped');
    await anaShares({ sensitive: ['symptoms'] });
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
    // Opening every finding takes longer the more there are, so the share lasts three times that.
    await anaShares();
    const begin = Date.now();
    await aboutAna(true, 'shared again');
    const took = Date.now() - begin;
    console.log(`     reading every finding took ${took} ms`);
    const until = Date.now() + Math.max(6000, 3 * took);
    await anaShares({ until: new Date(until).toISOString() });
    await aboutAna(true, 'shared until soon');
    await wait(until - Date.now() + 1000);
    await aboutAna(false, 'expired');
    await anaShares();
    await aboutAna(true, 'shared once more');
    await ana.stopAll();
    await aboutAna(false, 'stopped');
  });

  test('insights: a run after the share stopped reads nothing of theirs', async () => {
    const before = await scheduledReads(ana, ben);
    assert.ok(before.length > 0, 'earlier runs did read');
    await runFor(ben, { quiet: true });
    assert.deepEqual(await scheduledReads(ana, ben), before);
    await aboutAna(false, 'after a new run');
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
      await runFor(ben, { quiet: true });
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
    const { hold } = world.target;
    const device = ana.canary('device', '2026-01-01');
    await hold?.(device, 0);
    try {
      const job = await ana.ok('/api/cloud/delete', {
        body: { selection: { type: 'dates', start_date: date, end_date: date }, confirm: 'delete' },
      });
      await aboutAna(false, 'when deleting a Sunday is accepted');
      await hold?.(device, null);
      await ana.removed(job);
    } finally {
      await hold?.(device, null);
    }
    await aboutAna(false, 'after deleting a Sunday');
  });

  test("insights: deleting the relative's account hides the finding", async () => {
    await untilAbout(ana);
    await aboutAna(true, 'a new run without the deleted day');
    await ana.erase();
    await aboutAna(false, 'after deleting the account');
  });
}
