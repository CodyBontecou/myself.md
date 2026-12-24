// "Ask your data" (worker/cloud/ask.js) on the real CloudStore and Read API with a stand-in for
// the model: who may ask, what is read, what leaves for the model, what is shown, and the monthly
// allowance. Synthetic accounts and fictional values only.
import assert from 'node:assert/strict';
import { answerAllowed, isUrgent } from '../core/ask-data.js';
import { shiftDate } from '../core/daily-names.js';
import {
  connect,
  directoryDb,
  env,
  manifestOf,
  storeOf,
  turnOnAgent,
  upload,
  workerModule,
} from './cloud-world.js';

const { cloudAskRequest } = await workerModule('../worker/cloud/ask.js');
const { standInModel: model } = await workerModule('../worker/cloud/model.js');
const today = new Date().toISOString().slice(0, 10);

/** Constant days, so every average is known. @param {string} account @param {number} hours */
async function sendDays(account, hours) {
  const credential = await connect(account, 'health_md');
  for (let back = 14; back > 0; back -= 1) {
    const date = shiftDate(today, -back);
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        schema: 'healthmd.health_data',
        schema_version: 8,
        date,
        activity: { steps: 7000 },
        sleep: { totalDuration: hours * 3600 },
        symptoms: { headache: 4 },
      }),
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- ordered uploads to one store
    await upload(credential, manifestOf(bytes, date), bytes);
  }
}
await sendDays('parent_a', 7);
await sendDays('parent_b', 6);
await sendDays('child_d', 9);
const name = directoryDb.prepare('INSERT INTO cloud_profiles VALUES(?,?,0)');
name.run('parent_b', 'Riley');
name.run('child_d', 'Sam');
const store = storeOf('parent_b');
const riley = { account: 'parent_b', principal: 'person' };
const shareSleep = () =>
  store.manageShares(riley, {
    owner: 'parent_b',
    type: 'save',
    intent: {
      audience: { type: 'person', account: 'parent_a' },
      what: { type: 'some', categories: ['sleep'], metricIds: [] },
      sensitive: [],
      from: null,
      until: null,
      detail: 'summary',
      bulkDownload: false,
    },
  });
await shareSleep();
/** @param {string} owner @returns {Promise<any[]>} */
const log = async (owner) =>
  (
    await storeOf(owner).manageShares(
      { account: owner, principal: 'person' },
      { owner, type: 'access_log', limit: 50 },
    )
  ).entries;

/** @type {string[]} */
let lines = [];
/** @param {string} account @param {unknown} question @param {string} [client] */
async function ask(account, question, client = 'myselfmd-dashboard') {
  lines = [];
  const original = console.log;
  console.log = (/** @type {unknown} */ line) => lines.push(String(line));
  try {
    const response = await cloudAskRequest(
      new Request('https://cloud.test/api/cloud/agent/ask', {
        method: 'POST',
        body: JSON.stringify({ question }),
      }),
      env,
      { subject: `subject-${account}`, client },
    );
    return { status: response.status, body: await response.json() };
  } finally {
    console.log = original;
  }
}

// ---------------------------------------------------------------- who may ask

