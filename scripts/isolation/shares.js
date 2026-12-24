// Shares: what each viewer receives, through the web, an assistant's REST calls and MCP.
import assert from 'node:assert/strict';
import { link } from './exports.js';
import { healthDay, plainDay, pointsDay, records, refused, screenDay, visitsDay } from './world.js';

const steps = 'healthmd.health_data#/activity/steps';
/** @param {number} ms */
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
/** @param {readonly string[]} categories */
const some = (categories, metric_ids = /** @type {string[]} */ ([])) => ({
  type: 'some',
  categories,
  metric_ids,
});
const all = { type: 'all' };
const plain = ['activity', 'heart', 'plain', 'screen', 'sleep'];
/** Each tag on ana's days that have it. @param {readonly string[]} tags */
function onDays(tags) {
  return tags.flatMap((tag) => {
    if (tag === 'plain') return ['plain@20260317'];
    if (['screen', 'place', 'visit', 'gps'].includes(tag)) return [`${tag}@20260315`];
    return [`${tag}@20260315`, `${tag}@20260316`];
  });
}

/** @param {import('./cast.js').Cast} cast */
export function shareCases({ test, world, people, connections, expectSees }) {
  const { ana, ben, cat, dan, eve } = people;
  /** @param {import('./world.js').Person} viewer */
  const anaFor = async (viewer) => {
    const handle = await viewer.handleOf(ana);
    assert.ok(handle, `${viewer.name} knows ana`);
    return handle;
  };
  /** @param {import('./world.js').Person} other */
  const personAudience = async (other) => ({
    type: 'person',
    person: await ana.handleOf(other),
  });
  /** @param {Record<string, unknown>} choice */
  const share = async (choice) => {
    const answer = await ana.share(choice);
    assert.equal(answer.status, 200, answer.text);
  };
  const reset = async () => {
    await ana.stopAll();
    for (const viewer of [ben, cat, dan, eve]) world.allow(viewer, ana, []);
  };

  test('shares: with none, family and strangers get an empty store', async () => {
    await reset();
    const handle = await anaFor(ben);
    const [record] = await ana.items(null, records('common'));
    const [file] = await ana.items(null, { type: 'artifacts' });
    for (const via of /** @type {const} */ (['web', 'assistant', 'mcp', 'chatgpt'])) {
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await ben.sees(handle, via), []);
      for (const [operation, fake] of [
        [{ type: 'catalog' }, { type: 'catalog' }],
        [{ type: 'artifacts' }, { type: 'artifacts' }],
        [
          { type: 'record_read', record_id: record.record_id },
          { type: 'record_read', record_id: 'f'.repeat(64) },
        ],
        [
          { type: 'artifact_read', artifact_id: file.artifact_id },
          { type: 'artifact_read', artifact_id: 'f'.repeat(64) },
        ],
      ]) {
        // oxlint-disable-next-line no-await-in-loop
        const real = await ben.query(handle, /** @type {any} */ (operation), { via });
        // oxlint-disable-next-line no-await-in-loop
        const none = await ben.query(handle, /** @type {any} */ (fake), { via });
        assert.equal(real.status, 200);
        assert.deepEqual(real.value, none.value, 'a real id answers like an invented one');
        assert.deepEqual(real.value.items, []);
      }
    }
    const series = await ben.ok(
      `/api/cloud/series?metric=${encodeURIComponent(steps)}&start=2026-03-15&end=2026-03-16&owner=${handle}`,
    );
    assert.deepEqual(series.series[0].days, []);
    assert.deepEqual((await ben.ok('/api/cloud/shared-with-me')).owners, []);
  });

  test("handles: another viewer's handle answers like an invented one", async () => {
    const handle = await anaFor(ben);
    for (const via of /** @type {const} */ (['web', 'mcp', 'chatgpt']))
      for (const outsider of [eve, cat]) {
        // oxlint-disable-next-line no-await-in-loop
        const real = await outsider.query(handle, { type: 'catalog' }, { via });
        // oxlint-disable-next-line no-await-in-loop
        const none = await outsider.query('A'.repeat(22), { type: 'catalog' }, { via });
        assert.equal(real.status, 404);
        assert.deepEqual(real.value, none.value);
      }
    const hidden = await eve.call(`/api/cloud/shared-with-me/${handle}/hidden`, {
      method: 'PUT',
      body: { hidden: true },
    });
    assert.equal(hidden.status, 404);
    const named = await eve.share({
      audience: { type: 'person', person: handle },
      what: all,
    });
    assert.equal(named.status, 400, named.text);
  });

  test('shares: a family share reaches current members only', async () => {
    await reset();
    await share({ audience: { type: 'family' }, what: some(['sleep']) });
    await expectSees(ben, ana, onDays(['sleep']));
    for (const outsider of [cat, dan, eve])
      // oxlint-disable-next-line no-await-in-loop
      assert.equal(await outsider.handleOf(ana), null, `${outsider.name} can't even name ana`);
  });

  test('shares: they add up whole, never field by field', async () => {
    await reset();
    await share({
      audience: { type: 'family' },
      what: some(['sleep']),
      from: '2026-03-16',
      detail: 'summary',
    });
    await share({
      audience: await personAudience(ben),
      what: some(['activity']),
      detail: 'full',
    });
    // Not sleep on the 15th (the other share's dates), nor heart samples (the other's metrics).
    await expectSees(ben, ana, ['sleep@20260316', ...onDays(['activity', 'plain'])]);
  });

  test('shares: "All" leaves out sensitive and unclassified data', async () => {
    await reset();
    const audience = await personAudience(ben);
    await share({ audience, what: all });
    await expectSees(ben, ana, onDays(plain));
    await share({ audience, what: all, detail: 'full' });
    await expectSees(ben, ana, onDays([...plain, 'heart_samples']));
  });

  test('shares: each sensitive class opens only itself', async () => {
    await reset();
    const audience = await personAudience(ben);
    for (const [sensitive, tags] of /** @type {const} */ ([
      ['reproductive_health', ['cycle']],
      ['mental_health', ['mental']],
      ['symptoms', ['symptoms']],
      ['medications', ['medications']],
      ['location', ['place', 'visit']],
    ])) {
      // oxlint-disable-next-line no-await-in-loop
      await share({ audience, what: some([]), sensitive: [sensitive] });
      // oxlint-disable-next-line no-await-in-loop
      await expectSees(ben, ana, onDays(tags));
    }
    await share({ audience, what: some([]), sensitive: ['location'], detail: 'full' });
    await expectSees(ben, ana, onDays(['gps', 'place', 'visit']));
    await share({
      audience,
      what: some([], ['healthmd.health_data#/futureSection/note']),
    });
    await expectSees(ben, ana, onDays(['unclassified']));
  });

  test('shares: narrowing and "from" apply to the next read, catalog and series', async () => {
    await reset();
    const audience = await personAudience(ben);
    await share({ audience, what: all });
    await share({ audience, what: some(['activity']), from: '2026-03-16' });
    await expectSees(ben, ana, ['activity@20260316', 'plain@20260317']);
    const handle = await anaFor(ben);
    const catalog = await ben.items(handle, { type: 'catalog' });
    assert.ok(catalog.length > 0);
    for (const item of catalog) {
      assert.match(item.metric_id, /^healthmd\.health_data#\/activity\//);
      assert.ok(item.coverage.first_owner_date >= '2026-03-16', 'no hint of earlier days');
    }
    const series = await ben.ok(
      `/api/cloud/series?metric=${encodeURIComponent(steps)}&start=2026-03-01&end=2026-03-31&owner=${handle}`,
    );
    assert.deepEqual(
      series.series[0].days.map((/** @type {any} */ day) => day.date),
      ['2026-03-16', '2026-03-17'],
    );
  });

  test('shares: expiry and revoking end open cursors and known ids', async () => {
    await reset();
    const audience = await personAudience(ben);
    const operation = records('common');
    for (const ending of /** @type {const} */ (['expiry', 'revoke'])) {
      const until = ending === 'expiry' ? new Date(Date.now() + 5000).toISOString() : null;
      // oxlint-disable-next-line no-await-in-loop
      await share({ audience, what: some(['sleep']), until });
      // oxlint-disable-next-line no-await-in-loop
      const handle = await anaFor(ben);
      world.allow(ben, ana, ['sleep']);
      // oxlint-disable-next-line no-await-in-loop
      const first = await ben.query(handle, operation, { items: 1 });
      assert.equal(first.value.items.length, 1, `${ending}: readable first`);
      assert.ok(first.value.next_cursor);
      if (until) {
        // oxlint-disable-next-line no-await-in-loop
        await wait(Date.parse(until) - Date.now() + 1000);
      } else {
        // oxlint-disable-next-line no-await-in-loop
        const { shares } = await ana.ok('/api/cloud/shares');
        // oxlint-disable-next-line no-await-in-loop
        await ana.ok(`/api/cloud/shares/${shares[0].share_id}`, { method: 'DELETE' });
      }
      world.allow(ben, ana, []);
      // oxlint-disable-next-line no-await-in-loop
      const next = await ben.query(handle, operation, {
        items: 1,
        cursor: first.value.next_cursor,
      });
      refused(next, `${ending}: the open cursor is refused`);
      // oxlint-disable-next-line no-await-in-loop
      const known = await ben.query(handle, {
        type: 'record_read',
        record_id: first.value.items[0].record_id,
      });
      assert.deepEqual(known.value.items, [], `${ending}: a remembered id reads as absent`);
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual((await ben.ok('/api/cloud/shared-with-me')).owners, []);
    }
  });

  test('shares: whole files need one bulk share that allows all of the file', async () => {
    await reset();
    const files = await ana.items(null, { type: 'artifacts' });
    const plainId = plainDay(ana, '2026-03-17').manifest.sha256;
    const mixedId = healthDay(ana, '2026-03-15').manifest.sha256;
    assert.ok(files.some((file) => file.artifact_id === mixedId));
    const classes = [
      'reproductive_health',
      'mental_health',
      'symptoms',
      'medications',
      'location',
      'clinical',
    ];
    await share({ audience: { type: 'family' }, what: all, detail: 'full', bulk_download: true });
    // The second share opens every sensitive class, but without bulk download.
    await share({
      audience: await personAudience(ben),
      what: all,
      sensitive: classes,
      detail: 'full',
    });
    world.allow(ben, ana, ['plain', 'screen']);
    const handle = await anaFor(ben);
    const visible = new Set(
      (await ben.items(handle, { type: 'artifacts' })).map((f) => f.artifact_id),
    );
    assert.ok(visible.has(plainId), 'a file with nothing hidden can be downloaded');
    assert.ok(!visible.has(mixedId), 'a file with a hidden record cannot');
    const mixed = await ben.query(handle, { type: 'artifact_read', artifact_id: mixedId });
    assert.deepEqual(mixed.value.items, []);
    const open = await ben.query(handle, { type: 'artifact_read', artifact_id: plainId });
    assert.equal(open.value.items.length, 1);
    await reset();
  });

  test('shares: a person share crosses families for that person alone', async () => {
    await reset();
    const { accepted, token } = await ana.invite(cat, { what: some(['heart']) });
    assert.equal(accepted.status, 200, accepted.text);
    await expectSees(cat, ana, onDays(['heart']));
    assert.equal(await dan.handleOf(ana), null, "cat's family learns nothing");
    assert.equal(await eve.handleOf(ana), null);
    const again = await eve.call(`/api/cloud/invites/${token}/accept`, { body: {} });
    assert.equal(again.status, 404, 'an invite works once');
    // Cursors belong to the viewer and the query they were made for.
    const first = await cat.query(await anaFor(cat), records('common'), { items: 1 });
    const stolen = await ben.query(await anaFor(ben), records('common'), {
      items: 1,
      cursor: first.value.next_cursor,
    });
    refused(stolen, 'a cursor made for someone else');
    const widened = await cat.query(
      await anaFor(cat),
      records('common', {
        dates: { type: 'exact', start_date: '2026-03-15', end_date: '2026-03-15' },
      }),
      { items: 1, cursor: first.value.next_cursor },
    );
    refused(widened, 'a cursor made for another query');
  });

  test('shares: two people racing for one invite cannot both get in', async () => {
    for (let round = 0; round < 4; round += 1) {
      // oxlint-disable-next-line no-await-in-loop
      await reset();
      // oxlint-disable-next-line no-await-in-loop
      const made = await ana.ok('/api/cloud/shares/invites', {
        body: {
          intent: {
            audience: { type: 'invite' },
            what: some(['sleep']),
            sensitive: [],
            from: null,
            until: null,
            detail: 'summary',
            bulk_download: false,
          },
        },
      });
      const token = String(made.invite.link).split('#')[1];
      // oxlint-disable-next-line no-await-in-loop
      await Promise.all(
        [cat, dan, eve].map((person) =>
          person.call(`/api/cloud/invites/${token}/accept`, { body: {} }),
        ),
      );
      // oxlint-disable-next-line no-await-in-loop
      const { shares } = await ana.ok('/api/cloud/shares');
      assert.equal(
        shares.length,
        1,
        `round ${round}: ${shares.length} people got a one-use invite`,
      );
    }
    await reset();
  });

  test('access log: shows the owner every read, and nobody else', async () => {
    await reset();
    await share({ audience: await personAudience(ben), what: some(['sleep']) });
    await expectSees(ben, ana, onDays(['sleep']));
    const log = await ana.ok('/api/cloud/access-log?limit=200');
    const reads = log.entries.filter((/** @type {any} */ e) => e.viewer.name === ben.subject);
    assert.ok(reads.some((/** @type {any} */ e) => e.principal === 'person'));
    assert.ok(reads.some((/** @type {any} */ e) => e.principal === 'agent'));
    assert.deepEqual(world.canaries(JSON.stringify(log)), [], 'the log holds no values');
    const own = await ben.ok('/api/cloud/access-log');
    assert.ok(!JSON.stringify(own).includes(ana.subject), "ben's log is not ana's");
    const filtered = await eve.ok(`/api/cloud/access-log?viewer=${await ana.handleOf(ben)}`);
    assert.deepEqual(filtered.entries, []);
    await reset();
  });

  test('deletion: deleted records leave every reader and stay deleted', async () => {
    await reset();
    const extra = healthDay(ana, '2026-04-10', 77);
    await ana.send(connections.anaHealth, extra);
    await share({ audience: await personAudience(ben), what: some(['sleep']) });
    const handle = await anaFor(ben);
    world.allow(ben, ana, ['sleep']);
    const dates = { type: 'exact', start_date: '2026-04-10', end_date: '2026-04-10' };
    const found = await ben.items(handle, records('common', { dates }));
    assert.ok(found.length > 0);
    const page = await ben.query(handle, records('common'), { items: 1 });
    await ana.remove({
      selection: { type: 'dates', start_date: '2026-04-10', end_date: '2026-04-10' },
      confirm: 'delete',
    });
    /** @param {string} when */
    const gone = async (when) => {
      for (const [reader, owner] of /** @type {const} */ ([
        [ben, handle],
        [ana, null],
      ])) {
        // oxlint-disable-next-line no-await-in-loop
        assert.deepEqual(await reader.items(owner, records('common', { dates })), [], when);
        // oxlint-disable-next-line no-await-in-loop
        const known = await reader.query(owner, {
          type: 'record_read',
          record_id: found[0].record_id,
        });
        assert.deepEqual(known.value.items, [], `${when}: by id`);
      }
    };
    await gone('after deleting');
    const stale = await ben.query(handle, records('common'), {
      items: 1,
      cursor: page.value.next_cursor,
    });
    refused(stale, 'a cursor from before the delete is refused');
    await ana.send(connections.anaHealth, extra);
    await gone('after the app sends the same bytes again');
    await reset();
  });

  test('deletion: several at the same moment all happen', async () => {
    // They change the same files. One that comes later must not skip them and answer "completed",
    // or fail because they changed. Many files and deletes, so that they do overlap.
    const connection = await cat.connect('health_md');
    const days = ['04', '06', '07'].flatMap((month) =>
      Array.from({ length: 18 }, (_, index) => `2026-${month}-${index + 11}`),
    );
    await Promise.all(days.map((day) => cat.send(connection, healthDay(cat, day))));
    /** @returns {Promise<string[]>} */
    const metricsLeft = async () => [
      ...new Set((await cat.items(null, records('common'))).flatMap((item) => item.metric_ids)),
    ];
    const metrics = await metricsLeft();
    // Three at once: more may be asked to wait (429).
    const chosen = [['/sleep/', '/heart/'], ['/activity/'], ['/mindfulness/', '/symptoms/']].map(
      (parts) => metrics.filter((id) => parts.some((part) => id.includes(part))),
    );
    assert.ok(chosen.every((ids) => ids.length > 0));
    const answers = await Promise.all(
      chosen.map(async (ids) => {
        const begin = performance.now();
        const { status, value, text } = await cat.call('/api/cloud/delete', {
          body: { selection: { type: 'metrics', metric_ids: ids }, confirm: 'delete' },
        });
        if (status === 200 || status === 202) return (await cat.removed(value)).status;
        return `${status} after ${Math.round(performance.now() - begin)} ms: ${text.slice(0, 200)}`;
      }),
    );
    const left = new Set(await metricsLeft());
    assert.deepEqual(
      [answers, chosen.flat().filter((id) => left.has(id))],
      [chosen.map(() => 'completed'), []],
      'all complete, and nothing they chose is left',
    );
  });

  test('deletion: an upload at the same moment keeps nothing of what was deleted', async () => {
    // Every revision is in an export, so a deleted number would show there.
    const [old, sent] = [456_781, 456_782];
    const connection = await cat.connect('health_md');
    const days = Array.from({ length: 12 }, (_, index) => `2026-05-${index + 11}`);
    await Promise.all(days.map((day) => cat.send(connection, healthDay(cat, day, old))));
    const [answer] = await Promise.all([
      cat.call('/api/cloud/delete', {
        body: { selection: { type: 'metrics', metric_ids: [steps] }, confirm: 'delete' },
      }),
      ...days.map((day) => cat.send(connection, healthDay(cat, day, sent))),
    ]);
    assert.ok([200, 202].includes(answer.status), answer.text);
    await cat.removed(answer.value);
    const { status, text } = await cat.download(link(await cat.export()));
    assert.equal(status, 200);
    assert.ok(text.includes('2026-05-11'), 'the days are there');
    assert.ok(!text.includes(String(old)), 'a deleted number is still stored');
  });

  test('deletion: disconnecting and deleting one app reaches that app of that person only', async () => {
    const [phone, tablet, health, others] = await Promise.all([
      cat.connect('whereday', 'phone'),
      cat.connect('whereday', 'tablet'),
      cat.connect('health_md'),
      eve.connect('whereday', 'phone'),
    ]);
    await Promise.all([
      cat.send(phone, visitsDay(cat, '2026-05-02')),
      cat.send(tablet, visitsDay(cat, '2026-05-03')),
      cat.send(health, healthDay(cat, '2026-05-02')),
      eve.send(others, visitsDay(eve, '2026-05-02')),
    ]);
    const [healthBefore, othersBefore] = await Promise.all([
      stored(cat, 'health_md'),
      stored(eve, 'whereday'),
    ]);
    const body = {
      selection: { type: 'app', app: 'whereday' },
      confirm: 'delete',
      disconnect: true,
    };
    const agent = await cat.call('/api/cloud/delete', { as: 'assistant', body });
    assert.equal(agent.status, 403);
    assert.equal(agent.value.error, 'handoff_required');
    const every = await cat.call('/api/cloud/delete', {
      body: { ...body, selection: { type: 'all' } },
    });
    assert.equal(every.status, 400, 'only for one app');
    assert.ok(await connected(cat, phone), 'a refusal disconnects nothing');
    assert.ok((await stored(cat, 'whereday')) >= 2, 'a refusal deletes nothing');

    // Uploads on their way: each is refused, or kept in time for the delete to remove it.
    const days = Array.from({ length: 12 }, (_, index) => `2026-04-${index + 11}`);
    const [answer, ...sent] = await Promise.all([
      cat.call('/api/cloud/delete', { body }),
      ...days.map((day, index) => cat.upload(index % 2 ? phone : tablet, visitsDay(cat, day))),
    ]);
    assert.ok([200, 202].includes(answer.status), answer.text);
    await cat.removed(answer.value);
    for (const { status, value, text } of sent)
      assert.ok(status === 401 || value?.outcome, `${status}: ${text.slice(0, 200)}`);
    assert.equal(await stored(cat, 'whereday'), 0, 'nothing of the app is left');
    for (const connection of [phone, tablet]) {
      // oxlint-disable-next-line no-await-in-loop
      const late = await cat.upload(connection, visitsDay(cat, '2026-05-04'));
      assert.equal(late.status, 401);
      assert.equal(late.value.reason, 'disconnected');
    }
    assert.deepEqual(
      [
        await connected(cat, health),
        await stored(cat, 'health_md'),
        await connected(eve, others),
        await stored(eve, 'whereday'),
      ],
      [true, healthBefore, true, othersBefore],
      'another app, and another person, keep their devices and data',
    );
  });
}

