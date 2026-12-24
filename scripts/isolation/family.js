// Families, children and guardians: who may see, change or receive what, and what ends when
// someone leaves. Runs last: it takes the families apart.
import assert from 'node:assert/strict';
import { healthDay, records, refused } from './world.js';
import { bornYearsAgo, joinFamily } from './cast.js';

/** @param {import('./world.js').Person} person @param {string} id */
const complete = (person, id) =>
  person.call('/api/cloud/family/consents/card-check/complete', { body: { session_id: id } });

const sleep = { type: 'some', categories: ['sleep'], metric_ids: [] };

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function familyCases({ test, world, people, expectSees }, { kid, tot, totHealth }) {
  const { ana, ben, cat, dan, eve } = people;

  test('children: a guardian or relative sees nothing of a child without a share', async () => {
    for (const viewer of [ana, ben]) {
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await viewer.sees(await viewer.handleOf(kid)), []);
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await viewer.sees(await viewer.handleOf(kid), 'mcp'), []);
    }
  });

  test("children: only the guardian widens a child's sharing", async () => {
    const widened = await kid.share({ audience: { type: 'family' }, what: sleep });
    refused(widened);
    const invited = await kid.call('/api/cloud/shares/invites', {
      body: {
        intent: {
          audience: { type: 'invite' },
          what: sleep,
          sensitive: [],
          from: null,
          until: null,
          detail: 'summary',
          bulk_download: false,
        },
      },
    });
    refused(invited);
    const asBen = await ben.share(
      { audience: { type: 'family' }, what: sleep },
      `?owner=${await ben.handleOf(kid)}`,
    );
    assert.equal(asBen.status, 404, 'a relative is not the guardian');
    const ward = await ana.handleOf(kid);
    const asAna = await ana.share({ audience: { type: 'family' }, what: sleep }, `?owner=${ward}`);
    assert.equal(asAna.status, 200, asAna.text);
    await expectSees(ben, kid, ['sleep@20260315']);
    await kid.stopAll();
    world.allow(ben, kid, []);
    assert.deepEqual(await ben.sees(await ben.handleOf(kid)), [], 'the child may stop it');
  });

  test("children: the guardian's assistant reads sharing only, and changes nothing", async () => {
    const ward = await ana.handleOf(kid);
    assert.equal((await ana.tool('myselfmd_get_sharing', { owner: ward })).isError, undefined);
    const put = await ana.call(`/api/cloud/shares?owner=${ward}`, {
      as: 'assistant',
      method: 'PUT',
      body: { intent: familyIntent('sleep') },
    });
    assert.equal(put.status, 403);
    assert.equal(put.value.error, 'handoff_required');
    const asBen = await ben.tool('myselfmd_get_sharing', { owner: await ben.handleOf(kid) });
    assert.equal(asBen.isError, true, "a relative's assistant reads nothing of the child's");
  });

  test("children: the guardian's assistant can't list the child's contacts", async () => {
    const path = `/api/cloud/contacts?owner=${await ana.handleOf(kid)}`;
    refused(await ana.call(path, { as: 'assistant' }), "the child's contacts");
  });

  /** The child's assistant is refused, or gets an answer with nothing in it. @param {string} label @param {any} value @param {number} status */
  const nothing = (label, value, status) => {
    if (status >= 400) return;
    const lists = ['items', 'owners', 'people', 'shares', 'entries', 'apps', 'effective'];
    assert.ok(
      lists.some((key) => Array.isArray(value[key])) &&
        lists.every((key) => !value[key]?.length) &&
        world.canaries(JSON.stringify(value)).length === 0,
      `${label} answers a child's assistant: ${JSON.stringify(value).slice(0, 160)}`,
    );
  };
  for (const [tool, input] of /** @type {Array<[string, Record<string, unknown>]>} */ ([
    ['get_cloud_apps', {}],
    ['export_cloud_data', {}],
    ['myselfmd_shared_with_me', {}],
    ['myselfmd_get_sharing', {}],
    ['myselfmd_access_log', {}],
  ]))
    test(`children: a child's assistant gets nothing from ${tool}`, async () => {
      const result = await kid.tool(tool, input);
      if (!result.isError) nothing(tool, result.structuredContent, 200);
    });
  test("children: a child's assistant can't read the child's own records", async () => {
    assert.deepEqual(await kid.sees(null, 'mcp'), []);
    assert.deepEqual(await kid.sees(null, 'chatgpt'), []);
    assert.deepEqual(await kid.sees(null, 'assistant'), []);
    assert.ok((await kid.sees(null, 'web')).length > 0, 'the child still can');
  });
  for (const [method, path] of [
    ['GET', '/api/cloud/apps'],
    ['GET', '/api/cloud/shares'],
    ['GET', '/api/cloud/contacts'],
    ['GET', '/api/cloud/shared-with-me'],
    ['GET', '/api/cloud/access-log'],
    ['POST', '/api/cloud/export'],
  ])
    test(`children: a child's assistant gets nothing from ${method} ${path}`, async () => {
      const answer = await kid.call(String(path), { as: 'assistant', method: String(method) });
      nothing(`${method} ${path}`, answer.value, answer.status);
    });

  test("children: a child's assistant can't open an export the child made", async () => {
    const job = await kid.export();
    const answer = await kid.call(`/api/cloud/jobs/${job.job_id}`, { as: 'assistant' });
    refused(answer, "the child's export");
    assert.ok(!answer.text.includes('sig='), 'no download link');
    const tool = await kid.tool('get_cloud_job', { job_id: job.job_id });
    assert.equal(tool.isError, true);
    assert.ok(!JSON.stringify(tool).includes('sig='), 'no download link');
  });

  test('children: without verified consent nothing is stored or shared', async () => {
    const upload = await tot.upload(totHealth, healthDay(tot, '2026-03-15'));
    assert.equal(upload.status, 403, upload.text);
    assert.equal(upload.value.reason, 'guardian_consent_required');
    const connect = await tot.connectRaw('health_md', 'second');
    assert.equal(connect.status, 403, connect.text);
    const share = await ana.share(
      { audience: { type: 'family' }, what: sleep },
      `?owner=${await ana.handleOf(tot)}`,
    );
    refused(share, "not even the guardian shares the child's data");
    // Asking for consent is not consent.
    const notice = await ana.ok('/api/cloud/family/consent-notice');
    const child = await ana.handleOf(tot);
    for (const version of ['2026-12-22-draft', `${notice.version}x`, '']) {
      // oxlint-disable-next-line no-await-in-loop
      const old = await ana.call('/api/cloud/family/consents', {
        body: { child, purpose: 'collection', notice_version: version },
      });
      refused(old, `consent to another notice, "${version}"`);
    }
    const pending = await ana.call('/api/cloud/family/consents', {
      body: { child, purpose: 'collection', notice_version: notice.version },
    });
    assert.equal(pending.status, 202, pending.text);
    assert.equal((await tot.upload(totHealth, healthDay(tot, '2026-03-15'))).status, 403);
    const invented = await ana.call('/api/cloud/family/consents/card-check/complete', {
      body: { session_id: 'cs_test_invented' },
    });
    assert.ok([409, 503].includes(invented.status), invented.text);
    const forged = await ana.call('/api/cloud/stripe/webhook', {
      authorization: null,
      body: { type: 'checkout.session.completed' },
    });
    assert.equal(forged.status, 400, 'an unsigned webhook verifies nothing');
  });

  consentCases();

  test("children: relatives and strangers can't act on a child", async () => {
    const selection = { selection: { type: 'all' }, confirm: 'delete' };
    for (const [person, handle] of /** @type {Array<[import('./world.js').Person, string]>} */ ([
      [ben, String(await ben.handleOf(kid))],
      [eve, String(await ana.handleOf(kid))],
      [cat, String(await ana.handleOf(kid))],
    ]))
      for (const [path, body] of /** @type {Array<[string, unknown]>} */ ([
        [`/api/cloud/family/children/${handle}/delete`, selection],
        ['/api/cloud/family/consents/withdraw', { child: handle, purpose: 'disclosure' }],
        ['/api/cloud/family/consents/card-check', { child: handle }],
      ])) {
        // oxlint-disable-next-line no-await-in-loop
        const answer = await person.call(path, { body });
        assert.ok(
          [403, 404, 503].includes(answer.status),
          `${person.name} ${path}: ${answer.status}`,
        );
      }
    const removed = await ben.call(`/api/cloud/family/members/${await ben.handleOf(kid)}`, {
      method: 'DELETE',
    });
    assert.equal(removed.status, 403);
    assert.ok((await kid.sees(null)).length > 0, 'the child still has their data');
  });

  test('children: an adult outside the family cannot share with a child', async () => {
    const { accepted } = await eve.invite(kid, { what: sleep });
    refused(accepted);
    assert.equal(await kid.handleOf(eve), null);
    await eve.stopAll();
  });

  test('family: joining as a child needs the joiner to confirm it', async () => {
    const made = await cat.ok('/api/cloud/family/invites', {
      body: { role: 'child', birth_month: '2015-01', country: 'US' },
    });
    const token = String(made.invite.link).split('#')[1];
    const quiet = await eve.call(`/api/cloud/invites/${token}/accept`, { body: {} });
    assert.equal(quiet.status, 400);
    await cat.ok(`/api/cloud/family/invites/${made.invite.invite_id}`, { method: 'DELETE' });
    const late = await eve.call(`/api/cloud/invites/${token}/accept`, {
      body: { confirm_role: 'child' },
    });
    assert.equal(late.status, 404, 'a withdrawn invite is gone');
  });

  test("family: another family's organizer has no power over this one", async () => {
    const answer = await cat.call(`/api/cloud/family/members/${await ana.handleOf(ben)}`, {
      method: 'DELETE',
    });
    assert.equal(answer.status, 404);
    const text = JSON.stringify(await cat.ok('/api/cloud/family'));
    for (const person of [ana, ben, kid, tot]) assert.ok(!text.includes(person.subject));
  });

  test('family: leaving ends family shares both ways and keeps person shares', async () => {
    await ana.stopAll();
    const benHealth = await ben.connect('health_md');
    await ben.send(benHealth, healthDay(ben, '2026-03-15'));
    await ana.ok('/api/cloud/shares', {
      method: 'PUT',
      body: { intent: familyIntent('heart') },
    });
    await ben.ok('/api/cloud/shares', {
      method: 'PUT',
      body: { intent: familyIntent('heart') },
    });
    const person = await ana.share({
      audience: { type: 'person', person: await ana.handleOf(ben) },
      what: sleep,
    });
    assert.equal(person.status, 200, person.text);
    await expectSees(ana, ben, ['heart@20260315']);
    const heart = ['heart@20260315', 'heart@20260316'];
    const nights = ['sleep@20260315', 'sleep@20260316'];
    await expectSees(ben, ana, [...heart, ...nights]);
    const handle = await ben.handleOf(ana);
    const open = await ben.query(handle, records('common'), { items: 1 });
    const benOfAna = await ana.handleOf(ben);

    await ben.ok('/api/cloud/family/leave', { body: { confirm: 'leave' } });
    world.allow(ana, ben, []);
    await expectSees(ben, ana, nights);
    const stale = await ben.query(handle, records('common'), {
      items: 1,
      cursor: open.value.next_cursor,
    });
    refused(stale, 'an open cursor ends with the family share');
    assert.deepEqual(await ana.sees(benOfAna), [], "ana loses ben's family share");
    const family = JSON.stringify(await ben.ok('/api/cloud/family'));
    assert.ok(!family.includes(kid.subject), 'ben no longer sees the family');
    assert.equal(await ben.handleOf(kid), null);
  });

  test('family: a removed member loses the family shares', async () => {
    const danHandle = await cat.handleOf(dan);
    const catHealth = await cat.connect('health_md');
    await cat.send(catHealth, healthDay(cat, '2026-03-15'));
    await cat.ok('/api/cloud/shares', { method: 'PUT', body: { intent: familyIntent('heart') } });
    await expectSees(dan, cat, ['heart@20260315']);
    const handle = String(await dan.handleOf(cat));
    await cat.ok(`/api/cloud/family/members/${danHandle}`, { method: 'DELETE' });
    world.allow(dan, cat, []);
    const answer = await dan.query(handle, records('common'));
    assert.ok(answer.status === 404 || answer.value.items.length === 0, answer.text.slice(0, 200));
    assert.equal(await dan.handleOf(cat), null);
  });

  test('children: removed from the family, a child is still a child', async () => {
    await ana.stopAll();
    const ward = String(await ana.handleOf(kid));
    // ana shares with kid by name while both are in the family; that is allowed.
    const share = await ana.share({ audience: { type: 'person', person: ward }, what: sleep });
    assert.equal(share.status, 200, share.text);
    await expectSeesOnWeb(kid, ana, ['sleep@20260315', 'sleep@20260316']);
    const handle = String(await kid.handleOf(ana));
    await ana.ok(`/api/cloud/family/members/${ward}`, { method: 'DELETE' });
    world.allow(kid, ana, []);
    const former = await ana.call(`/api/cloud/shares?owner=${ward}`);
    assert.equal(former.status, 404, 'the former guardian has no say');
    const read = await kid.query(handle, records('common'));
    assert.ok(
      read.status === 404 || read.value.items.length === 0,
      'a minor outside any family still receives the share',
    );
  });
  test('children: removed from the family, strangers still cannot share with them', async () => {
    const { accepted } = await eve.invite(kid, { what: sleep });
    refused(accepted, "a stranger's invite to a child");
    assert.equal(await kid.handleOf(eve), null);
  });
  test("children: removed from the family, their assistant still can't read", async () => {
    assert.deepEqual(await kid.sees(null, 'mcp'), []);
    assert.deepEqual(await kid.sees(null, 'chatgpt'), []);
  });
  test('children: removed from the family, they cannot start sharing on their own', async () => {
    const made = await kid.call('/api/cloud/shares/invites', {
      body: { intent: { ...familyIntent('sleep'), audience: { type: 'invite' } } },
    });
    refused(made, 'a 14-year-old with no guardian creates a share');
  });
  test('family: people racing for one family invite cannot all get in', async () => {
    // Neither ben nor dan is in a family by now, and eve never was.
    for (let round = 0; round < 3; round += 1) {
      // oxlint-disable-next-line no-await-in-loop
      const made = await cat.ok('/api/cloud/family/invites', { body: { role: 'member' } });
      const token = String(made.invite.link).split('#')[1];
      // oxlint-disable-next-line no-await-in-loop
      const answers = await Promise.all(
        [ben, dan, eve].map((person) =>
          person.call(`/api/cloud/invites/${token}/accept`, { body: {} }),
        ),
      );
      const joined = answers.filter((answer) => answer.status === 200).length;
      // oxlint-disable-next-line no-await-in-loop
      await Promise.all(
        [ben, dan, eve].map((person) =>
          person.call('/api/cloud/family/leave', { body: { confirm: 'leave' } }),
        ),
      );
      assert.equal(joined, 1, `round ${round}: ${joined} people joined with a one-use invite`);
    }
  });
  test('children: another family cannot take a child in as an adult', async () => {
    await joinFamily(cat, kid, { role: 'member' }).catch(() => {});
    const { you } = await kid.ok('/api/cloud/family');
    assert.ok(you.role === null || you.under_consent_age, 'the child counts as an adult now');
  });

  // Kid, 14 in Japan, uploads without consent; the same age in Germany (16) needs it.
  test("consent: the age that needs it is the one of the child's country", async () => {
    await joinFamily(cat, dan, { role: 'child', birth_month: bornYearsAgo(14), country: 'DE' });
    const connect = await dan.connectRaw('health_md');
    assert.equal(connect.status, 403, connect.text);
    const share = await cat.share(
      { audience: { type: 'family' }, what: sleep },
      `?owner=${await cat.handleOf(dan)}`,
    );
    refused(share, 'not even the guardian shares it');
    assert.equal((await kid.connectRaw('health_md', 'japan')).status, 201, 'kid needs none');
  });

  /** What verified consent opens, and what withdrawing it closes. */
  function consentCases() {
    /** @param {string} purpose @returns {Promise<string>} the checkout's id */
    const ask = async (purpose) => {
      const child = await ana.handleOf(tot);
      const { version } = await ana.ok('/api/cloud/family/consent-notice');
      await ana.ok('/api/cloud/family/consents', {
        body: { child, purpose, notice_version: version },
      });
      return (await ana.ok('/api/cloud/family/consents/card-check', { body: { child } })).card_check
        .id;
    };
    /** @param {string} purpose */
    const withdraw = async (purpose) =>
      ana.ok('/api/cloud/family/consents/withdraw', {
        body: { child: await ana.handleOf(tot), purpose },
      });
    const day = healthDay(tot, '2026-03-15');
    const shareForTot = async () =>
      ana.share({ audience: { type: 'family' }, what: sleep }, `?owner=${await ana.handleOf(tot)}`);
    let collection = '';
    let disclosure = '';

    test('consent: only a paid check, finished by the guardian, allows uploads', async () => {
      collection = await ask('collection');
      refused(await complete(ana, collection), 'an unpaid check');
      await world.target.pay(collection, 'declined');
      refused(await complete(ana, collection), 'a declined card');
      assert.equal((await tot.upload(totHealth, day)).status, 403, 'nothing verified yet');
      // From here Stripe's webhook may verify it before ana returns, which is fine.
      await world.target.pay(collection, 'good');
      for (const person of [tot, ben, eve])
        // oxlint-disable-next-line no-await-in-loop
        refused(await complete(person, collection), `${person.name} finishes ana's check`);
      // At once, while Stripe's webhook may be finishing the same check (finding 8).
      const done = await complete(ana, collection);
      assert.equal(done.status, 200, done.text);
      await tot.send(totHealth, day);
    });
    test('consent: agreeing to collection does not allow sharing', async () => {
      refused(await shareForTot(), "the child's data without disclosure consent");
      assert.deepEqual(await ben.sees(await ben.handleOf(tot)), []);
    });
    test('consent: disclosure allows the guardian, not the child, to share', async () => {
      disclosure = await ask('disclosure');
      await world.target.pay(disclosure, 'good');
      // At once, while Stripe's webhook may be finishing the same check (finding 8).
      const done = await complete(ana, disclosure);
      assert.equal(done.status, 200, done.text);
      refused(await tot.share({ audience: { type: 'family' }, what: sleep }), 'the child shares');
      const shared = await shareForTot();
      assert.equal(shared.status, 200, shared.text);
      await expectSees(ben, tot, ['sleep@20260315']);
    });
    test('consent: withdrawing it ends sharing and uploads at once, for good', async () => {
      const handle = await ben.handleOf(tot);
      await withdraw('disclosure');
      world.allow(ben, tot, []);
      assert.deepEqual(await ben.sees(handle), [], 'the share ended');
      await withdraw('collection');
      const later = healthDay(tot, '2026-03-16');
      assert.equal((await tot.upload(totHealth, later)).status, 403);
      // The old, paid checks can't bring it back.
      await complete(ana, collection);
      await complete(ana, disclosure);
      assert.equal((await tot.upload(totHealth, later)).status, 403, 'a replayed check');
      refused(await shareForTot(), 'sharing after withdrawal');
    });
    test("consent: withdrawing deletes nothing, and the guardian can delete the child's data", async () => {
      assert.ok((await tot.sees(null)).length > 0, 'the child still has what was stored');
      const path = `/api/cloud/family/children/${await ana.handleOf(tot)}/delete`;
      const devices = async () => {
        const { apps, pending_connections: pending } = await tot.ok('/api/cloud/apps');
        return [...apps.flatMap((/** @type {any} */ app) => app.connections), ...pending].map(
          (row) => [row.connection_id, row.disconnected_at],
        );
      };
      const before = await devices();
      assert.ok(
        before.some(([, gone]) => gone === null),
        'the child has a connected device',
      );
      const disconnect = await ana.call(path, {
        body: {
          selection: { type: 'app', app: 'health_md' },
          confirm: 'delete',
          disconnect: true,
        },
      });
      assert.equal(disconnect.status, 400, "a guardian can't disconnect the child's devices");
      assert.deepEqual(await devices(), before);
      assert.ok((await tot.sees(null)).length > 0, 'a refusal deletes nothing');
      const { hold } = world.target;
      const phone = tot.canary('device', '2026-01-01');
      await hold?.(phone, 0);
      try {
        const job = await ana.ok(path, { body: { selection: { type: 'all' }, confirm: 'delete' } });
        assert.deepEqual(await tot.sees(null), [], 'nothing is left to read');
        await hold?.(phone, null);
        // The guardian asked, so the guardian can see when it is done; nobody else can.
        const jobs = path.replace(/delete$/, 'jobs');
        await ana.removed(job, jobs);
        for (const other of [ben, eve]) {
          // oxlint-disable-next-line no-await-in-loop -- one reader at a time
          const theirs = `/api/cloud/family/children/${await other.handleOf(tot)}/jobs/${job.job_id}`;
          for (const guess of [`${jobs}/${job.job_id}`, theirs])
            // oxlint-disable-next-line no-await-in-loop
            assert.ok([403, 404].includes((await other.call(guess)).status), other.name);
        }
        const exported = await tot.export();
        assert.equal((await ana.call(`${jobs}/${exported.job_id}`)).status, 404, 'an export');
      } finally {
        await hold?.(phone, null);
      }
      assert.deepEqual(await tot.sees(null), [], 'nothing is left');
    });
  }

  /** @param {import('./world.js').Person} viewer @param {import('./world.js').Person} owner @param {string[]} expected */
  async function expectSeesOnWeb(viewer, owner, expected) {
    world.allow(
      viewer,
      owner,
      expected.map((item) => String(item.split('@')[0])),
    );
    assert.deepEqual(await viewer.sees(await viewer.handleOf(owner)), expected);
  }
}
/** @param {string} category */
function familyIntent(category) {
  return {
    audience: { type: 'family' },
    what: { type: 'some', categories: [category], metric_ids: [] },
    sensitive: [],
    from: null,
    until: null,
    detail: 'summary',
    bulk_download: false,
  };
}
