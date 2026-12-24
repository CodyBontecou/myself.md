// Stored insights (docs/cloud/agents.md) on the real CloudStore and Read API: findings are stored
// only if the person's scheduled agent may read every cited record, and are checked again on every
// view, by the web page and over MCP. Synthetic accounts and fictional values only.
import assert from 'node:assert/strict';
import {
  connect,
  directoryDb,
  env,
  healthDay,
  manifestOf,
  people,
  storeOf,
  upload,
  workerModule,
} from './cloud-world.js';

const { storeInsights } = await workerModule('../worker/cloud/insights.js');
const { cloudInsightsRequest, registerCloudInsightTools } = await workerModule(
  '../worker/cloud/insights-routes.js',
);
const sleep = 'healthmd.health_data#/sleep/total_hours';
const steps = 'healthmd.health_data#/activity/steps';
const agent = 'claude-ai';
/** @type {any} */ (env).IN_APP_AGENT_ENABLED = '1';

/** @param {string} account @param {string} [client] @param {string} [query] */
async function list(account, client = 'myselfmd-dashboard', query = '') {
  const response = await cloudInsightsRequest(
    new Request(`https://cloud.test/api/cloud/insights${query}`),
    env,
    { subject: `subject-${account}`, client },
  );
  const text = await response.text();
  for (const id of Object.keys(people)) assert.ok(!text.includes(id), `account id leaked: ${id}`);
  return { status: response.status, body: JSON.parse(text) };
}
/** @param {string} account @param {string} [client] @returns {Promise<string[]>} */
const texts = async (account, client) =>
  (await list(account, client)).body.insights.map((/** @type {any} */ i) => i.text);

/** An owner's own record ids for one metric. @param {string} owner @param {string} metric */
async function ids(owner, metric) {
  const all = { type: 'all_available' };
  const { response } = await storeOf(owner).readAs(
    { account: owner, principal: 'person', client: { kind: 'web', id: 'web', name: 'myself.md' } },
    {
      owner,
      query: {
        schema: 'healthmd.agent_data_query',
        schema_version: 1,
        operation: {
          type: 'records',
          metrics: { type: 'explicit', metric_ids: [metric] },
          sources: all,
          dates: all,
          times: all,
          detail_level: 'common',
        },
        page: { max_items: 100, max_bytes: 1_048_576, cursor: null },
      },
    },
  );
  return response.items.map((/** @type {any} */ item) => String(item.record_id));
}
/** @param {string} text @param {Array<[string, string[]]>} cites */
const finding = (text, cites) => ({
  text,
  apps: ['health_md'],
  basis: { count: 2, of: 7, unit: 'nights' },
  inputs: cites.map(([owner, record_ids]) => ({ owner, record_ids })),
});
/** @param {string} owner @param {Record<string, unknown>} action */
const manage = (owner, action) =>
  storeOf(owner).manageShares({ account: owner, principal: 'person' }, { owner, ...action });
/** @param {string[]} categories @param {Record<string, unknown>} audience */
const share = (categories, audience) => ({
  type: 'save',
  intent: {
    audience,
    what: { type: 'some', categories, metricIds: [] },
    sensitive: [],
    from: null,
    until: null,
    detail: 'summary',
    bulkDownload: false,
  },
});

directoryDb.prepare('INSERT INTO cloud_profiles VALUES(?,?,0)').run('parent_b', 'Riley');
for (const owner of ['parent_a', 'parent_b', 'child_d']) {
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered setup
  const credential = await connect(owner, 'health_md');
  for (const date of ['2026-03-15', '2026-03-16'])
    // oxlint-disable-next-line eslint/no-await-in-loop -- ordered uploads to one store
    await upload(credential, manifestOf(healthDay(date), date), healthDay(date));
}
const aSleep = await ids('parent_a', sleep);
const aSteps = await ids('parent_a', steps);
const bSleep = await ids('parent_b', sleep);
const bSteps = await ids('parent_b', steps);
assert.ok([aSleep, aSteps, bSleep, bSteps].every((list_) => list_.length === 2));
const now = Date.now();

// ---------------------------------------------------------------- storing

await manage('parent_b', share(['sleep'], { type: 'person', account: 'parent_a' }));
const together = finding('You and {{person:1}} both sleep less on Sundays.', [
  ['parent_a', aSleep],
  ['parent_b', bSleep],
]);
assert.equal(
  await storeInsights(
    env,
    'parent_a',
    [
      finding('Own sleep.', [['parent_a', aSleep]]),
      together,
      finding('Own steps.', [['parent_a', aSteps]]),
      // Refused: not shared, no such record, a name token with nobody behind it, malformed.
      finding('Riley’s steps.', [['parent_b', bSteps]]),
      finding('Invented.', [['parent_a', ['r_no_such_record']]]),
      finding('{{person:2}}', [['parent_b', bSleep]]),
      finding('No citation.', []),
      { text: 'Not a finding.' },
    ],
    now,
  ),
  3,
);
assert.equal(await storeInsights(env, 'not_an_account', [together], now), 0);