/** Ana's data: everything the share cases look for. @param {import('./world.js').Person} ana @param {import('./cast.js').Connections} connections */
export async function seedAna(ana, connections) {
  await Promise.all([
    ana.send(connections.anaHealth, healthDay(ana, '2026-03-15')),
    ana.send(connections.anaHealth, healthDay(ana, '2026-03-16')),
    ana.send(connections.anaHealth, plainDay(ana, '2026-03-17')),
    ana.send(connections.anaWhereday, visitsDay(ana, '2026-03-15')),
    ana.send(connections.anaWhereday, pointsDay(ana, '2026-03-15')),
    ana.send(connections.anaScreen, screenDay(ana, '2026-03-15')),
  ]);
}

/** Every app of a person and its devices, stored or not. @param {import('./world.js').Person} person */
async function appsOf(person) {
  const { apps, pending_connections: pending } = await person.ok('/api/cloud/apps');
  return {
    apps,
    devices: [...apps.flatMap((/** @type {any} */ app) => app.connections), ...pending],
  };
}

/** Whether a device is still connected. @param {import('./world.js').Person} person @param {{id:string}} connection */
async function connected(person, connection) {
  const { devices } = await appsOf(person);
  const device = devices.find((row) => row.connection_id === connection.id);
  assert.ok(device, 'the device is listed');
  return device.disconnected_at === null;
}

/** How many files of an app are stored. @param {import('./world.js').Person} person @param {string} app */
async function stored(person, app) {
  const { apps } = await appsOf(person);
  return apps.find((/** @type {any} */ row) => row.app === app)?.artifacts ?? 0;
}
