// With "Ask your data" and weekly insights off (owner decision, 24 December 2026: no Claude inside
// the app or web until a later release), no route and no MCP tool asks a model or returns an
// insight. Outside assistants keep their reads. Runs while ben and kid are in ana's family with
// eight weeks of sleep each (`insightPeople`), enough for a finding if anything still made one.
import assert from 'node:assert/strict';
import { agentReads } from './ask.js';
import { fails } from './family-tools.js';
import { scheduledReads } from './insights.js';
import { routes } from './routes.js';

/** @typedef {import('./world.js').Person} Person */

const permission = '/api/cloud/agent/permission';
const sleep = {
  audience: { type: 'family' },
  what: { type: 'some', categories: ['sleep'], metric_ids: [] },
};
const both = /** @type {const} */ (['assistant', 'chatgpt']);
/** Tools that exist only for a model of ours. */
const gone = /** @type {Array<[string, Record<string, unknown>]>} */ ([
  ['myselfmd_list_insights', {}],
  ['myselfmd_get_insight', { id: 'ins_00000000-0000-4000-8000-000000000000' }],
  ['myselfmd_agent_permission', {}],
  ['myselfmd_turn_off_agent', {}],
  ['myselfmd_agent_use', {}],
]);
/** A finding or an answer, in any response. */
const made = /\bins_[0-9a-f]{8}|"insights":\s*\[\s*[^\s\]]|\\?"paragraphs\\?":|stand-in/;

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function noModelCases({ test, world, people }, { kid }) {
  const { ana, ben, dan, eve } = people;
  const everyone = [ana, ben, dan, eve, kid];

  test('no model: nobody can turn it on, for themselves or through an assistant', async () => {
    for (const person of everyone) {
      // oxlint-disable-next-line no-await-in-loop
      const { allowed, status, provider, version } = await person.ok(permission);
      assert.deepEqual([allowed, provider], [false, null], person.name);
      assert.notEqual(status, 'ready', person.name);
      for (const as of /** @type {const} */ (['web', 'assistant']))
        for (const company of [null, 'Anthropic']) {
          const body = { allow: true, provider: company, version };
          // oxlint-disable-next-line no-await-in-loop
          const answer = await person.call(permission, { as, body });
          assert.equal(answer.status, 403, `${person.name} (${as}): ${answer.text}`);
        }
    }
  });

  test('no model: turning it off again still works, for someone who agreed before', async () => {
    const { allowed } = await ben.ok(permission, { body: { allow: false } });
    assert.equal(allowed, false);
  });

  test('no model: no route returns an answer or an insight', async () => {
    assert.equal((await ana.share(sleep)).status, 200);
    // Let every run that could start do so, then look.
    for (const person of everyone)
      // oxlint-disable-next-line no-await-in-loop
      assert.equal((await person.call('/api/cloud/insights/run', { method: 'POST' })).status, 403);
    const question = `Compare my sleep with ${ana.subject}'s sleep, over the last 28 nights.`;
    for (const person of everyone)
      for (const as of /** @type {const} */ (['web', 'assistant'])) {
        // oxlint-disable-next-line no-await-in-loop
        const answer = await person.call('/api/cloud/agent/ask', { as, body: { question } });
        assert.equal(answer.status, 403, `${person.name} (${as}): ${answer.text.slice(0, 200)}`);
      }
    await new Promise((done) => setTimeout(done, world.target.local ? 2000 : 20_000));
    const all = routes().filter(({ caller }) => /person|agent/.test(caller));
    assert.ok(all.length > 30, `the table has ${all.length} of these routes`);
    /** @type {string[]} */
    const wrong = [];
    let answered = 0;
    for (const { method, path } of all)
      for (const as of /** @type {const} */ (['web', 'assistant'])) {
        // oxlint-disable-next-line no-await-in-loop -- as ben, who has the data and the share
        const answer = await ben.call(path, {
          method,
          as,
          ...(method === 'GET' ? {} : { body: {} }),
        });
        if (answer.status === 200) answered += 1;
        if (made.test(answer.text)) wrong.push(`${method} ${path} (${as})`);
      }
    assert.deepEqual(wrong, []);
    assert.ok(answered > 20, `only ${answered} answered, so this showed little`);
    for (const person of everyone)
      // oxlint-disable-next-line no-await-in-loop
      for (const path of ['/insights', '/insights/ins_00000000-0000-4000-8000-000000000000'])
        // oxlint-disable-next-line no-await-in-loop
        assert.equal((await person.call(`/api/cloud${path}`)).value?.error, 'not_available', path);
    const { files } = await ben.download((await ben.export()).parts[0].url);
    assert.deepEqual(
      [...files.keys()].filter((name) => name.includes('insights')),
      [],
    );
  });

  test('no model: no tool returns an insight, and reading still works', async () => {
    for (const on of both) {
      // oxlint-disable-next-line no-await-in-loop
      const { tools } = await (await ben.outside(on)).listTools();
      const names = new Set(tools.map((tool) => tool.name));
      for (const [name, input] of gone) {
        assert.ok(!names.has(name), `${name} is listed on ${on}`);
        // oxlint-disable-next-line no-await-in-loop
        await fails(ben, name, input, on);
      }
      const reads = tools.filter((tool) => tool.annotations?.readOnlyHint === true);
      assert.ok(reads.length > 20, `${reads.length} tools only read`);
      // Many need input and refuse without; what matters is that no answer holds an insight.
      // oxlint-disable-next-line no-await-in-loop
      const answers = await Promise.all(
        reads.map(async ({ name }) => ({
          name,
          text: await ben.tool(name, {}, on).then(JSON.stringify, String),
        })),
      );
      assert.deepEqual(
        answers.filter(({ text }) => made.test(text)).map(({ name }) => name),
        [],
        on,
      );
    }
    const handle = await ben.handleOf(ana);
    for (const via of /** @type {const} */ (['web', 'mcp', 'chatgpt']))
      // oxlint-disable-next-line no-await-in-loop
      assert.ok((await ben.items(handle, { type: 'catalog' }, via)).length > 0, via);
  });

  test("no model: nobody's data was read for one, and none was asked", async () => {
    for (const owner of everyone)
      for (const reader of everyone)
        // oxlint-disable-next-line no-await-in-loop
        for (const reads of [await agentReads(owner, reader), await scheduledReads(owner, reader)])
          assert.deepEqual(reads, [], `${owner.name}'s data, for ${reader.name}`);
    // Only the local Worker can show this; it has a key in place, so nothing but the switch stops it.
    if (world.target.outside) assert.deepEqual(await world.target.outside(), []);
    await ana.stopAll();
  });
}
