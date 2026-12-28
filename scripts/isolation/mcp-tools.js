// What an outside assistant's tools and its two connections (docs/cloud/mcp.md) let it reach: /mcp,
// and the narrower /mcp/chatgpt, whose tokens must not work anywhere else.
import assert from 'node:assert/strict';
import { answered, fails } from './family-tools.js';

const both = /** @type {const} */ (['assistant', 'chatgpt']);
const sleep = { type: 'some', categories: ['sleep'], metric_ids: [] };
const contacts = '/api/cloud/contacts';
/** Tools that download everything or change a permission: not on the ChatGPT connection. */
const leftOut = /** @type {Array<[string, Record<string, unknown>]>} */ ([
  ['export_cloud_data', {}],
  ['get_cloud_job', { job_id: 'x' }],
  ['myselfmd_turn_off_agent', {}],
  ['myselfmd_stop_all_sharing', { confirm: 'stop' }],
]);

/** Besides `get` and `list` tools, the ones that change nothing. The `request` and `setup` ones only
 * link to a page where the person decides. Check what a tool does before adding it. */
const readsOnly = new Set([
  'diagnose_phone_export',
  'myselfmd_access_log',
  'myselfmd_agent_permission',
  'myselfmd_agent_use',
  'myselfmd_daily_metrics',
  'myselfmd_daily_series',
  'myselfmd_day_timeline',
  'myselfmd_notes',
  'myselfmd_patterns',
  'myselfmd_read_shared_data',
  'myselfmd_review',
  'myselfmd_shared_with_me',
  'preview_phone_profile_import',
  'read_public_blog',
  'request_account_deletion',
  'request_account_link',
  'request_phone_debug_access',
  'request_phone_profile_agent_access',
  'request_phone_profile_permissions',
  'setup_watch',
]);