// Off unless the flag is set, whatever else is ready (owner decision, 24 December 2026).
{
  const off = await ask('parent_a', 'How is my sleep?');
  assert.deepEqual([off.status, off.body.error], [403, 'not_available']);
}
/** @type {any} */ (env).IN_APP_AGENT_ENABLED = '1';
assert.equal((await ask('parent_a', 'How is my sleep?')).status, 503, 'no provider is connected');
env.MODEL_STAND_IN = '1';
const standIn = model.ask;
/** @type {any[]} */
let sent = [];
model.ask = (/** @type {any} */ request) => {
  sent.push(request);
  return standIn(request);
};
assert.equal((await ask('parent_a', 'How is my sleep?', 'some-assistant')).status, 403);
{
  const before = await ask('parent_a', 'How is my sleep?');
  assert.deepEqual([before.status, before.body.error], [403, 'permission_needed']);
}
assert.equal((await ask('child_d', 'How is my sleep?')).status, 403, 'off for a child');
assert.equal((await ask('nobody', 'How is my sleep?')).status, 404);
assert.equal((await ask('stranger_g', 'How is my sleep?')).body.error, 'no_plan');
for (const question of ['', ' ', 'x'.repeat(501), 7])
  // oxlint-disable-next-line eslint/no-await-in-loop -- in turn, as the log is captured
  assert.equal((await ask('parent_a', question)).status, 400);
{
  const { body } = await ask('parent_a', 'I have chest pain, is my resting heart rate ok?');
  assert.match(body.paragraphs[0], /emergency number/);
  assert.deepEqual(body.citations, []);
}
assert.equal(sent.length, 0, 'none of these reached a model');
turnOnAgent('parent_a');
assert.equal((await log('parent_b')).length, 0, 'or read anything of Riley’s');
// Riley shares, but hasn't agreed to the company: not offered, read or sent.
{
  const { body } = await ask('parent_a', 'Did Riley get more sleep than me?');
  assert.match(body.paragraphs[0], /^I can’t use data from Riley here/);
  assert.match(body.items.join(), /^Your average sleep/);
  assert.ok(sent.length > 0 && !/Riley|6 h/.test(JSON.stringify(sent)));
  assert.equal((await log('parent_b')).length, 0);
  turnOnAgent('parent_b');
}

// ---------------------------------------------------------------- an answer

{
  const { status, body } = await ask('parent_a', 'What was my sleep over the last 7 nights?');
  assert.equal(status, 200);
  assert.match(
    body.items[0],
    /^Your average sleep over the last 7 nights was 7 h \(7 nights with data\)/,
  );
  assert.deepEqual(body.citations, [{ app: 'health_md', label: 'sleep · 7 nights' }]);
  assert.equal(body.caveat, 'Patterns in your data, not medical advice.');
  assert.equal((await log('parent_b')).length, 0, 'a question about yourself reads only you');
}
{
  sent = [];
  const { body } = await ask(
    'parent_a',
    'Did Riley get more sleep than me? And Sam? Any headache?',
  );
  const text = body.items.join('\n');
  assert.match(text, /Riley’s average sleep over the last 28 nights was 6 h/);
  assert.match(text, /Your average sleep .* was 7 h/);
  assert.ok(
    body.citations.some((/** @type {any} */ { label }) => label === 'Riley’s sleep · 14 nights'),
  );
  assert.ok(!/9 h|headache/i.test(text), 'no child’s data and nothing sensitive');
  const out = JSON.stringify(sent);
  assert.ok(
    !/Riley|parent_|child_d|9 h/.test(out),
    'no names, account ids or a child’s values leave',
  );
  assert.equal(JSON.parse(sent[0].input).people.length, 1, 'a child isn’t offered');
  assert.equal(lines.length, 1);
  assert.ok(!/Riley|sleep|parent_|7 h/.test(lines[0] ?? ''), 'the log has counts only');
  const [entry, ...rest] = await log('parent_b');
  assert.equal(rest.length, 0);
  assert.equal(entry.clientKind, 'in_app_agent');
  assert.equal(entry.principal, 'agent');
  assert.deepEqual(entry.categories, ['sleep']);
}
{
  const { body } = await ask('parent_a', 'How many steps did Riley take?');
  assert.ok(!JSON.stringify(body).includes('Riley’s'), 'steps aren’t shared');
}
assert.match(
  (await ask('parent_a', 'What is the weather?')).body.paragraphs[0],
  /You can ask me about/,
);

// ---------------------------------------------------------------- data stored in the EU

