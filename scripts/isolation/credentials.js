// Credentials: which token opens which door, and ids that belong to someone else.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { subjectOf } from './staging.js';
import { healthDay, records, screenDay, visitsDay } from './world.js';

const readRoutes = /** @type {const} */ ([
  ['GET', '/api/cloud/apps'],
  ['GET', '/api/cloud/shares'],
  ['GET', '/api/cloud/contacts'],
  ['GET', '/api/cloud/family'],
  ['GET', '/api/cloud/shared-with-me'],
  ['GET', '/api/cloud/access-log'],
  ['GET', '/api/cloud/profile'],
  [
    'GET',
    '/api/cloud/series?metric=healthmd.health_data%23/activity/steps&start=2026-03-15&end=2026-03-16',
  ],
  ['POST', '/api/cloud/read'],
  ['POST', '/api/cloud/export'],
  ['POST', '/mcp'],
]);

/** Flip the signed subject of a JWT without re-signing. @param {string} token @param {string} subject */
function forged(token, subject) {
  const [header, payload, signature] = token.split('.');
  const claims = JSON.parse(Buffer.from(String(payload), 'base64url').toString());
  const body = Buffer.from(JSON.stringify({ ...claims, sub: subject })).toString('base64url');
  return { resigned: `${header}.${body}.${signature}`, body };
}