/** @param {import('./cast.js').Cast} cast */
export function mcpToolCases({ test, world, people }) {
  const { ana, ben, eve } = people;
  const { token } = world.target;

  test("connections: one's token opens neither the other nor the API", async () => {
    const [assistant, chatgpt, web] = await Promise.all([
      token(ana.subject, 'assistant'),
      token(ana.subject, 'chatgpt'),
      token(ana.subject, 'web'),
    ]);
    const list = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
    /** @param {string} path @param {string} bearer @param {unknown} [body] */
    const status = async (path, bearer, body) =>
      (await ana.call(path, { authorization: `Bearer ${bearer}`, body })).status;
    assert.equal(await status('/mcp', chatgpt, list), 401, 'ChatGPT token on /mcp');
    assert.equal(await status('/mcp/chatgpt', assistant, list), 401, 'the other way round');
    assert.equal(await status('/mcp/chatgpt', web, list), 401, "the web page's token");
    for (const path of ['/family', '/contacts', '/apps', '/access-log', '/shares', '/insights'])
      // oxlint-disable-next-line no-await-in-loop
      assert.equal(await status(`/api/cloud${path}`, chatgpt), 401, path);
    assert.equal(await status('/api/cloud/export', chatgpt, {}), 401, 'export');
    // The same requests with the right token get in.
    assert.equal(await status('/api/cloud/family', assistant), 200);
  });

  test('connections: the ChatGPT one has no export and changes no permission', async () => {
    const { tools } = await (await ana.outside('chatgpt')).listTools();
    const names = new Set(tools.map((tool) => tool.name));
    assert.ok(names.has('myselfmd_read_shared_data'), 'it has the Cloud reads');
    const before = await ana.ok('/api/cloud/agent/permission');
    for (const [name, input] of leftOut) {
      assert.ok(!names.has(name), name);
      // oxlint-disable-next-line no-await-in-loop
      await fails(ana, name, input, 'chatgpt');
    }
    assert.deepEqual(await ana.ok('/api/cloud/agent/permission'), before);
  });

  test('tools: one that changes or exports something never says it only reads', async () => {
    // An assistant's app may run tools marked read-only without asking the person.
    const lists = await Promise.all(both.map(async (on) => (await ana.outside(on)).listTools()));
    const marked = lists
      .flatMap(({ tools }) => tools)
      .filter((tool) => tool.annotations?.readOnlyHint !== false)
      .map((tool) => tool.name);
    assert.ok(marked.includes('myselfmd_read_shared_data'));
    assert.deepEqual(
      marked.filter((name) => !/^(?:myselfmd_)?(?:get|list)_/.test(name) && !readsOnly.has(name)),
      [],
    );
  });

  test('tools: a misspelled or extra filter is refused, never ignored', async () => {
    const person = await ben.handleOf(ana);
    const dates = { type: 'exact', start_date: '2026-03-15', end_date: '2026-03-15' };
    for (const on of both)
      for (const input of [
        { query: { operation: { type: 'records', date: dates } } },
        { query: { operation: { type: 'records', dates: { ...dates, end: '2026-03-15' } } } },
        { query: { operation: { type: 'catalog' }, person } },
        { query: { operation: { type: 'catalog' }, owner: person } },
        { query: { operation: { type: 'catalog' } }, owner: person },
        { query: { operation: { type: 'everything' } } },
        { person: ana.subject, query: { operation: { type: 'catalog' } } },
      ])
        // oxlint-disable-next-line no-await-in-loop
        await fails(ben, 'myselfmd_read_shared_data', input, on);
  });

  test("tools: the access log, filtered to assistants, is still only the person's own", async () => {
    await ana.stopAll();
    const share = await ana.share({ audience: { type: 'family' }, what: sleep });
    assert.equal(share.status, 200, share.text);
    world.allow(ben, ana, ['sleep']);
    const handle = await ben.handleOf(ana);
    for (const via of /** @type {const} */ (['web', 'mcp', 'chatgpt']))
      // oxlint-disable-next-line no-await-in-loop
      await ben.sees(handle, via);
    const log = 'myselfmd_access_log';
    const everything = (await answered(ana, log, { limit: 200 })).entries;
    const byBen = await ana.handleOf(ben);
    for (const on of both) {
      const input = { assistants_only: true, limit: 200, person: byBen };
      // oxlint-disable-next-line no-await-in-loop
      const { entries } = await answered(ana, log, input, on);
      assert.ok(entries.length > 0, "ben's assistants are in it");
      for (const entry of entries) assert.equal(entry.principal, 'agent');
      const known = new Set(everything.map((/** @type {any} */ entry) => entry.id));
      assert.ok(
        entries.every((/** @type {any} */ entry) => known.has(entry.id)),
        'nothing the whole log lacks',
      );
      // oxlint-disable-next-line no-await-in-loop
      const others = await answered(eve, log, { assistants_only: true, person: byBen }, on);
      assert.deepEqual(others.entries, [], "ana's person id means nothing to eve");
      // oxlint-disable-next-line no-await-in-loop
      await fails(eve, log, { assistants_only: true, owner: byBen }, on);
    }
    await ana.stopAll();
    world.allow(ben, ana, []);
  });

  test('tools: contacts are the same as on the web, and nobody else can be named', async () => {
    const tool = 'myselfmd_list_contacts';
    for (const person of [ana, ben, eve])
      for (const on of both) {
        // oxlint-disable-next-line no-await-in-loop
        const [seen, page] = await Promise.all([
          answered(person, tool, {}, on),
          person.ok(contacts),
        ]);
        assert.deepEqual(seen, page, `${person.name} over ${on}`);
      }
    for (const input of [{ owner: await ana.handleOf(ben) }, { person: await ana.handleOf(ben) }])
      // oxlint-disable-next-line no-await-in-loop
      await fails(ana, tool, input);
  });
}

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function childMcpToolCases({ test, world, people }, { kid, tot }) {
  const { ana } = people;
  test("tools: a child's assistant gets nothing over either connection", async () => {
    const share = await ana.share({ audience: { type: 'family' }, what: sleep });
    assert.equal(share.status, 200, share.text);
    world.allow(kid, ana, ['sleep']);
    const handle = String(await kid.handleOf(ana));
    assert.ok((await kid.sees(handle)).length > 0, 'the child reads it on the web');
    const catalog = { query: { operation: { type: 'catalog' } } };
    const days = { start: '2026-03-15', end: '2026-03-16' };
    const metric = 'healthmd.health_data#/activity/steps';
    for (const child of [kid, tot])
      for (const on of both)
        for (const [name, input] of /** @type {Array<[string, Record<string, unknown>]>} */ ([
          ['myselfmd_list_contacts', {}],
          ['myselfmd_shared_with_me', {}],
          ['myselfmd_get_sharing', {}],
          ['myselfmd_access_log', { assistants_only: true }],
          ['myselfmd_list_insights', {}],
          ['myselfmd_list_assistants', {}],
          ['myselfmd_read_shared_data', catalog],
          ['myselfmd_read_shared_data', { ...catalog, person: handle }],
          ['myselfmd_daily_series', { metric, ...days, people: ['me'] }],
          ['get_cloud_apps', {}],
        ])) {
          // oxlint-disable-next-line no-await-in-loop
          const result = await child
            .tool(name, input, on)
            // The insight tools are gone while the in-app agent is off.
            .catch((/** @type {unknown} */ error) => {
              if (String(error).includes(`Tool ${name} not found`)) return { isError: true };
              throw error;
            });
          if (result.isError) continue;
          const text = JSON.stringify(result.structuredContent);
          for (const person of [ana, kid, tot, people.ben])
            assert.ok(!text.includes(person.subject), `${name} (${on}) names ${person.name}`);
          const {
            items,
            people: persons,
            series,
            apps,
            assistants,
            insights,
          } = result.structuredContent;
          for (const list of [items, persons, apps, assistants, insights])
            assert.ok(!list?.length, `${name} (${on}): ${text.slice(0, 200)}`);
          for (const line of series ?? []) assert.deepEqual(line.days, [], `${name} (${on})`);
        }
    await ana.stopAll();
    world.allow(kid, ana, []);
  });

  test("tools: a guardian's assistant can't list the child's contacts", async () => {
    const owner = await ana.handleOf(kid);
    for (const on of both)
      // oxlint-disable-next-line no-await-in-loop
      await fails(ana, 'myselfmd_list_contacts', { owner }, on);
  });
}