{
  await sendDays('friend_e', 5);
  name.run('friend_e', 'Dana');
  await storeOf('friend_e').manageShares(
    { account: 'friend_e', principal: 'person' },
    {
      owner: 'friend_e',
      type: 'save',
      intent: {
        audience: { type: 'person', account: 'parent_a' },
        what: { type: 'some', categories: ['sleep'], metricIds: [] },
        sensitive: [],
        from: null,
        until: null,
        detail: 'summary',
        bulkDownload: false,
      },
    },
  );
  sent = [];
  turnOnAgent('friend_e');
  const own = await ask('friend_e', 'How is my sleep?');
  assert.deepEqual([own.status, own.body.error], [403, 'not_in_region']);
  assert.equal(sent.length, 0, 'not even the question leaves');

  // A US relative is still used; the EU one is neither offered, named, read nor cited.
  const { body } = await ask('parent_a', 'Compare my sleep with Riley and Dana');
  assert.match(body.paragraphs[0], /^I can’t use data from Dana here/);
  assert.match(body.items.join(), /Riley’s average sleep/);
  assert.ok(!/Dana|5 h/.test(JSON.stringify([body.items, body.citations])));
  const out = JSON.stringify(sent);
  assert.ok(!/Dana|friend_e|5 h/.test(out), 'nor sent');
  assert.deepEqual(JSON.parse(sent[0].input).people, ['{{person:1}}']);

  // Even when the model asks for them.
  const dana = '{{person:2}}';
  const recorded = model.ask;
  const askingForDana = async (/** @type {any} */ request) => {
    sent.push(request);
    return { ...(await standIn(request)), output: { topics: ['sleep'], people: [dana], days: 7 } };
  };
  Object.assign(model, { ask: askingForDana });
  sent = [];
  const only = (await ask('parent_a', 'How did Dana sleep?')).body;
  assert.equal(sent.length, 1);
  assert.match(JSON.parse(sent[0].input).question, /\{\{person:2\}\}/);
  assert.equal(only.paragraphs.length, 1);
  assert.match(only.paragraphs[0], /^I can’t use data from Dana here/);
  assert.deepEqual(only.citations, []);
  Object.assign(model, { ask: recorded });
  assert.ok(
    (await log('friend_e')).every((/** @type {any} */ entry) => entry.principal !== 'agent'),
    'nothing of theirs was read',
  );
}

// Names of people who don't share, or were hidden, stay here too.
{
  name.run('teen_c', 'Morgan');
  directoryDb.prepare('INSERT INTO shared_hidden VALUES(?,?)').run('parent_a', 'friend_e');
  sent = [];
  const { body } = await ask('parent_a', 'Do I sleep more than Morgan and Dana?');
  assert.match(body.paragraphs[0], /^I can’t use data from (Morgan or Dana|Dana or Morgan) here/);
  assert.match(body.items[0], /^Your average sleep/);
  assert.ok(sent.length > 0 && !/Morgan|Dana/.test(JSON.stringify(sent)));
  directoryDb.exec('DELETE FROM shared_hidden');
}

// ---------------------------------------------------------------- a model that misbehaves

/** The next answer's words. @param {string} text */
const words = (text) => {
  model.ask = async (/** @type {any} */ request) =>
    JSON.parse(request.input).facts
      ? { ...(await standIn(request)), output: { paragraphs: [text], items: [] } }
      : standIn(request);
};
for (const text of [
  'You slept 9 h.',
  'This may be insomnia.',
  'You slept less because of your phone.',
  'Better than {{person:2}}.',
  '',
]) {
  words(text);
  // oxlint-disable-next-line eslint/no-await-in-loop -- in turn, as the log is captured
  const { body } = await ask('parent_a', 'How is my sleep?');
  assert.equal(body.paragraphs[0], 'Here is what your data shows:', text);
  assert.match(body.items[0], /7 h/);
}
words('You averaged 7 h of sleep.');
assert.deepEqual((await ask('parent_a', 'How is my sleep?')).body.paragraphs, [
  'You averaged 7 h of sleep.',
]);
{
  const fact = /** @type {any} */ ({
    who: 'you',
    period: 'the last 28 nights',
    highest: '8 h 5 min on the night of Wednesday 9 December',
  });
  assert.ok(answerAllowed(['8 h 5 min on 9 December'], [fact]));
  for (const text of ['9 h', '9 times', '8 h', '28 h', '5 min'])
    assert.ok(!answerAllowed([text], [fact]), text);
}
assert.ok(isUrgent('I can’t breathe') && !isUrgent('How is my breathing at night?'));

