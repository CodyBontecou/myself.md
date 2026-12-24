// Claude behind modelFor (worker/cloud/model.js, claude.js), with a stand-in for its HTTP API:
// where it may run, what is sent, and that only a complete answer is used. No network, no key.
import assert from 'node:assert/strict';
import { env, storeOf, turnOnAgent, workerModule } from './cloud-world.js';

const { modelFor, regionsTaken } = await workerModule('../worker/cloud/model.js');
const key = 'synthetic-key';
const us = { accountId: 'parent_a', region: 'us' };
const eu = { accountId: 'friend_e', region: 'eu' };
const staging = { ...env, PUBLIC_URL: 'https://staging.test', ANTHROPIC_API_KEY: key };
// Off unless the flag is set, whatever else is (owner decision, 24 December 2026).
assert.equal(await modelFor(staging, us), null);
assert.equal(await modelFor({ ...staging, MODEL_STAND_IN: '1' }, us), null);
// The permission check reads the same flag.
/** @type {any} */ (env).IN_APP_AGENT_ENABLED = '1';
Object.assign(staging, { IN_APP_AGENT_ENABLED: '1' });

for (const place of [
  { PUBLIC_URL: 'https://myself.md' },
  { PUBLIC_URL_ALIASES: 'https://other.test,https://myself.md' },
])
  // oxlint-disable-next-line eslint/no-await-in-loop -- two quick checks
  assert.equal(await modelFor({ ...staging, ...place, MODEL_STAND_IN: '1' }, us), null);
assert.equal(
  await modelFor({ ...staging, ANTHROPIC_API_KEY: undefined }, us),
  null,
  'no key, no model',
);

// Data stored in the EU goes to no model, whatever is configured.
assert.equal(await modelFor(staging, eu), null);
assert.equal(await modelFor({ ...staging, MODEL_STAND_IN: '1' }, eu), null);
assert.deepEqual(regionsTaken('eu'), []);
assert.deepEqual(regionsTaken('us'), ['us'], 'an EU relative’s data doesn’t go to a US account’s');

/** @type {{url:string, headers:Headers, body:any}[]} */
let sent = [];
/** @type {() => Response} */
let reply = () => new Response();
const fakeFetch = async (/** @type {any} */ url, /** @type {any} */ init) => {
  sent.push({
    url: String(url),
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)),
  });
  return reply();
};
// Not `globalThis.fetch =`: that would change fetch's type in every script.
Object.assign(globalThis, { fetch: fakeFetch });
/** @param {Record<string, unknown>} changes */
const message = (changes) => () =>
  Response.json({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-6',
    content: [
      { type: 'thinking', thinking: '', signature: 's' },
      { type: 'text', text: '{"a":1}' },
    ],
    stop_reason: 'end_turn',
    usage: { input_tokens: 10, output_tokens: 5 },
    ...changes,
  });

// The stand-in wins when both are set, so staging can hold a key without using it.
const standIn = await modelFor({ ...staging, MODEL_STAND_IN: '1' }, us);
assert.equal(standIn.provider, null);
const model = await modelFor(staging, us);
assert.equal(model.provider, 'Anthropic');
const schema = { type: 'object', properties: {}, additionalProperties: false };
/** @param {{accountId:string, region:string}[]} about */
const askAbout = (about) =>
  model.ask({ about, system: 'Rules', input: '{"q":1}', schema, maxOutputTokens: 4000 });
const ask = () => askAbout([]);

