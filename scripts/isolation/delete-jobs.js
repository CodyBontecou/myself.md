// Deletes that take longer than one request (docs/cloud/storage-api.md): what everyone sees between
// the moment a delete is accepted and the moment its last step is done. Local only: the local
// Worker can stop a delete between steps (`hold`). Each case uses its own person.
import assert from 'node:assert/strict';
import { link } from './exports.js';
import { healthDay, records, refused, visitsDay } from './world.js';

/** @typedef {import('./world.js').Person} Person */

const [first, second, third] = /** @type {const} */ (['2026-04-01', '2026-04-02', '2026-04-03']);
const wait = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));
const wrapped = (/** @type {object} */ selection) => ({ selection, confirm: 'delete' });
const dates = (/** @type {string} */ start_date, end_date = start_date) =>
  wrapped({ type: 'dates', start_date, end_date });

/** A partial day: a newer one replaces it. @param {ReturnType<typeof healthDay>} file @param {string} date */
const partial = ({ manifest, bytes }, date) => ({
  bytes,
  manifest: {
    ...manifest,
    completeness: { type: 'partial', finalized: true, covered_owner_dates: [date] },
  },
});

/** Ask for a delete that can't finish in the request. @param {Person} person @param {object} body
 * @returns {Promise<string>} its job */
const accepted = async (person, body) => {
  const { status, value, text } = await person.call('/api/cloud/delete', { body });
  assert.equal(status, 202, `accepted, not done: ${text.slice(0, 200)}`);
  assert.notEqual(value.status, 'completed', 'never "completed" before it is');
  return String(value.job_id);
};
/** @param {Person} person @param {string} job */
const finished = async (person, job) => {
  for (let tries = 0; tries < 100; tries += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polling
    const { status } = await person.ok(`/api/cloud/jobs/${job}`);
    if (status === 'completed') return;
    assert.ok(['queued', 'running', 'retrying'].includes(status), status);
    // oxlint-disable-next-line no-await-in-loop
    await wait(200);
  }
  throw new Error('the delete did not finish');
};
const of = (/** @type {string} */ day) => day.replaceAll('-', '');

/** @param {import('./cast.js').Cast} cast @param {0|1} half which half of the cases: they don't
 * depend on each other */
