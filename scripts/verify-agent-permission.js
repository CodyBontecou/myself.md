// The one-time permission before anything goes to a model provider, and its off switch
// (worker/cloud/agent-permission.js): who may give it, what they agreed to, and that it ends.
// Synthetic accounts only.
import assert from 'node:assert/strict';
import { permissionText, permissionVersion } from '../core/agent-permission.js';
import { env, storeOf, workerModule } from './cloud-world.js';

/** @type {any} */ (env).IN_APP_AGENT_ENABLED = '1';

const { cloudAgentPermissionRequest, registerCloudAgentPermissionTools } = await workerModule(
  '../worker/cloud/agent-permission.js',
);
/** @param {string} account @param {unknown} [body] @param {string} [client] */
async function call(account, body, client = 'myselfmd-dashboard') {
  const response = await cloudAgentPermissionRequest(
    new Request(
      'https://cloud.test/api/cloud/agent/permission',
      body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) },
    ),
    env,
    { subject: `subject-${account}`, client },
  );
  return { status: response.status, body: await response.json() };
}
/** @param {string} account @param {string} name */
async function tool(account, name) {
  /** @type {Map<string, any>} */
  const tools = new Map();
  registerCloudAgentPermissionTools(
    env,
    {
      registerTool: (/** @type {string} */ id, /** @type {any} */ _spec, /** @type {any} */ run) =>
        tools.set(id, run),
    },
    `subject-${account}`,
    'myselfmd-dashboard',
  );
  return (await tools.get(name)()).structuredContent;
}

assert.equal((await call('parent_a')).body.status, 'not_available', 'no model');
env.MODEL_STAND_IN = '1';
const before = (await call('parent_a')).body;
assert.deepEqual(
  [before.allowed, before.status, before.agreed_at, before.turned_off_at],
  [false, 'needs_permission', null, null],
);
const { provider, version } = before;
const agree = { allow: true, provider, version };

// Only the person, for themself, to what they were shown.
const byAssistant = await call('parent_a', agree, 'some-assistant');
assert.deepEqual([byAssistant.status, byAssistant.body.error], [403, 'handoff_required']);
assert.match(byAssistant.body.manage_url, /\/dashboard\/agents$/);
for (const shown of [
  { ...agree, provider: 'Another company' },
  { ...agree, version: '2020-01-01' },
])
  // oxlint-disable-next-line eslint/no-await-in-loop -- two quick checks
  assert.equal((await call('parent_a', shown)).status, 409);
for (const wrong of [{ allow: true }, { allow: 'yes' }, { ...agree, account: 'parent_b' }, null])
  // oxlint-disable-next-line eslint/no-await-in-loop -- a few quick checks
  assert.equal((await call('parent_a', wrong)).status, 400);
assert.equal((await call('child_d', agree)).body.error, 'not_available', 'not a child');
assert.equal(
  (await call('friend_e', agree)).body.error,
  'not_in_region',
  'not around the EU block',
);
assert.equal((await call('nobody', agree)).status, 404);
assert.equal((await call('parent_a')).body.allowed, false, 'none of these turned it on');

const on = await call('parent_a', agree);
assert.deepEqual([on.status, on.body.allowed, on.body.status], [200, true, 'ready']);
assert.ok(on.body.agreed_at);
assert.equal((await call('parent_b')).body.allowed, false, 'one account only');
assert.deepEqual(await tool('parent_a', 'myselfmd_agent_permission'), on.body, 'same over MCP');

// Another company has to ask again: the stand-in's permission doesn't count for Claude.
env.MODEL_STAND_IN = undefined;
env.ANTHROPIC_API_KEY = 'synthetic-key';
const claude = (await call('parent_a')).body;
assert.deepEqual([claude.allowed, claude.provider], [false, 'Anthropic']);
assert.ok(claude.text.body[0].includes('Anthropic'));
env.MODEL_STAND_IN = '1';

// Off, by the person or their assistant; only the person turns it on again.
const off = await tool('parent_a', 'myselfmd_turn_off_agent');
assert.deepEqual([off.allowed, off.status], [false, 'needs_permission']);
assert.ok(off.turned_off_at);
const endedAt = storeOf('parent_a').agentPermission('parent_a').ended;
assert.equal((await call('parent_a', { allow: false })).status, 200, 'off twice is fine');
assert.equal(storeOf('parent_a').agentPermission('parent_a').ended, endedAt);
const again = (await call('parent_a', agree)).body;
assert.deepEqual([again.allowed, again.turned_off_at], [true, null]);

// Agreeing to insights alone wouldn't cover questions: other words, and another version.
assert.deepEqual([again.ask_enabled, again.insights_enabled], [true, true]);
assert.match(again.text.title, /Ask your data/);
assert.match(again.text.body.join(' '), /This also covers what you share/);
assert.doesNotMatch(JSON.stringify(permissionText(null, false)), /question|Ask your data/i);
assert.notEqual(permissionVersion(false), permissionVersion(true));

// Deferred (owner decision, 24 December 2026): without the flag nobody can turn it on, no tool
// speaks of it, and someone who agreed before can still take it back.
/** @type {any} */ (env).IN_APP_AGENT_ENABLED = undefined;
const deferred = (await call('parent_a')).body;
assert.deepEqual(
  [deferred.allowed, deferred.status, deferred.ask_enabled, deferred.insights_enabled],
  [false, 'not_available', false, false],
);
assert.deepEqual((await call('parent_a', agree)).body.error, 'not_available');
for (const name of ['myselfmd_agent_permission', 'myselfmd_turn_off_agent'])
  // oxlint-disable-next-line eslint/no-await-in-loop -- two quick checks
  await assert.rejects(tool('parent_a', name));
assert.ok((await call('parent_a', { allow: false })).body.turned_off_at);
console.log('agent permission verified: who may give it, for whom, to what, and its end');
