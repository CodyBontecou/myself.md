// The one-time permission before myself.md's own agent works for someone (docs/cloud/agents.md):
// given by the person on the web, for their account only. Without it nothing is read or answered.
// Runs before anyone has agreed, while ben and kid are in ana's family (`insightPeople`).
import assert from 'node:assert/strict';
import { agentReads } from './ask.js';
import { about, list, scheduledReads } from './insights.js';

/** @typedef {import('./world.js').Person} Person */

const path = '/api/cloud/agent/permission';

/** Agree to what the page shows now. @param {Person} person */
async function agree(person) {
  const { provider, version } = await person.ok(path);
  const now = await person.ok(path, { body: { allow: true, provider, version } });
  assert.equal(now.status, 'ready', person.name);
}
/** @param {Person} person @returns {Promise<string>} */
const statusOf = async (person) => (await person.ok(path)).status;

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function permissionCases({ test, world, people, asks }, { kid }) {
  const { ana, ben, cat, eve } = people;
  const sleep = {
    audience: { type: 'family' },
    what: { type: 'some', categories: ['sleep'], metric_ids: [] },
  };
  const question = `Compare my sleep with ${ana.subject}'s sleep, over the last 28 nights.`;
  const refusal = asks ? 'permission_needed' : 'not_available';
  /** Neither a question nor a weekly run gets anywhere, or reads anything. @param {string} when */
  const nothingForBen = async (when) => {
    const reads = async () => [
      await agentReads(ana, ben),
      await scheduledReads(ana, ben),
      await agentReads(ben, ben),
      await scheduledReads(ben, ben),
    ];
    const [before, insights] = [await reads(), await list(ben)];
    const answer = await ben.call('/api/cloud/agent/ask', { body: { question } });
    assert.equal(answer.status, 403, `${when}: ${answer.text.slice(0, 200)}`);
    assert.equal(answer.value.error, refusal, when);
    await ben.call('/api/cloud/insights/run', { method: 'POST' });
    await new Promise((done) => setTimeout(done, world.target.local ? 1500 : 15_000));
    assert.deepEqual(await list(ben), insights, `${when}: a weekly run stored something`);
    assert.deepEqual(await reads(), before, `${when}: something was read`);
  };

  test('permission: without it, no answer, no weekly run, and nothing is read', async () => {
    assert.equal((await ana.share(sleep)).status, 200);
    assert.equal(await statusOf(ben), 'needs_permission');
    await nothingForBen('before agreeing');
  });

  test('permission: nobody but the person can give it, or to words they were not shown', async () => {
    const { provider, version } = await ben.ok(path);
    const yes = { allow: true, provider, version };
    const outside = await ben.call(path, { as: 'assistant', body: yes });
    assert.equal(outside.status, 403, `ben's assistant: ${outside.text}`);
    for (const name of ['myselfmd_agent_permission', 'myselfmd_turn_off_agent'])
      // oxlint-disable-next-line no-await-in-loop
      await ben.tool(name, yes).catch(() => {});
    const handle = await ana.handleOf(ben);
    for (const [body, query] of /** @type {const} */ ([
      [yes, `?owner=${handle}`],
      [{ ...yes, owner: handle }, ''],
      [{ ...yes, account: handle }, ''],
    ]))
      // oxlint-disable-next-line no-await-in-loop -- as ana, who may agree for herself only
      await ana.call(`${path}${query}`, { body });
    for (const body of [
      { allow: true },
      { ...yes, version: 'older' },
      { ...yes, provider: provider === null ? 'Anthropic' : null },
    ]) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = await ben.call(path, { body });
      assert.ok(answer.status === 400 || answer.status === 409, answer.text);
    }
    assert.equal(await statusOf(ben), 'needs_permission');
  });

  test('permission: neither a child nor their guardian can give it for the child', async () => {
    const { provider, version } = await kid.ok(path);
    const yes = { allow: true, provider, version };
    const own = await kid.call(path, { body: yes });
    assert.equal(own.status, 403, own.text);
    const ward = await ana.handleOf(kid);
    await ana.call(`${path}?owner=${ward}`, { body: { ...yes, provider: null } });
    const { allowed, status } = await kid.ok(path);
    assert.deepEqual([allowed, status], [false, 'not_available']);
    // What ana sent may have counted as her own.
    await ana.ok(path, { body: { allow: false } });
  });

  test("permission: one person's covers nobody else", async () => {
    await agree(ben);
    for (const other of [ana, eve])
      // oxlint-disable-next-line no-await-in-loop
      assert.equal(await statusOf(other), 'needs_permission', other.name);
    const answer = await eve.call('/api/cloud/agent/ask', { body: { question } });
    assert.equal(answer.value?.error, refusal, answer.text.slice(0, 200));
    if (!asks) return;
    await ben.ok('/api/cloud/agent/ask', { body: { question } });
    assert.deepEqual(await agentReads(ana, ben), [], 'ana shares, but has not agreed herself');
    await agree(ana);
    await ben.ok('/api/cloud/agent/ask', { body: { question } });
    assert.ok((await agentReads(ana, ben)).length > 0, 'once she agrees, his answer reads it');
    await ana.ok(path, { body: { allow: false } });
  });

  test('permission: taken back, it stops the next answer and run at once', async () => {
    const off = await ben.tool('myselfmd_turn_off_agent');
    assert.ok(!off.isError, "ben's assistant may turn it off");
    assert.equal(await statusOf(ben), 'needs_permission');
    await nothingForBen('after taking it back');
    assert.deepEqual(about(await list(ben), ana), []);
  });

  test('permission: deleting the account deletes it', async () => {
    await agree(cat);
    await cat.erase();
    await cat.connect('health_md');
    const { status, agreed_at: agreed } = await cat.ok(path);
    assert.deepEqual([status, agreed], ['needs_permission', null]);
  });

  test('permission: the two who ask in the next cases agree, and ana, who shares', async () => {
    await Promise.all([agree(ben), agree(eve), agree(ana)]);
    await ana.stopAll();
  });
}