// One night is singular, in the sentence and in the citation.
{
  const { factOf } = await import('../core/ask-data.js');
  const { measures } = await import('../core/insight-patterns.js');
  const sleep = /** @type {any} */ (measures.sleep);
  const series = {
    owner: 'x',
    measure: sleep,
    days: new Map([['2026-12-20', { value: 25_200, records: ['r'] }]]),
  };
  const week = factOf(series, 'you', '2026-12-20', 7)?.fact;
  assert.equal(week?.with_data, '1 night');
  assert.equal(
    week?.plain,
    'Your average sleep over the last 7 nights was 7 h (1 night with data).',
  );
  assert.equal(factOf(series, 'you', '2026-12-20', 1)?.fact.period, 'the last night');
  assert.ok(week && answerAllowed(['7 h, with 1 night of data'], [week]));
  assert.ok(week && !answerAllowed(['1 h'], [week]), 'a count isn’t an amount');
}

// A plan with things that don't exist is cut to what does.
model.ask = async (/** @type {any} */ request) =>
  JSON.parse(request.input).topics
    ? {
        ...(await standIn(request)),
        output: { topics: ['sleep', 'symptoms'], people: ['you', '{{person:9}}'], days: 9999 },
      }
    : standIn(request);
assert.match((await ask('parent_a', 'How is my sleep?')).body.items[0], /over the last 56 nights/);

// Turned off between the plan and the answer: the facts, with the values, are never sent.
{
  /** @type {any[]} */
  const got = [];
  model.ask = async (/** @type {any} */ request) => {
    got.push(JSON.parse(request.input));
    storeOf('parent_a').endAgentPermission('parent_a', Date.now());
    return standIn(request);
  };
  assert.equal((await ask('parent_a', 'How is my sleep?')).status, 503);
  assert.equal(got.length, 1);
  assert.ok(got[0].topics && !got[0].facts);
  turnOnAgent('parent_a');
}

// The same when Riley turns theirs off in between.
{
  /** @type {any[]} */
  const got = [];
  model.ask = async (/** @type {any} */ request) => {
    got.push(JSON.parse(request.input));
    store.endAgentPermission('parent_b', Date.now());
    return standIn(request);
  };
  assert.equal((await ask('parent_a', 'How is Riley’s sleep?')).status, 503);
  assert.ok(got.length === 1 && !got[0].facts);
  turnOnAgent('parent_b');
}

// Riley stops sharing while the model writes: nothing of it is shown.
model.ask = async (/** @type {any} */ request) => {
  if (JSON.parse(request.input).facts)
    await store.manageShares(riley, { owner: 'parent_b', type: 'stop_all' });
  return standIn(request);
};
{
  const { status, body } = await ask('parent_a', 'How is Riley’s sleep?');
  assert.equal(status, 503, JSON.stringify(body));
  assert.ok(!JSON.stringify(body).includes('6 h'));
}

// ---------------------------------------------------------------- the monthly allowance

const month = today.slice(0, 7);
const used = () =>
  Number(
    storeOf('parent_a').sql.exec('SELECT asks FROM agent_use WHERE month=?', month).one().asks,
  );
{
  const before = used();
  model.ask = async () => {
    throw new Error('How is my sleep?');
  };
  assert.equal((await ask('parent_a', 'How is my sleep?')).status, 503);
  assert.ok(!lines.join('').includes('How is'), 'a provider’s message isn’t logged');
  assert.equal(used(), before, 'a question that failed doesn’t count');
  model.ask = async () => ({
    output: null,
    usage: { model: 'x', input_tokens: 9, output_tokens: 9 },
  });
  assert.equal((await ask('parent_a', 'How is my sleep?')).status, 503);
  assert.match(lines.join(''), /"output_tokens":9/, 'its cost is logged');
  assert.equal(used(), before + 1, 'one that was paid for does');
  model.ask = standIn;
  while (used() < 100) storeOf('parent_a').takeAsk('parent_a', month, 100);
  const { status, body } = await ask('parent_a', 'How is my sleep?');
  assert.equal(status, 429);
  assert.match(body.message, /this month’s questions/);
  assert.equal(used(), 100);
}
console.log('ask verified: who may ask, reads, wording, sharing rechecked, allowance');