// ---------------------------------------------------------------- viewing

const named = 'You and Riley both sleep less on Sundays.';
assert.deepEqual(await texts('parent_a'), ['Own sleep.', named, 'Own steps.']);
assert.deepEqual(await texts('parent_a', agent), ['Own sleep.', named, 'Own steps.']);
assert.deepEqual(await texts('parent_b'), [], 'someone else’s insights are never listed');
{
  const { body } = await list('parent_a', undefined, '?limit=2');
  assert.equal(body.insights.length, 2);
  assert.equal(body.insights[0].basis, 'Based on 2 of the last 7 nights · 2 records cited');
  assert.match(body.insights[1].basis, /4 records cited · Uses data shared by Riley · hidden if/);
  assert.equal(body.insights[1].people[0].name, 'Riley');
  assert.equal(body.insights[0].created_at, new Date(now).toISOString());
}
assert.equal((await list('parent_a', undefined, '?limit=0')).status, 400);
assert.deepEqual((await list('nobody')).body.insights, []);

// MCP: the same list, and always an agent even when it claims to be the dashboard.
/** @param {string} account @param {string|null} client @param {string} [name] @param {unknown} [input] */
const overMcp = async (account, client, name = 'myselfmd_list_insights', input = {}) => {
  /** @type {Map<string, any>} */
  const tools = new Map();
  registerCloudInsightTools(
    env,
    {
      registerTool: (/** @type {string} */ id, /** @type {any} */ spec, /** @type {any} */ run) =>
        tools.set(id, { spec, run }),
    },
    `subject-${account}`,
    client,
  );
  const tool = tools.get(name);
  return (await tool.run(tool.spec.inputSchema.parse(input))).structuredContent;
};
assert.deepEqual(await overMcp('parent_a', agent), (await list('parent_a')).body);

// Deferred (owner decision, 24 December 2026): without the flag nothing stored shows, to anyone.
{
  const [{ id }] = (await list('parent_a')).body.insights;
  /** @type {any} */ (env).IN_APP_AGENT_ENABLED = undefined;
  for (const query of ['', `/${id}`, '/run', '?limit=0'])
    for (const client of ['myselfmd-dashboard', agent]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- a few quick checks
      const off = await list('parent_a', client, query);
      assert.deepEqual([off.status, off.body.error], [403, 'not_available']);
    }
  registerCloudInsightTools(
    env,
    { registerTool: () => assert.fail('no tool while it is off') },
    'subject-parent_a',
    agent,
  );
  /** @type {any} */ (env).IN_APP_AGENT_ENABLED = '1';
}

// One insight: the list's own item, and what its records are.
/** @param {string} account @param {string} id @param {string} [client] */
const one = (account, id, client) => list(account, client, `/${id}`);
const [own, shared] = (await list('parent_a')).body.insights;
const detail = await one('parent_a', shared.id);
const { sources, note, ...item } = detail.body;
assert.deepEqual(item, shared, 'the same words as in the list');
assert.match(note, /not medical advice/);
const cited = {
  app: 'health_md',
  metric_ids: [sleep],
  records: 2,
  first_date: '2026-03-15',
  last_date: '2026-03-16',
};
assert.deepEqual(sources, [
  { person: null, ...cited },
  { person: shared.people[0], ...cited },
]);
assert.deepEqual(
  await overMcp('parent_a', agent, 'myselfmd_get_insight', { id: shared.id }),
  detail.body,
  'same over MCP',
);
// Seeing what a relative's records are is a read of theirs: it is in their log, and not in one's own.
/** @param {string} account */
const reads = async (account) =>
  /** @type {any} */ (await manage(account, { type: 'access_log' })).entries;