export function deleteJobCases({ test: add, world, people }, half) {
  const { hold } = world.target;
  if (!hold) return;
  const { ben, eve } = people;
  let count = 0;
  /** @type {typeof add} */
  const test = (name, run) => {
    if (count % 2 === half) add(name, run);
    count += 1;
  };

  /** Someone new with three days of Health.md data. @param {string} name */
  const someone = async (name) => {
    const person = world.person(name);
    await person.ok('/api/cloud/profile', { method: 'PUT', body: { name: person.subject } });
    const phone = await person.connect('health_md');
    for (const day of [first, second, third])
      // oxlint-disable-next-line no-await-in-loop -- in order, as an app would
      await person.send(phone, healthDay(person, day));
    const device = person.canary('device', '2026-01-01');
    return {
      person,
      phone,
      stop: (steps = 0) => hold(device, steps),
      fail: () => hold(device, 'fail'),
      after: () => hold(device, 'after'),
      go: () => hold(device, null),
    };
  };
  /** The canaries (`tag@day`) in every way this person can read their own data.
   * @param {Person} person */
  const everywhere = async (person) => {
    const files = await person.items(null, { type: 'artifacts' });
    const [read, mcp, catalog, ...whole] = await Promise.all([
      person.sees(null),
      person.sees(null, 'mcp'),
      person.query(null, { type: 'catalog' }),
      ...files.map((file) =>
        person.query(null, { type: 'artifact_read', artifact_id: file.artifact_id }),
      ),
    ]);
    const { text } = await person.download(link(await person.export()));
    const texts = [catalog.text, ...whole.map((answer) => answer.text), text].join('\n');
    const found = world.canaries(texts).map(({ tag, day }) => `${tag}@${day}`);
    return new Set([...read, ...mcp, ...found]);
  };

  test('delete job: a day is gone for everyone from the moment it is accepted', async () => {
    const { person, phone, stop, go } = await someone('fay');
    const made = await person.invite(ben, { what: { type: 'some', categories: ['sleep'] } });
    assert.equal(made.accepted.status, 200, made.accepted.text);
    world.allow(ben, person, ['sleep']);
    const handle = await ben.handleOf(person);
    assert.ok((await ben.sees(handle)).includes(`sleep@${of(first)}`), 'shared before');
    const on = { dates: { type: 'exact', start_date: first, end_date: first } };
    const [record] = await ben.items(handle, records('common', on));
    const page = await ben.query(handle, records('common'), { items: 1 });
    await stop();
    try {
      const job = await accepted(person, dates(first));
      const seen = await everywhere(person);
      assert.deepEqual(
        [...seen].filter((mark) => mark.endsWith(of(first))),
        [],
        'the person sees none of it',
      );
      assert.ok(seen.has(`sleep@${of(second)}`), 'other days stay');
      for (const via of /** @type {const} */ (['web', 'assistant', 'mcp', 'chatgpt']))
        // oxlint-disable-next-line no-await-in-loop
        assert.ok(!(await ben.sees(handle, via)).includes(`sleep@${of(first)}`), via);
      for (const [reader, owner] of /** @type {const} */ ([
        [ben, handle],
        [person, null],
      ])) {
        // oxlint-disable-next-line no-await-in-loop
        const known = await reader.query(owner, {
          type: 'record_read',
          record_id: record.record_id,
        });
        assert.deepEqual(known.value.items, [], 'nor by its id');
      }
      const { next_cursor: cursor } = page.value;
      refused(await ben.query(handle, records('common'), { items: 1, cursor }), 'an old cursor');
      const [app] = (await person.ok('/api/cloud/apps')).apps;
      assert.equal(app.first_date, second, 'nor does the storage list name the day');

      // The same bytes stay hidden; a new version of the day is new data and stays.
      await person.send(phone, healthDay(person, first));
      assert.ok(!(await person.sees(null)).includes(`sleep@${of(first)}`), 'sent again');
      await person.send(phone, healthDay(person, first, 987));
      assert.ok((await person.sees(null)).includes(`sleep@${of(first)}`), 'a new version shows');
      await go();
      await finished(person, job);
      assert.ok((await person.sees(null)).includes(`sleep@${of(first)}`), 'and is kept');
      const { text } = await person.download(link(await person.export()));
      assert.equal(
        [...text.matchAll(/"steps":4321/g)].length,
        2,
        'only the other two days are left of what was there',
      );
    } finally {
      await go();
    }
  });

  test('delete job: two deletes in the same files never bring back what either chose', async () => {
    const { person, stop, go } = await someone('gus');
    const metrics = new Set(
      (await person.items(null, records('common'))).flatMap((item) => item.metric_ids),
    );
    /** @param {string} section */
    const choose = (section) => {
      const ids = [...metrics].filter((id) => id.includes(`/${section}/`));
      assert.ok(ids.length, section);
      return wrapped({ type: 'metrics', metric_ids: ids });
    };
    /** @param {string} when */
    const neither = async (when) => {
      const seen = await everywhere(person);
      const back = [...seen].filter((mark) => /^(activity|sleep)@/.test(mark));
      assert.deepEqual(back, [], when);
    };
    await stop();
    try {
      const one = await accepted(person, choose('activity'));
      assert.equal(await accepted(person, choose('activity')), one, 'asked twice: the same job');
      const two = await accepted(person, choose('sleep'));
      assert.notEqual(two, one);
      await neither('both accepted, neither started');
      // Step by step, so the second is still waiting when the first has rewritten its files.
      for (let step = 0; step < 4; step += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one step, then look
        await stop(1);
        // oxlint-disable-next-line no-await-in-loop
        await wait(500);
        // oxlint-disable-next-line no-await-in-loop
        await neither(`after step ${step + 1}`);
      }
      await go();
      await Promise.all([finished(person, one), finished(person, two)]);
      await neither('both done');
      assert.ok((await person.sees(null)).includes(`heart@${of(first)}`), 'the rest stays');
    } finally {
      await go();
    }
  });

  test('delete job: a file sent again and then replaced does not come back', async () => {
    // Its first upload goes when a newer partial day replaces it; the second came after the delete.
    const { person, phone, stop, go } = await someone('hal');
    const day = '2026-04-04';
    const [old, newer] = [4001, 4002].map((steps) => partial(healthDay(person, day, steps), day));
    assert.ok(old && newer);
    await person.send(phone, old);
    await stop();
    try {
      const job = await accepted(person, dates(day));
      const tablet = await person.connect('health_md', 'tablet');
      await person.send(tablet, old);
      await person.send(phone, newer);
      const text = async () => (await person.download(link(await person.export()))).text;
      assert.ok(!(await text()).includes('4001'), 'hidden while the delete waits');
      await go();
      await finished(person, job);
      const after = await text();
      assert.ok(!after.includes('4001'), 'deleted once it says so');
      assert.ok(after.includes('4002'), 'what came after the delete is kept');
    } finally {
      await go();
    }
  });

  test("delete job: nobody else can see it, and an app's disconnect doesn't wait", async () => {
    const { person, stop, go } = await someone('ivy');
    const phone = await person.connect('whereday');
    await person.send(phone, visitsDay(person, first));
    await stop();
    try {
      const job = await accepted(person, {
        ...wrapped({ type: 'app', app: 'whereday' }),
        disconnect: true,
      });
      const late = await person.upload(phone, visitsDay(person, second));
      assert.equal(late.status, 401, 'disconnected at once');
      const own = await person.ok(`/api/cloud/jobs/${job}`);
      assert.ok(!/healthmd\.|2026-04/.test(JSON.stringify(own)), 'it names no metric or day');
      const real = await eve.call(`/api/cloud/jobs/${job}`);
      const none = await eve.call('/api/cloud/jobs/job_zzzzzzzzzzzzzzzzzzzzzz');
      assert.equal(real.status, 404);
      assert.deepEqual(real.value, none.value, "someone else's job answers like an invented one");
      await go();
      await finished(person, job);
    } finally {
      await go();
    }
  });

  test('delete job: "all" and deleting the account work while deletes wait', async () => {
    const { person, stop, go } = await someone('jon');
    /** @type {string[]} */
    const waiting = [];
    await stop();
    try {
      for (const day of [first, second, third])
        // oxlint-disable-next-line no-await-in-loop -- fill the queue, in order
        waiting.push(await accepted(person, dates(day)));
      const more = await person.call('/api/cloud/delete', { body: dates(first, second) });
      assert.equal(more.status, 429, 'a fourth is refused');
      assert.equal(more.value.error, 'delete_queue_full');
      const everything = await accepted(person, wrapped({ type: 'all' }));
      for (const id of [...waiting, everything]) {
        // oxlint-disable-next-line no-await-in-loop
        const { status } = await person.ok(`/api/cloud/jobs/${id}`);
        assert.notEqual(status, 'completed', 'nothing has been deleted yet');
      }
      assert.deepEqual(
        [...(await everywhere(person))].filter((mark) => /@202604/.test(mark)),
        [],
      );
      await person.ok('/api/cloud/account/delete', { body: { confirm: 'delete my account' } });
      await go();
      await wait(1000);
      const { apps } = await person.ok('/api/cloud/apps');
      assert.deepEqual(apps, [], 'the waiting deletes brought nothing back');
    } finally {
      await go();
    }
  });

  test('delete job: asking again also deletes what arrived since the first time', async () => {
    const { person, phone, stop, go } = await someone('kim');
    await stop();
    try {
      await accepted(person, wrapped({ type: 'all' }));
      await person.send(phone, healthDay(person, '2026-04-05'));
      assert.ok((await person.sees(null)).includes('sleep@20260405'), 'new data shows');
      const again = await accepted(person, wrapped({ type: 'all' }));
      assert.deepEqual(await person.sees(null), [], 'until everything is deleted once more');
      await go();
      await finished(person, again);
      assert.deepEqual(await person.sees(null), [], 'nothing is left');
    } finally {
      await go();
    }
  });

  test('delete job: asking again as the last step ends also deletes what arrived', async () => {
    const { person, phone, after, go } = await someone('mia');
    await after();
    try {
      const everything = { body: wrapped({ type: 'all' }) };
      const one = person.call('/api/cloud/delete', everything);
      await wait(1000);
      assert.deepEqual(await person.sees(null), [], 'the last step has done its work');
      await person.send(phone, healthDay(person, '2026-04-05'));
      const two = person.call('/api/cloud/delete', everything);
      await wait(1000);
      await go();
      for (const { status, value, text } of await Promise.all([one, two])) {
        assert.ok([200, 202].includes(status), text);
        // oxlint-disable-next-line no-await-in-loop
        await person.removed(value);
      }
      assert.deepEqual(await person.sees(null), [], 'nothing is left');
    } finally {
      await go();
    }
  });

  test('delete job: one that keeps failing holds up no other', async () => {
    const { person, fail, go } = await someone('lee');
    await fail();
    try {
      const stuck = await accepted(person, dates(first));
      assert.equal((await person.ok(`/api/cloud/jobs/${stuck}`)).status, 'retrying');
      const { value } = await person.call('/api/cloud/delete', { body: dates(second) });
      await finished(person, String(value.job_id));
      const everything = await person.call('/api/cloud/delete', {
        body: wrapped({ type: 'all' }),
      });
      await finished(person, String(everything.value.job_id));
      assert.deepEqual(await person.sees(null), []);
    } finally {
      await go();
    }
  });
}
