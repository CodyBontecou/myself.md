// Two hostnames on one Worker (docs/cloud/hosts.md): a person is one account on both, and a sign-in
// from one host opens nothing on the other. Local only: the local Worker answers as its first
// host and as `cloud.test`, the second (HOSTS), and signs tokens as either host's sign-in server.
// The sign-in server's own cross-host cases (codes, refresh tokens, authorize) are in
// scripts/verify-two-host-sign-in.js, which runs it for real.
import assert from 'node:assert/strict';

const steps =
  '/api/cloud/series?metric=healthmd.health_data%23/activity/steps&start=2026-03-15&end=2026-03-16';
/** What a person reads, on either host: their own data, apps, family and name. */
const reads = ['/api/cloud/profile', '/api/cloud/apps', '/api/cloud/family', steps];

/** @param {Awaited<ReturnType<typeof import('./cast.js').createCast>>} cast */
export function twoHostCases({ test, world, people }) {
  const { ana, eve } = people;
  const { target } = world;
  const second = target.secondHost;
  if (!second) return;
  /** The same answer with each host's own links named alike. @param {unknown} value */
  const hostless = (value) =>
    JSON.parse(
      JSON.stringify(value).replaceAll(target.origin, '<host>').replaceAll(second.origin, '<host>'),
    );

  test('two hosts: one person reaches the same data on both', async () => {
    for (const path of reads) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time, so both see the same state
      const here = await ana.ok(path);
      // oxlint-disable-next-line no-await-in-loop -- in order
      const there = await ana.ok(path, { second: true });
      assert.deepEqual(hostless(there), hostless(here), path);
    }
    // Not a comparison of two empty answers: her uploads and her family are there.
    const series = await ana.ok(steps, { second: true });
    assert.match(JSON.stringify(series), /4321/, 'her steps, from the second host');
    const { family } = await ana.ok('/api/cloud/family', { second: true });
    assert.ok(family, 'her family, from the second host');
    // A change on one host is there on the other.
    const { name } = await ana.ok('/api/cloud/profile');
    await ana.ok('/api/cloud/profile', {
      method: 'PUT',
      body: { name: `${ana.subject}-second` },
      second: true,
    });
    assert.equal((await ana.ok('/api/cloud/profile')).name, `${ana.subject}-second`);
    await ana.ok('/api/cloud/profile', { method: 'PUT', body: { name } });
  });

  test('two hosts: a sign-in from one host opens nothing on the other', async () => {
    const first = { origin: target.origin, issuer: '' };
    // The first host's issuer, as its own tokens carry it.
    const own = await target.token(ana.subject, 'web');
    first.issuer = String(JSON.parse(atob(String(own.split('.')[1]))).iss);
    /** @type {Array<[import('./local.js').ClientKind, string]>} */
    const kinds = [
      ['web', '/api/cloud/apps'],
      ['assistant', '/mcp'],
      ['chatgpt', '/mcp/chatgpt'],
      ['health_md', '/v1/connections'],
    ];
    /** @param {string} path @param {string} token @param {boolean} onSecond */
    const use = (path, token, onSecond) =>
      ana.call(path, {
        authorization: `Bearer ${token}`,
        second: onSecond,
        ...(path === '/api/cloud/apps'
          ? {}
          : { body: path === '/v1/connections' ? {} : { jsonrpc: '2.0', id: 1, method: 'ping' } }),
      });
    let refusals = 0;
    for (const [kind, path] of kinds)
      for (const [signer, onSecond] of /** @type {const} */ ([
        // The other host's token, both ways.
        [first, true],
        [second, false],
        // One host's issuer with the other's resource: refused on both.
        [{ origin: second.origin, issuer: first.issuer }, true],
        [{ origin: second.origin, issuer: first.issuer }, false],
        [{ origin: first.origin, issuer: second.issuer }, true],
        [{ origin: first.origin, issuer: second.issuer }, false],
      ])) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        const token = await target.token(ana.subject, kind, signer);
        // oxlint-disable-next-line no-await-in-loop -- in order
        const answer = await use(path, token, onSecond);
        assert.equal(
          answer.status,
          401,
          `${kind} signed ${JSON.stringify(signer)} on the ${onSecond ? 'second' : 'first'} host`,
        );
        refusals += 1;
      }
    assert.equal(refusals, 24);
    // Each host still takes its own.
    for (const onSecond of [false, true]) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      const token = await target.token(ana.subject, 'web', onSecond ? second : undefined);
      // oxlint-disable-next-line no-await-in-loop -- in order
      const answer = await use('/api/cloud/apps', token, onSecond);
      assert.equal(answer.status, 200, `own token on the ${onSecond ? 'second' : 'first'} host`);
    }
  });

  test("two hosts: someone else's data stays theirs on the second host", async () => {
    // The leak detector reads every answer: nothing of ana's may reach eve on either host.
    for (const path of reads) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      const answer = await eve.call(path, { second: true });
      assert.ok(answer.status < 500, `${path}: ${answer.status}`);
    }
    // ana's handle, guessed: no days of hers, as on the first host.
    const guessed = `${steps}&owner=${encodeURIComponent(ana.subject)}`;
    const there = await eve.call(guessed, { second: true });
    const here = await eve.call(guessed);
    assert.deepEqual(hostless(there.value), hostless(here.value));
    assert.ok(
      there.status >= 400 ||
        there.value.series.every((/** @type {any} */ one) => one.days.length === 0),
      `eve asking for ana's steps on the second host: ${there.text.slice(0, 200)}`,
    );
  });
}