const before = { own: (await reads('parent_a')).length, theirs: (await reads('parent_b')).length };
await one('parent_a', own.id);
await one('parent_a', shared.id);
assert.equal((await reads('parent_a')).length, before.own, 'their own data isn’t logged');
const log = await reads('parent_b');
assert.equal(log.length, before.theirs + 1);
const [{ viewer: seenBy, operation, categories, firstDate, lastDate, records, shareIds }] = log;
assert.deepEqual(
  { seenBy, operation, categories, firstDate, lastDate, records, shares: shareIds.length },
  {
    seenBy: 'parent_a',
    operation: 'catalog',
    categories: ['sleep'],
    firstDate: cited.first_date,
    lastDate: cited.last_date,
    records: 2,
    shares: 1,
  },
);
// One of its records is gone: nobody sees it, so nobody's log says they did.
storeOf('parent_a').saveInsights(
  'parent_a',
  [
    {
      insight_id: 'ins_broken',
      finding: { text: 'Gone.', apps: ['health_md'], basis: { count: 2, of: null, unit: 'days' } },
      inputs: [
        { owner: 'parent_b', record_ids: await ids('parent_b', sleep) },
        { owner: 'parent_a', record_ids: ['no-such-record'] },
      ],
    },
  ],
  now - 86_400_000,
);
const beforeBroken = (await reads('parent_b')).length;
assert.equal((await one('parent_a', 'ins_broken')).status, 404);
assert.equal((await reads('parent_b')).length, beforeBroken);
/** Every refusal is this one, so it tells nobody whether an insight exists.
 * @param {string} account @param {string} id @param {string} why @param {string} [client] */
const absent = async (account, id, why, client) =>
  assert.deepEqual(
    await one(account, id, client),
    { status: 404, body: { error: 'not_found' } },
    why,
  );
await absent('parent_a', 'ins_no-such-id', 'unknown');
await absent('parent_b', shared.id, 'someone else’s, though it cites their data');
await absent('nobody', own.id, 'no account');

// Off below the age of digital consent: nothing is stored, and a row that is there isn't shown.
const childSleep = await ids('child_d', sleep);
const childs = finding('Child’s own.', [['child_d', childSleep]]);
assert.equal(await storeInsights(env, 'child_d', [childs], now), 0);
const { inputs, ...childFinding } = childs;
storeOf('child_d').saveInsights(
  'child_d',
  [{ insight_id: 'ins_child', finding: childFinding, inputs }],
  now,
);
assert.deepEqual(await texts('child_d'), []);
assert.deepEqual((await overMcp('child_d', 'myselfmd-dashboard')).insights, []);
await absent('child_d', 'ins_child', 'below the age');
await absent('child_d', 'ins_child', 'below the age, their assistant', agent);
directoryDb.exec("UPDATE family_members SET consent_age_reached=1 WHERE account_id='child_d'");
assert.deepEqual(await texts('child_d'), ['Child’s own.'], 'shown from that age on');

// ---------------------------------------------------------------- hiding and losing access

directoryDb.prepare('INSERT INTO shared_hidden VALUES(?,?)').run('parent_a', 'parent_b');
assert.deepEqual(await texts('parent_a'), ['Own sleep.', 'Own steps.'], 'hidden from my view');
await absent('parent_a', shared.id, 'hidden from my view');
directoryDb.exec('DELETE FROM shared_hidden');
await manage('parent_b', { type: 'stop_all' });
assert.deepEqual(await texts('parent_a'), ['Own sleep.', 'Own steps.'], 'stopped share');
await absent('parent_a', shared.id, 'stopped share');
assert.equal((await one('parent_a', own.id)).status, 200, 'their own stays');
// A hidden finding doesn't use up the page.
assert.equal((await list('parent_a', undefined, '?limit=2')).body.insights.length, 2);
await manage('parent_b', share(['activity'], { type: 'person', account: 'parent_a' }));
assert.deepEqual(await texts('parent_a'), ['Own sleep.', 'Own steps.'], 'shares something else');
await manage('parent_b', share(['sleep'], { type: 'person', account: 'parent_a' }));
assert.deepEqual(await texts('parent_a'), ['Own sleep.', named, 'Own steps.'], 'shared again');

// Deleting cited records removes the text itself from the owner's store, not just the view.
await storeOf('parent_a').deleteData({ type: 'metrics', metricIds: [steps] }, 'parent_a', now);
assert.deepEqual(
  storeOf('parent_a')
    .storedInsights('parent_a')
    .map((/** @type {any} */ i) => i.finding.text),
  ['Own sleep.', together.text],
);
await storeOf('parent_b').deleteData({ type: 'all' }, 'parent_b', now);
assert.deepEqual(await texts('parent_a'), ['Own sleep.'], 'the other person deleted their data');
await absent('parent_a', shared.id, 'the other person deleted their data');
await storeOf('parent_a').deleteData({ type: 'all' }, 'parent_a', now);
assert.deepEqual(storeOf('parent_a').storedInsights('parent_a'), []);

// Findings are kept 12 weeks.
const week = 7 * 86_400_000;
await storeInsights(env, 'child_d', [], now + 11 * week);
assert.deepEqual(await texts('child_d'), ['Child’s own.']);
await storeInsights(env, 'child_d', [], now + 13 * week);
assert.deepEqual(await texts('child_d'), []);

console.log('insights verified: stored with citations, checked on every view, removed on delete');
