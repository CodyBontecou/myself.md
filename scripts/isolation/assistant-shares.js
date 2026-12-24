// What a person's own assistant may do to their shares (owner decision, 24 December 2026): stop or
// narrow them and withdraw invites, never for a ward, and never to share more.
import assert from 'node:assert/strict';
import { refused } from './world.js';

/** @typedef {import('./world.js').Person} Person */

const path = '/api/cloud/shares';
/** @param {readonly string[]} categories @param {readonly string[]} [metrics] */
const some = (categories, metrics = []) => ({ type: 'some', categories, metric_ids: metrics });
const all = { type: 'all' };
const sleep = some(['sleep']);
const plainIntent = {
  what: sleep,
  sensitive: /** @type {string[]} */ ([]),
  from: /** @type {string|null} */ (null),
  until: /** @type {string|null} */ (null),
  detail: 'summary',
  bulk_download: false,
};
/** @param {number} ms */
const inMs = (ms) => new Date(Date.now() + ms).toISOString();
const hour = 3_600_000;

/** @param {Person} person whose assistant sends it @param {Record<string, unknown>} choice @param {string} [query] */
const put = (person, choice, query = '') =>
  person.call(`${path}${query}`, {
    as: 'assistant',
    method: 'PUT',
    body: { intent: { ...plainIntent, ...choice } },
  });
/** @param {Person} person @param {string} [query] */
const sharing = (person, query = '') => person.ok(`${path}${query}`);

/** Refused as a request, and the owner's sharing is exactly as it was. @param {Person} owner
 * @param {string} why @param {() => Promise<import('./world.js').Answer>} attempt
 * @param {readonly number[]} [also] other statuses that are fine, as long as nothing changed */
async function changesNothing(owner, why, attempt, also = []) {
  const before = await sharing(owner);
  const answer = await attempt();
  assert.ok(
    [400, 403, 404, 409, ...also].includes(answer.status),
    `${why}: ${answer.status} ${answer.text.slice(0, 200)}`,
  );
  assert.deepEqual(await sharing(owner), before, `${why}: the sharing changed`);
}