/** @param {import('./cast.js').Cast} cast */
export function credentialCases({ test, world, people, connections }) {
  const { ana, eve } = people;
  const { target } = world;
  const body = {
    owner: null,
    query: {
      schema: 'healthmd.agent_data_query',
      schema_version: 1,
      operation: records('common'),
      page: { max_items: 10, max_bytes: 65_536, cursor: null },
    },
  };

  test('credentials: no read route opens without a web or assistant sign-in', async () => {
    const connectToken = await target.token(ana.subject, 'health_md');
    const web = await target.token(ana.subject, 'web');
    const other = forged(web, subjectOf(await target.token(eve.subject, 'web')));
    const none = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    /** @type {Array<[string, string|null]>} */
    const keys = [
      ['no credential', null],
      ['garbage', 'Bearer x.y.z'],
      ['upload credential', `Bearer ${connections.anaHealth.credential}`],
      ['upload credential as Upload', `Upload ${connections.anaHealth.credential.slice(4)}`],
      ['app sign-in token', `Bearer ${connectToken}`],
      ['edited token', `Bearer ${other.resigned}`],
      ['unsigned token', `Bearer ${none}.${other.body}.`],
    ];
    for (const [method, path] of readRoutes) {
      // oxlint-disable-next-line no-await-in-loop -- one route at a time, all its keys at once
      const answers = await Promise.all(
        keys.map(([, authorization]) =>
          ana.call(path, { method, authorization, ...(method === 'POST' ? { body } : {}) }),
        ),
      );
      for (const [index, answer] of answers.entries())
        assert.ok(
          [401, 403].includes(answer.status),
          `${keys[index]?.[0]} on ${method} ${path}: ${answer.status} ${answer.text.slice(0, 120)}`,
        );
    }
  });

  test('credentials: web and assistant tokens cannot connect, upload or act as an app', async () => {
    for (const as of /** @type {const} */ (['web', 'assistant'])) {
      // oxlint-disable-next-line no-await-in-loop
      const authorization = `Bearer ${await target.token(ana.subject, as)}`;
      for (const [method, path] of [
        ['POST', '/v1/connections'],
        ['GET', '/v1/connection'],
        ['PUT', '/v1/connection/purchase'],
        ['DELETE', '/v1/connection'],
        ['POST', '/v1/ingest/known'],
      ]) {
        // oxlint-disable-next-line no-await-in-loop
        const answer = await ana.call(String(path), {
          method: String(method),
          authorization,
          ...(method === 'GET' || method === 'DELETE' ? {} : { body: { items: [] } }),
        });
        assert.equal(answer.status, 401, `${as} on ${method} ${path}: ${answer.text}`);
      }
      // oxlint-disable-next-line no-await-in-loop
      const sent = await ana.upload(
        { credential: authorization.slice(7) },
        healthDay(ana, '2026-05-01'),
      );
      assert.equal(sent.status, 401, `${as} upload: ${sent.text}`);
    }
  });

  test('credentials: an app token connects only its own app', async () => {
    const answer = await ana.call('/v1/connections', {
      as: 'whereday',
      body: {
        app: 'health_md',
        device: { id: 'x', name: 'x', platform: 'apple' },
        profile: { id: 'x', name: 'x', schedule: '' },
        purchase: {
          store: 'test',
          product_id: 'com.codybontecou.obsidianhealth.unlock',
          reference: `${ana.subject}-cross`,
          expires_at: null,
        },
      },
    });
    assert.equal(answer.status, 409, answer.text);
  });

  test("credentials: another person's purchase can't be bound again", async () => {
    const answer = await eve.call('/v1/connections', {
      as: 'whereday',
      body: {
        app: 'whereday',
        device: { id: 'x', name: 'x', platform: 'apple' },
        profile: { id: 'x', name: 'x', schedule: '' },
        purchase: {
          store: 'test',
          product_id: 'com.bontecou.isome.lifetime',
          reference: `${ana.subject}-whereday`,
          expires_at: null,
        },
      },
    });
    assert.equal(answer.status, 402, answer.text);
  });

  test('credentials: an upload credential sends only its own app and names no owner', async () => {
    for (const [connection, artifact] of /** @type {const} */ ([
      [connections.anaHealth, visitsDay(ana, '2026-05-02')],
      [connections.anaHealth, screenDay(ana, '2026-05-02')],
      [connections.anaWhereday, healthDay(ana, '2026-05-02')],
    ])) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = await ana.upload(connection, artifact);
      assert.equal(answer.status, 401, answer.text);
      assert.equal(answer.value.reason, 'wrong_app');
    }
    const day = healthDay(eve, '2026-05-03');
    for (const field of ['owner', 'account', 'account_id', 'viewer']) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = await eve.upload(connections.eveHealth, {
        ...day,
        manifest: { ...day.manifest, [field]: ana.subject },
      });
      assert.equal(answer.value.rejection?.code, 'manifest_incomplete', answer.text);
    }
  });

  test('credentials: "known" answers only for the calling connection', async () => {
    const day = healthDay(ana, '2026-03-15');
    const items = [
      { artifact_kind: 'health_data_daily', owner_date: '2026-03-15', sha256: day.manifest.sha256 },
    ];
    /** @param {import('./world.js').Connection} connection */
    const known = async (connection) =>
      (
        await ana.ok('/v1/ingest/known', {
          authorization: `Bearer ${connection.credential}`,
          body: { items },
        })
      ).known;
    assert.deepEqual(await known(connections.anaHealth), [true], 'its own upload');
    const tablet = await ana.connect('health_md', 'tablet');
    assert.deepEqual(await known(tablet), [false], 'another device of the same person');
    const second = await ana.connect('health_md', 'phone', 'second');
    assert.deepEqual(await known(second), [false], 'another automation of the same device');
    assert.deepEqual(await known(connections.anaWhereday), [false], 'another app');
    assert.deepEqual(await known(connections.eveHealth), [false], 'another person');
  });

  test('credentials: replaced and disconnected credentials stop at once', async () => {
    const first = await ana.connect('screentime_md', 'old');
    const replacement = await ana.connect('screentime_md', 'old');
    const day = screenDay(ana, '2026-05-04');
    assert.equal((await ana.upload(first, day)).status, 401, 'replaced by reconnecting');
    const gone = await ana.call(`/api/cloud/connections/${replacement.id}/disconnect`, {
      method: 'POST',
    });
    assert.equal(gone.status, 200, gone.text);
    const refused = await ana.upload(replacement, day);
    assert.equal(refused.status, 401);
    assert.equal(refused.value.reason, 'disconnected');
    for (const [method, path] of [
      ['GET', '/v1/connection'],
      ['POST', '/v1/ingest/known'],
    ]) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = await ana.call(String(path), {
        method: String(method),
        authorization: `Bearer ${replacement.credential}`,
        ...(method === 'POST' ? { body: { items: [] } } : {}),
      });
      assert.equal(answer.status, 401, `${path} after disconnecting: ${answer.text}`);
    }
  });

  test('ids: a connection, job or share of someone else answers like one that never existed', async () => {
    const real = connections.anaHealth.id;
    const mine = await eve.call(`/api/cloud/connections/${real}/disconnect`, { method: 'POST' });
    const none = await eve.call(`/api/cloud/connections/${real.slice(0, -4)}zzzz/disconnect`, {
      method: 'POST',
    });
    assert.equal(mine.status, 404);
    assert.equal(mine.text, none.text);
    const state = await ana.call('/v1/connection', {
      authorization: `Bearer ${connections.anaHealth.credential}`,
    });
    assert.equal(state.status, 200, "eve's attempt left ana's phone connected");

    const job = await ana.ok('/api/cloud/export', { method: 'POST' });
    const stolen = await eve.call(`/api/cloud/jobs/${job.job_id}`);
    const missing = await eve.call('/api/cloud/jobs/job_zzzzzzzzzzzz');
    assert.equal(stolen.status, 404);
    assert.equal(stolen.text, missing.text);
    const tool = await eve.tool('get_cloud_job', { job_id: job.job_id });
    assert.equal(tool.isError, true);

    const shared = await ana.ok('/api/cloud/shares/invites', {
      body: {
        intent: {
          audience: { type: 'invite' },
          what: { type: 'some', categories: ['sleep'], metric_ids: [] },
          sensitive: [],
          from: null,
          until: null,
          detail: 'summary',
          bulk_download: false,
        },
      },
    });
    await eve.ok(`/api/cloud/shares/invites/${shared.invite.invite_id}`, { method: 'DELETE' });
    const after = await ana.ok('/api/cloud/shares');
    assert.ok(
      after.invites.some((/** @type {any} */ item) => item.invite_id === shared.invite.invite_id),
      "eve can't withdraw ana's invite",
    );
    await ana.ok(`/api/cloud/shares/invites/${shared.invite.invite_id}`, { method: 'DELETE' });
  });
}