// Nothing is sent without permission for this company: the stand-in's doesn't count, nor older words.
await assert.rejects(ask, /No permission/);
turnOnAgent('parent_a');
await assert.rejects(ask, /No permission/);
storeOf('parent_a').giveAgentPermission('parent_a', 'Anthropic', '2020-01-01', Date.now());
await assert.rejects(ask, /No permission/);
turnOnAgent('parent_a', 'Anthropic');
storeOf('parent_a').endAgentPermission('parent_a', Date.now());
await assert.rejects(ask, /No permission/, 'turned off between two requests');
turnOnAgent('parent_a', 'Anthropic');
// Nor anything about someone else without theirs: none, the stand-in's, older words, or ended.
{
  const about = [{ accountId: 'parent_b', region: 'us' }];
  const relative = storeOf('parent_b');
  await assert.rejects(askAbout(about), /No permission/);
  turnOnAgent('parent_b');
  await assert.rejects(askAbout(about), /No permission/);
  relative.giveAgentPermission('parent_b', 'Anthropic', '2020-01-01', Date.now());
  await assert.rejects(askAbout(about), /No permission/);
  turnOnAgent('parent_b', 'Anthropic');
  relative.endAgentPermission('parent_b', Date.now());
  await assert.rejects(askAbout(about), /No permission/);
  assert.equal(sent.length, 0);
  turnOnAgent('parent_b', 'Anthropic');
  reply = message({});
  await askAbout(about);
  assert.equal(sent.length, 1);
  assert.ok(!JSON.stringify(sent[0]?.body).includes('parent_b'), 'nor who it is about');
  sent = [];
}

reply = message({});
assert.deepEqual(await ask(), {
  output: { a: 1 },
  usage: { model: 'claude-opus-5-6', input_tokens: 10, output_tokens: 5 },
});
{
  const [{ url, headers, body } = assert.fail('nothing sent')] = sent;
  assert.match(url, /^https:\/\/api\.anthropic\.com\/v1\/messages/);
  assert.equal(headers.get('authorization'), `Bearer ${key}`);
  assert.deepEqual(body, {
    model: 'claude-opus-5-6',
    max_tokens: 4000,
    system: 'Rules',
    messages: [{ role: 'user', content: '{"q":1}' }],
    output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
    fallbacks: 'default',
  });
  assert.ok(!JSON.stringify([...headers, body]).includes('parent_a'), 'no account id');
}

// Billed, but unusable.
for (const changes of [
  { stop_reason: 'refusal', content: [] },
  { stop_reason: 'max_tokens' },
  { stop_reason: 'schema_enforcement_failed' },
  { content: [{ type: 'text', text: '{"a":' }] },
  { content: [] },
]) {
  reply = message(changes);
  // oxlint-disable-next-line eslint/no-await-in-loop -- one reply at a time
  const { output, usage } = await ask();
  assert.equal(output, null, JSON.stringify(changes));
  assert.equal(usage.output_tokens, 5);
}

// A refused first try is paid for too.
reply = message({
  model: 'claude-opus-4-8',
  usage: {
    input_tokens: 12,
    output_tokens: 6,
    iterations: [
      { type: 'message', model: 'claude-opus-5-6', input_tokens: 10, output_tokens: 1 },
      { type: 'fallback_message', model: 'claude-opus-4-8', input_tokens: 12, output_tokens: 6 },
    ],
  },
});
assert.deepEqual((await ask()).usage, {
  model: 'claude-opus-4-8',
  input_tokens: 22,
  output_tokens: 7,
});

// An error reaches the caller, after one retry, and prints nothing.
{
  /** @type {unknown[]} */
  const printed = [];
  const originals = { ...console };
  for (const level of /** @type {const} */ (['log', 'info', 'warn', 'error', 'debug']))
    console[level] = (...words) => void printed.push(words);
  sent = [];
  reply = () => Response.json({ type: 'error', error: { type: 'api_error' } }, { status: 500 });
  try {
    await assert.rejects(ask);
  } finally {
    Object.assign(console, originals);
  }
  assert.equal(sent.length, 2);
  // Node 22 prints its own notice about SQLite, at any moment.
  assert.deepEqual(
    printed.filter((words) => !String(words).includes('ExperimentalWarning')),
    [],
  );
}
console.log('model verified: where it runs, what is sent, unusable answers, usage');