/** @param {import('./cast.js').Cast} cast */
export function assistantShareCases({ test, world, people, expectSees }) {
  const { ana, ben, cat, dan, eve } = people;
  const toBen = async () => ({ type: 'person', person: await ana.handleOf(ben) });
  /** @param {Record<string, unknown>} choice */
  const anaShares = async (choice) => {
    const answer = await ana.share({ ...plainIntent, ...choice });
    assert.equal(answer.status, 200, answer.text);
  };
  const reset = async () => {
    await ana.stopAll();
    for (const viewer of [ben, cat, dan, eve]) world.allow(viewer, ana, []);
  };
  const open = { audience: { type: 'invite' }, ...plainIntent };

  test("assistants: a person's own may stop one share, or all, at once", async () => {
    await reset();
    const audience = await toBen();
    await anaShares({ audience });
    await expectSees(ben, ana, ['sleep@20260315', 'sleep@20260316']);
    const [{ share_id: id }] = (await sharing(ana)).shares;
    await ana.ok(`${path}/${id}`, { as: 'assistant', method: 'DELETE' });
    await expectSees(ben, ana, []);
    await anaShares({ audience });
    await anaShares({ audience: { type: 'family' }, what: some(['activity']) });
    await ana.ok(`${path}/stop-all`, { as: 'assistant', body: { confirm: 'stop' } });
    await expectSees(ben, ana, []);
    assert.deepEqual((await sharing(ana)).shares, []);
  });

  test("assistants: a person's own may narrow a share, and never undo that", async () => {
    await reset();
    const audience = await toBen();
    const days = ['20260315', '20260316'];
    /** @param {string[]} tags */
    const both = (...tags) => tags.flatMap((tag) => days.map((day) => `${tag}@${day}`));
    /** Each is narrower than the one before it. @type {Array<[string, Record<string, unknown>, string[]]>} */
    const steps = [
      [
        'everything',
        { what: all, sensitive: ['location', 'symptoms'], detail: 'full' },
        [
          ...both('activity', 'heart', 'heart_samples', 'sleep', 'symptoms'),
          'plain@20260317',
          ...['gps', 'place', 'screen', 'visit'].map((tag) => `${tag}@20260315`),
        ],
      ],
      [
        'summaries',
        { what: all, sensitive: ['location', 'symptoms'] },
        [
          ...both('activity', 'heart', 'sleep', 'symptoms'),
          'plain@20260317',
          ...['place', 'screen', 'visit'].map((tag) => `${tag}@20260315`),
        ],
      ],
      [
        'no places',
        { what: all, sensitive: ['symptoms'] },
        [...both('activity', 'heart', 'sleep', 'symptoms'), 'plain@20260317', 'screen@20260315'],
      ],
      [
        'two categories',
        { what: some(['activity', 'sleep']), sensitive: ['symptoms'] },
        [...both('activity', 'sleep', 'symptoms'), 'plain@20260317'],
      ],
      [
        'one of them by metric',
        {
          what: some(['activity'], ['healthmd.health_data#/sleep/note']),
          sensitive: ['symptoms'],
        },
        [...both('activity', 'sleep', 'symptoms'), 'plain@20260317'],
      ],
      [
        'fewer days',
        { what: some(['activity']), from: '2026-03-16' },
        ['activity@20260316', 'plain@20260317'],
      ],
      [
        'an end',
        { what: some(['activity']), from: '2026-03-16', until: inMs(hour) },
        ['activity@20260316', 'plain@20260317'],
      ],
    ];
    /** @type {Record<string, unknown>|null} */
    let wider = null;
    for (const [name, choice, seen] of steps) {
      const step = { audience, ...choice };
      if (wider === null)
        // oxlint-disable-next-line no-await-in-loop -- each step narrows the last
        await anaShares(step);
      else {
        // oxlint-disable-next-line no-await-in-loop
        const answer = await put(ana, step);
        assert.equal(answer.status, 200, `${name}: ${answer.text.slice(0, 200)}`);
        const last = wider;
        // oxlint-disable-next-line no-await-in-loop
        await changesNothing(ana, `back from "${name}"`, () => put(ana, last));
      }
      // oxlint-disable-next-line no-await-in-loop
      await expectSees(ben, ana, seen);
      wider = step;
    }
  });

  test("assistants: a person's own can't share more, in any way", async () => {
    await reset();
    const audience = await toBen();
    const base = {
      audience,
      what: some(['activity', 'sleep']),
      sensitive: ['symptoms'],
      from: '2026-03-16',
      until: inMs(hour),
    };
    await anaShares(base);
    const heart = 'healthmd.health_data#/heart/note';
    for (const [why, choice] of /** @type {Array<[string, Record<string, unknown>]>} */ ([
      ['another category', { what: some(['activity', 'heart', 'sleep']) }],
      ['one category for another', { what: some(['heart']) }],
      ['another metric', { what: some(['activity', 'sleep'], [heart]) }],
      [
        'a sensitive metric',
        { what: some(['sleep'], ['healthmd.health_data#/mindfulness/minutes']) },
      ],
      [
        'an unclassified metric',
        { what: some(['sleep'], ['healthmd.health_data#/futureSection/note']) },
      ],
      ['everything', { what: all }],
      ['another sensitive class', { sensitive: ['symptoms', 'mental_health'] }],
      ['one sensitive class for another', { sensitive: ['mental_health'] }],
      ['earlier days', { from: '2026-03-15' }],
      ['all days', { from: null }],
      ['a later end', { until: inMs(2 * hour) }],
      ['no end', { until: null }],
      ['full detail', { detail: 'full' }],
      ['less of one thing, more of another', { what: sleep, sensitive: [], from: '2026-03-15' }],
      ['fewer metrics, no end', { what: sleep, until: null }],
      ['whole files', { what: all, from: null, detail: 'full', bulk_download: true }],
      ['someone new: the family', { audience: { type: 'family' } }],
    ]))
      // oxlint-disable-next-line no-await-in-loop
      await changesNothing(ana, why, () => put(ana, { ...base, ...choice }));

    // Listing every category there is today isn't "everything": that also takes new ones.
    const { categories } = await sharing(ana);
    const listed = categories
      .filter((/** @type {any} */ category) => category.sensitive === null)
      .map((/** @type {any} */ category) => category.id);
    await anaShares({ audience, what: some(listed) });
    await changesNothing(ana, 'all future categories', () => put(ana, { audience, what: all }));

    const files = { audience, what: all, detail: 'full' };
    await anaShares({ ...files, bulk_download: true });
    assert.equal((await put(ana, files)).status, 200, 'no whole files any more');
    await changesNothing(ana, 'whole files again', () =>
      put(ana, { ...files, bulk_download: true }),
    );
    await reset();
  });

  test("assistants: a person's own can't bring back a share that ended", async () => {
    await reset();
    const audience = await toBen();
    await anaShares({ audience });
    await ana.stopAll();
    await changesNothing(ana, 'a stopped share', () => put(ana, { audience }));
    const end = Date.now() + 4000;
    await anaShares({ audience, until: new Date(end).toISOString() });
    await new Promise((done) => setTimeout(done, end - Date.now() + 1000));
    for (const until of [null, inMs(hour)]) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = await put(ana, { audience, until });
      refused(answer, 'a share that expired');
    }
    await expectSees(ben, ana, []);
    await reset();
  });

  test('assistants: one that narrows while the person does never leaves more shared', async () => {
    await reset();
    const audience = await toBen();
    for (let round = 0; round < 6; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one race at a time
      await anaShares({ audience, what: some(['activity', 'sleep']) });
      const stop = round % 2 === 1;
      // Whoever is first, only the person's choice can be left.
      // oxlint-disable-next-line no-await-in-loop
      const [, answer] = await Promise.all([
        stop ? ana.stopAll() : anaShares({ audience, what: some(['activity']) }),
        put(ana, { audience }),
      ]);
      assert.ok([200, 403, 404, 409].includes(answer.status), answer.text);
      // oxlint-disable-next-line no-await-in-loop
      const { shares } = await sharing(ana);
      assert.deepEqual(
        shares.map((/** @type {any} */ share) => share.intent.what.categories),
        stop ? [] : [['activity']],
        `round ${round}`,
      );
    }
    await reset();
  });

  test("assistants: a person's own may withdraw a share invite, not make or accept one", async () => {
    await reset();
    const made = await ana.ok(`${path}/invites`, { body: { intent: open } });
    const token = String(made.invite.link).split('#')[1];
    await ana.ok(`${path}/invites/${made.invite.invite_id}`, { as: 'assistant', method: 'DELETE' });
    refused(await cat.call(`/api/cloud/invites/${token}/accept`, { body: {} }), 'withdrawn');
    await changesNothing(ana, 'a new invite', () =>
      ana.call(`${path}/invites`, { as: 'assistant', body: { intent: open } }),
    );
    const from = await eve.ok(`${path}/invites`, { body: { intent: open } });
    const eves = String(from.invite.link).split('#')[1];
    await changesNothing(eve, "accepting someone's invite", () =>
      ana.call(`/api/cloud/invites/${eves}/accept`, { as: 'assistant', body: {} }),
    );
    // She is in no family, so nothing but her own account says she is an adult.
    await eve.ok(`${path}/stop-all`, { as: 'assistant', body: { confirm: 'stop' } });
    assert.ok(
      (await sharing(eve)).invites.every((/** @type {any} */ invite) => invite.status !== 'open'),
      'stopping all withdraws open invites',
    );
  });

  test("assistants: nobody's can stop, narrow or withdraw what is someone else's", async () => {
    await reset();
    await anaShares({ audience: await toBen(), what: some(['activity', 'sleep']) });
    const made = await ana.ok(`${path}/invites`, { body: { intent: open } });
    const [{ share_id: id }] = (await sharing(ana)).shares;
    const invite = made.invite.invite_id;
    const handle = await ben.handleOf(ana);
    // Ben receives the share; eve is a stranger who somehow knows the ids.
    for (const other of [ben, eve])
      for (const query of ['', `?owner=${handle}`])
        for (const [method, to, body] of /** @type {Array<[string, string, unknown]>} */ ([
          ['DELETE', `/${id}`, undefined],
          ['DELETE', `/invites/${invite}`, undefined],
          ['PUT', '', { intent: { ...open, audience: { type: 'person', person: handle } } }],
          ...(query ? [['POST', '/stop-all', { confirm: 'stop' }]] : []),
        ]))
          // oxlint-disable-next-line no-await-in-loop
          await changesNothing(
            ana,
            `${other.name}: ${method} ${to}${query}`,
            () => other.call(`${path}${to}${query}`, { as: 'assistant', method, body }),
            // An id that isn't in the caller's own list answers 200 with that list.
            method === 'DELETE' && !query ? [200] : [],
          );
    await reset();
  });
}

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function wardShareCases({ test, people }, { kid }) {
  const { ana } = people;
  const family = { audience: { type: 'family' } };
  const wide = { ...plainIntent, ...family, what: some(['activity', 'sleep']) };

  test("assistants: a guardian's can't stop, narrow or withdraw anything for the child", async () => {
    const ward = `?owner=${await ana.handleOf(kid)}`;
    const own = await ana.share(wide);
    assert.equal(own.status, 200, own.text);
    const shared = await ana.share(wide, ward);
    assert.equal(shared.status, 200, shared.text);
    const made = await ana.call(`${path}/invites${ward}`, {
      body: { intent: { ...plainIntent, audience: { type: 'invite' } } },
    });
    const before = await sharing(kid);
    const [{ share_id: id }] = before.shares;
    const attempts = /** @type {Array<[string, string, unknown]>} */ ([
      ['DELETE', `/${id}`, undefined],
      ['PUT', '', { intent: { ...wide, what: sleep } }],
      ['PUT', '', { intent: { ...wide, what: some([]) } }],
      ['POST', '/stop-all', { confirm: 'stop' }],
      ...(made.status < 300 ? [['DELETE', `/invites/${made.value.invite.invite_id}`]] : []),
    ]);
    for (const [method, to, body] of attempts) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = await ana.call(`${path}${to}${ward}`, { as: 'assistant', method, body });
      assert.equal(answer.status, 403, `${method} ${to}: ${answer.text.slice(0, 200)}`);
      // The child's ids, as if they were her own.
      if (method === 'DELETE')
        // oxlint-disable-next-line no-await-in-loop
        await ana.call(`${path}${to}`, { as: 'assistant', method });
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await sharing(kid), before, `${method} ${to}`);
    }
    // Stopping everything of her own leaves the child's sharing alone.
    await ana.ok(`${path}/stop-all`, { as: 'assistant', body: { confirm: 'stop' } });
    assert.deepEqual((await sharing(ana)).shares, []);
    assert.deepEqual(await sharing(kid), before, "after ana's own stop-all");
  });

  test("assistants: a child's own can't stop or narrow the child's sharing", async () => {
    const [{ share_id: id }] = (await sharing(kid)).shares;
    for (const [method, to, body] of /** @type {Array<[string, string, unknown]>} */ ([
      ['DELETE', `/${id}`, undefined],
      ['PUT', '', { intent: { ...wide, what: sleep } }],
      ['POST', '/stop-all', { confirm: 'stop' }],
    ]))
      // oxlint-disable-next-line no-await-in-loop
      await changesNothing(kid, `${method} ${to}`, () =>
        kid.call(`${path}${to}`, { as: 'assistant', method, body }),
      );
    await kid.stopAll();
    assert.deepEqual((await sharing(kid)).shares, [], 'the child still can');
  });
}
