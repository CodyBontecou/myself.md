// A weekly insight run (worker/cloud/insights-job.js) on the real CloudStore and Read API with a
// stand-in for the model: what it reads, what leaves for the model, what is stored, and who is
// left out. Synthetic accounts and fictional values only.
import assert from 'node:assert/strict';
import { shiftDate } from '../core/daily-names.js';
import {
  connect,
  directoryDb,
  env,
  manifestOf,
  people,
  storeOf,
  turnOnAgent,
  upload,
  visitsManifest,
  workerModule,
} from './cloud-world.js';

const { runWeeklyInsights } = await workerModule('../worker/cloud/insights-job.js');
const { cloudInsightsRequest } = await workerModule('../worker/cloud/insights-routes.js');
const { queueWeeklyInsights, runQueuedInsights } = await workerModule(
  '../worker/cloud/insights-schedule.js',
);
const { modelFor, standInModel } = await workerModule('../worker/cloud/model.js');
const { permissionVersion } = await import('../core/agent-permission.js');
const version = permissionVersion(true);
const now = Date.now();
const today = new Date(now).toISOString().slice(0, 10);
const dates = Array.from({ length: 56 }, (_, index) => shiftDate(today, index - 56));
const bytesOf = (/** @type {unknown} */ value) => new TextEncoder().encode(JSON.stringify(value));

// ---------------------------------------------------------------- synthetic days
// Planted: screen time above 3 h goes with 1 h less sleep that night, and Sunday nights are short
// for both adults. Heavy days come two on, two off: if they alternated, every short night would come
// before a light day, and those accidental patterns could push a planted one out of the stand-in's
// five, depending on the weekday the test runs on.

const heavy = (/** @type {number} */ index) => index % 4 < 2;
const wobble = (/** @type {number} */ index) => ((index * 37) % 11) - 5;
const secretPlace = 'Synthetic Clinic';
/** @param {string} date @param {number} index @param {boolean} phone */
const sleepSeconds = (date, index, phone) =>
  27_000 -
  (phone && heavy(index) ? 3600 : 0) -
  (new Date(`${date}T00:00:00Z`).getUTCDay() === 0 ? 4500 : 0) +
  wobble(index) * 60;
/** @param {string} date @param {number} index @param {boolean} phone */
const health = (date, index, phone) =>
  bytesOf({
    schema: 'healthmd.health_data',
    schema_version: 8,
    date,
    activity: { steps: 8000 + wobble(index) * 150 },
    sleep: { totalDuration: sleepSeconds(date, index, phone) },
    symptoms: { headache: heavy(index) ? 5 : 0 },
  });
/** @param {string} date @param {number} index */
const visitsDay = (date, index) =>
  bytesOf({
    schema: 'whereday.visits',
    schema_version: 1,
    date,
    timezone: 'Etc/UTC',
    places: [
      {
        id: 'h',
        name: 'Synthetic Home',
        kind: 'home',
        latitude: 0,
        longitude: 0,
        radius_meters: 9,
      },
      { id: 'c', name: secretPlace, kind: 'other', latitude: 1, longitude: 1, radius_meters: 9 },
    ],
    visits: [
      { id: 'v1', place_id: 'h', arrivedAt: `${date}T00:00:00Z`, departedAt: `${date}T09:00:00Z` },
      {
        id: 'v2',
        place_id: 'c',
        arrivedAt: `${date}T10:00:00Z`,
        departedAt: `${date}T1${heavy(index) ? 8 : 2}:${30 + wobble(index)}:00Z`,
      },
    ],
  });
/** @param {string} date @param {number} index */
const screenDay = (date, index) =>
  bytesOf({
    format: 'screentime.md.device-day.v1',
    device: { id: 'd', name: 'Synthetic phone', platform: 'apple', kind: 'phone' },
    date,
    timezone: 'Etc/UTC',
    partial: false,
    records: Array.from({ length: 24 }, (_, hour) => ({
      type: 'applications',
      source: 'native-usage',
      start: `${date}T${String(hour).padStart(2, '0')}:00:00Z`,
      end: `${date}T${String(hour).padStart(2, '0')}:59:00Z`,
      native: {
        identifier: 'com.example.synthetic',
        displayName: 'Synthetic App',
        durationMs: ((heavy(index) ? 240 : 120) + wobble(index)) * 2500,
      },
    })),
  });
/** @param {string} account @param {boolean} phone */
async function sendHealth(account, phone) {
  const credential = await connect(account, 'health_md');
  for (const [index, date] of dates.entries()) {
    const bytes = health(date, index, phone);
    // oxlint-disable-next-line eslint/no-await-in-loop -- ordered uploads to one store
    await upload(credential, manifestOf(bytes, date), bytes);
  }
}
for (const account of ['parent_a', 'parent_b', 'child_d'])
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered setup
  await sendHealth(account, account === 'parent_a');
const whereday = await connect('parent_a', 'whereday');
const screentime = await connect('parent_a', 'screentime_md');
for (const [index, date] of dates.entries()) {
  const visited = visitsDay(date, index);
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered uploads to one store
  await upload(whereday, visitsManifest(visited, date), visited);
  const used = screenDay(date, index);
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered uploads to one store
  await upload(
    screentime,
    {
      ...visitsManifest(used, date),
      artifact_kind: 'screentime_device_day',
      artifact_schema: 'screentime.md.device-day',
    },
    used,
  );
}
directoryDb.prepare('INSERT INTO cloud_profiles VALUES(?,?,0)').run('parent_b', 'Riley');
/** @param {string} owner @param {string} actor @param {string[]} categories */
const share = (owner, actor, categories) =>
  storeOf(owner).manageShares(
    { account: actor, principal: 'person' },
    {
      owner,
      type: 'save',
      intent: {
        audience: { type: 'person', account: 'parent_a' },
        what: { type: 'some', categories, metricIds: [] },
        sensitive: [],
        from: null,
        until: null,
        detail: 'summary',
        bulkDownload: false,
      },
    },
  );
await share('parent_b', 'parent_b', ['sleep']);
/** @param {string} owner @returns {Promise<any[]>} */
const log = async (owner) =>
  (
    await storeOf(owner).manageShares(
      { account: owner, principal: 'person' },
      { owner, type: 'access_log', limit: 50 },
    )
  ).entries;
/** @param {string} account @returns {Promise<any[]>} */
async function list(account) {
  const response = await cloudInsightsRequest(
    new Request('https://cloud.test/api/cloud/insights?limit=50'),
    env,
    { subject: `subject-${account}`, client: 'myselfmd-dashboard' },
  );
  return (await response.json()).insights;
}
let runs = 0;
/** What was logged and what the model was sent, during one run. @param {string} account */
async function run(account, week = `test-${(runs += 1)}`) {
  /** @type {string[]} */
  const lines = [];
  const original = console.log;
  console.log = (/** @type {unknown} */ line) => lines.push(String(line));
  try {
    return { report: await runWeeklyInsights(env, account, now, week), lines };
  } finally {
    console.log = original;
  }
}

// ---------------------------------------------------------------- who gets a run

// Deferred (owner decision, 24 December 2026): without the flag nothing is queued, read or claimed,
// even with a model at hand, and a message queued before ends there.
{
  /** @type {string[]} */
  const done = [];
  const ready = { ...env, MODEL_STAND_IN: '1' };
  const queue = { sendBatch: () => assert.fail('queued while it is off') };
  const offMonday = Date.parse('2026-12-21T03:17:00Z');
  assert.equal(await queueWeeklyInsights({ ...ready, INSIGHTS_QUEUE: queue }, offMonday), 0);
  const original = console.log;
  /** @type {string[]} */
  const lines = [];
  console.log = (line) => lines.push(String(line));
  await runQueuedInsights(ready, {
    messages: [
      {
        body: { account: 'parent_a', week: '2026-12-21' },
        ack: () => done.push('ack'),
        retry: () => done.push('retry'),
      },
    ],
  });
  console.log = original;
  assert.deepEqual(done, ['ack']);
  const { outcome, records, model } = JSON.parse(lines[0] ?? '').insight_run;
  assert.deepEqual([outcome, records, model], ['off', 0, null]);
}
/** @type {any} */ (env).IN_APP_AGENT_ENABLED = '1';
assert.equal((await run('parent_a')).report.outcome, 'no_model', 'no provider is connected');
env.MODEL_STAND_IN = '1';
assert.equal(await modelFor({ ...env, PUBLIC_URL: 'https://myself.md' }, { region: 'us' }), null);
assert.equal(
  await modelFor({ ...env, PUBLIC_URL_ALIASES: 'https://myself.md' }, { region: 'us' }),
  null,
);
assert.equal((await run('nobody')).report.outcome, 'no_account');
assert.equal((await run('stranger_g')).report.outcome, 'no_plan');
{
  const { report } = await run('child_d');
  assert.equal(report.outcome, 'child');
  assert.equal(report.records, 0, 'nothing is read for a child');
  assert.deepEqual(await list('child_d'), []);
}

{
  const { report } = await run('parent_a');
  assert.deepEqual([report.outcome, report.records], ['no_permission', 0], 'not turned on yet');
}
turnOnAgent('parent_a');
turnOnAgent('friend_e');
// Riley shares, but hasn't agreed: nothing of theirs is read or written about, the rest still is.
/** Nothing about Riley in a run of parent_a's. @param {string} when */
async function withoutRiley(when) {
  const [reads, before] = [(await log('parent_b')).length, await list('parent_a')];
  const { report } = await run('parent_a');
  assert.deepEqual([report.outcome, report.people], ['done', 0], when);
  assert.ok(report.stored > 0, when);
  assert.equal((await log('parent_b')).length, reads, `${when}: nothing is read`);
  const known = new Set(before.map(({ id }) => id));
  const added = (await list('parent_a')).filter(({ id }) => !known.has(id));
  assert.ok(added.length > 0 && added.every(({ people: by }) => by.length === 0), when);
}
await withoutRiley('never agreed');
storeOf('parent_b').giveAgentPermission('parent_b', '', '2020-01-01', Date.now());
await withoutRiley('agreed to older words');
storeOf('parent_b').giveAgentPermission('parent_b', 'Another company', version, Date.now());
await withoutRiley('agreed to another company');
turnOnAgent('parent_b');
storeOf('parent_b').endAgentPermission('parent_b', Date.now());
await withoutRiley('turned off');
storeOf('parent_a').sql.exec('DELETE FROM insights');
turnOnAgent('parent_b');

// ---------------------------------------------------------------- a run

{
  const { report, lines } = await run('parent_a');
  assert.equal(report.outcome, 'done');
  assert.equal(report.people, 1);
  assert.ok(report.stored >= 3 && report.stored <= 5, `${report.stored} stored`);
  assert.equal(report.refused, 0);
  assert.equal(lines.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(lines[0] ?? '').insight_run), Object.keys(report));
  for (const account of Object.keys(people)) assert.ok(!lines[0]?.includes(account));

  const insights = await list('parent_a');
  assert.equal(insights.length, report.stored);
  const texts = insights.map((insight) => insight.text).join('\n');
  assert.match(texts, /nights after days with at least .* of screen time, your average sleep was/);
  assert.match(texts, /You and Riley both differ on Sunday nights/);
  assert.ok(!/headache|symptom/i.test(texts));
  const across = insights.find((insight) =>
    /of screen time, your average sleep/.test(insight.text),
  );
  assert.deepEqual(new Set(across.apps), new Set(['health_md', 'screentime_md']));
  assert.match(across.basis, /^Based on 56 of the last 56 nights · 112 records cited$/);

  // Riley's log names the reader, once, with the category and no values.
  const [entry, ...rest] = await log('parent_b');
  assert.equal(rest.length, 0);
  assert.equal(entry.clientKind, 'scheduled');
  assert.equal(entry.principal, 'agent');
  assert.deepEqual(entry.categories, ['sleep']);
  assert.equal(entry.records, 56);
}

// ---------------------------------------------------------------- what the model sees and says

/** @type {any} */
let sent;
/** Swap the stand-in's answer. @param {(patterns:any[])=>unknown} reply */
async function answering(reply) {
  const model = standInModel;
  const { ask } = model;
  model.ask = async (/** @type {any} */ request) => {
    sent = request;
    return {
      output: await reply(JSON.parse(request.input).patterns),
      usage: { model: 'test', input_tokens: 11, output_tokens: 7 },
    };
  };
  try {
    return (await run('parent_a')).report;
  } finally {
    model.ask = ask;
  }
}
{
  const before = (await list('parent_a')).length;
  const report = await answering((patterns) => ({
    findings: [
      { pattern: 'p1', text: patterns[0].plain },
      { pattern: 'p1', text: patterns[0].plain },
      { pattern: 'p2', text: 'You slept 99 h.' },
      { pattern: 'p3', text: 'This is a sleep disorder.' },
      { pattern: 'p99', text: 'Invented.' },
    ],
  }));
  assert.deepEqual([report.stored, report.refused], [1, 4]);
  assert.deepEqual([report.model, report.input_tokens, report.output_tokens], ['test', 11, 7]);
  assert.equal((await list('parent_a')).length, before + 1);
  // No names, places, apps, ids, dates or sensitive measures leave for the model.
  const everything = JSON.stringify(sent);
  for (const secret of [
    ...Object.keys(people),
    'Riley',
    secretPlace,
    'Synthetic',
    'com.example',
    'headache',
    'record_id',
    'healthmd.',
  ])
    assert.ok(!everything.includes(secret), `sent to the model: ${secret}`);
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(everything), 'a date was sent to the model');
  assert.ok(JSON.parse(sent.input).already_told.length > 0);
}
for (const reply of [
  () => ({ findings: 'nope' }),
  () => null,
  () => {
    throw new Error('provider message quoting the request');
  },
]) {
  /* oxlint-disable eslint/no-await-in-loop -- one run at a time */
  const before = (await list('parent_a')).length;
  const report = await answering(reply);
  assert.deepEqual([report.outcome, report.stored], ['model_failed', 0]);
  assert.equal((await list('parent_a')).length, before);
  /* oxlint-enable eslint/no-await-in-loop */
}
// A share that stops while the model is answering: the finding isn't stored.
{
  const report = await answering(async (patterns) => {
    await storeOf('parent_b').manageShares(
      { account: 'parent_b', principal: 'person' },
      { owner: 'parent_b', type: 'stop_all' },
    );
    const { id, plain } = patterns.find((pattern) => pattern.kind === 'together');
    return { findings: [{ pattern: id, text: plain }] };
  });
  assert.deepEqual([report.refused, report.stored], [0, 0]);
}

// ---------------------------------------------------------------- whose data is left out

await share('parent_b', 'parent_b', ['sleep']);
{
  const riley = storeOf('parent_b');
  const off = () => riley.endAgentPermission('parent_b', Date.now());
  // Turned off while the model writes: the finding about them isn't stored, the person's own is.
  const during = await answering((patterns) => {
    off();
    const own = patterns.find((pattern) => pattern.kind !== 'together');
    const both = patterns.find((pattern) => pattern.kind === 'together');
    return { findings: [both, own].map(({ id, plain }) => ({ pattern: id, text: plain })) };
  });
  assert.deepEqual([during.people, during.refused, during.stored], [1, 0, 1]);
  // Findings already written stay while the share lasts, but aren't sent again.
  assert.ok((await list('parent_a')).some(({ text }) => text.includes('Riley')));
  await answering(() => ({ findings: [] }));
  assert.ok(!sent.input.includes('{{person'), 'not even as already told');
  // Turned off after their data was read, before the request: nothing is sent.
  turnOnAgent('parent_b');
  const raw = env.CLOUD_STORES.getByName('parent_b');
  const { readAs } = raw;
  raw.readAs = async (/** @type {any[]} */ ...given) => {
    const result = await readAs.apply(raw, given);
    off();
    return result;
  };
  let asked = 0;
  const between = await answering(() => {
    asked += 1;
    return { findings: [] };
  });
  raw.readAs = readAs;
  assert.deepEqual([between.outcome, between.people, between.stored], ['model_failed', 1, 0]);
  assert.equal(asked, 0);
  turnOnAgent('parent_b');
}
await storeOf('parent_b').manageShares(
  { account: 'parent_b', principal: 'person' },
  { owner: 'parent_b', type: 'stop_all' },
);

// Data stored in the EU stays out: an EU account gets no run, and a US account's run doesn't read an
// EU relative or repeat what an earlier finding said about them.
{
  await sendHealth('friend_e', false);
  await share('friend_e', 'friend_e', ['sleep']);
  const [record] = storeOf('friend_e')
    .sql.exec(
      "SELECT l.record_id FROM record_lookup l JOIN series s ON s.series_id = l.series_id WHERE s.metric_ids LIKE '%sleep%' LIMIT 1",
    )
    .toArray();
  storeOf('parent_a').saveInsights(
    'parent_a',
    [
      {
        insight_id: 'ins_before_the_block',
        finding: {
          text: '{{person:1}} slept 6 h 6 min.',
          apps: ['health_md'],
          basis: { count: 1, of: null, unit: 'nights' },
        },
        inputs: [{ owner: 'friend_e', record_ids: [String(record?.record_id)] }],
      },
    ],
    now,
  );
  const shown = (await list('parent_a')).some(({ text }) => text.includes('6 h 6 min'));
  assert.ok(shown, 'still shown to the person');
  const reads = async () =>
    (await log('friend_e')).filter(({ clientKind }) => clientKind === 'scheduled').length;
  const report = await answering(() => ({ findings: [] }));
  assert.equal(report.outcome, 'done');
  assert.equal(report.people, 0);
  assert.equal(await reads(), 0, 'nothing of theirs is read');
  assert.ok(!sent.input.includes('6 h 6 min'), 'nor sent again');
  assert.ok(JSON.parse(sent.input).already_told.length > 0, 'others are');
  const own = (await run('friend_e')).report;
  assert.deepEqual([own.outcome, own.records], ['no_region', 0]);
}

/** @returns {Promise<number>} people whose shared data the next run used */
const peopleRead = async () => (await run('parent_a')).report.people;
assert.equal(await peopleRead(), 0, 'stopped sharing');
await share('parent_b', 'parent_b', ['sleep']);
assert.equal(await peopleRead(), 1);
directoryDb.prepare('INSERT INTO shared_hidden VALUES(?,?)').run('parent_a', 'parent_b');
assert.equal(await peopleRead(), 0, 'hidden from my view');
directoryDb.exec('DELETE FROM shared_hidden');
// A child's data stays out of other people's runs, even where a share would let the job read it.
{
  const age = directoryDb.prepare(
    "UPDATE family_members SET consent_age_reached=? WHERE account_id='child_d'",
  );
  age.run(1);
  await share('child_d', 'child_d', ['sleep']);
  assert.equal(await peopleRead(), 1, 'past that age, only once they agree themselves');
  turnOnAgent('child_d');
  assert.equal(await peopleRead(), 2, 'past that age then it is used like anyone’s');
  age.run(0);
  const before = (await log('child_d')).length;
  assert.equal(await peopleRead(), 1);
  assert.equal((await log('child_d')).length, before, 'and nothing of theirs is read');
}

// ---------------------------------------------------------------- once a week, through the queue

const monday = Date.parse('2026-12-21T03:17:00Z');
/** @type {any[]} */
const queued = [];
assert.equal(await queueWeeklyInsights(env, monday), 0, 'no queue: nothing happens');
env.INSIGHTS_QUEUE = {
  sendBatch: async (/** @type {any[]} */ messages) => {
    assert.ok(messages.length <= 100);
    queued.push(...messages);
  },
};
assert.equal(await queueWeeklyInsights(env, monday + 86_400_000), 0, 'Mondays only');
// Several pages, one message each, only active purchases, only an id and the week.
const buy = directoryDb.prepare(
  "INSERT INTO cloud_purchases(store,reference,account_id,app,kind,expires_at,revoked,verified_at) VALUES('test',?1,?1,'health_md','subscription',?2,?3,0)",
);
for (let index = 0; index < 250; index += 1) buy.run(`many_${index}`, monday + 1, 0);
buy.run('refunded', null, 1);
buy.run('lapsed', monday - 1, 0);
await queueWeeklyInsights(env, monday);
const accounts = queued.map(({ body }) => body.account);
assert.equal(accounts.length, 254);
assert.equal(new Set(accounts).size, 254);
assert.ok(!accounts.includes('refunded') && !accounts.includes('lapsed'));
assert.deepEqual(
  queued.find(({ body }) => body.account === 'parent_a'),
  { body: { account: 'parent_a', week: '2026-12-21' } },
);
/** What the consumer did with one message. @param {unknown} body */
async function deliver(body) {
  /** @type {unknown[]} */
  const done = [];
  const original = console.log;
  console.log = () => {};
  try {
    await runQueuedInsights(env, {
      messages: [
        {
          body,
          ack: () => done.push('ack'),
          retry: (/** @type {any} */ options) => done.push(options?.delaySeconds ?? 'retry'),
        },
      ],
    });
  } finally {
    console.log = original;
  }
  return done;
}
{
  const body = { account: 'parent_a', week: '2026-12-21' };
  const count = async () => (await list('parent_a')).length;
  const before = await count();
  // A failed model gives the week back; then it runs, and a second delivery does nothing.
  const model = standInModel;
  const { ask } = model;
  model.ask = async () => {
    throw new Error('down');
  };
  assert.deepEqual(await deliver(body), ['retry']);
  model.ask = ask;
  assert.equal(await count(), before);
  assert.deepEqual(await deliver(body), ['ack']);
  const after = await count();
  assert.ok(after > before);
  assert.deepEqual(await deliver(body), ['ack']);
  assert.equal(await count(), after, 'delivered twice, written once');
  // A run that is still going is waited for; one that died is taken over after half an hour.
  const store = storeOf('parent_a');
  assert.equal(store.claimInsightRun('parent_a', 'w', Date.now()), 'claimed');
  assert.deepEqual(await deliver({ ...body, week: 'w' }), [1800]);
  assert.equal(store.claimInsightRun('parent_a', 'w', Date.now() + 31 * 60_000), 'claimed');
  assert.deepEqual(await deliver({ nonsense: true }), ['ack']);
}
/** Cites only parent_a's own records. @param {any} insight */
const mine = ({ inputs }) => inputs.every((/** @type {any} */ { owner }) => owner === 'parent_a');
// The export holds findings on the person's own data, never one that cites someone else's.
{
  const { insightFiles } = await workerModule('../worker/cloud/insights-export.js');
  const { sql } = storeOf('parent_a');
  const stored = storeOf('parent_a').storedInsights('parent_a');
  assert.ok(stored.some(mine) && !stored.every(mine), 'both kinds are stored');
  const files = insightFiles(sql, 'parent_a');
  const written = files.flatMap((/** @type {any} */ { insights }) => insights);
  assert.deepEqual(
    written.map((/** @type {any} */ { insight_id }) => insight_id),
    stored.filter(mine).map((/** @type {any} */ { insight_id }) => insight_id),
  );
  assert.ok(!JSON.stringify(files).includes('Riley') && !JSON.stringify(files).includes('parent_'));
  for (const { file } of files)
    assert.equal(new Date(`${file.slice(9, 19)}T00:00:00Z`).getUTCDay(), 1, 'named by its Monday');
}
// A delete that is still running (accepted with no time to run) when the week's run overlaps it.
{
  const whole = { type: 'dates', start: dates[0], end: dates.at(-1) };
  /** @param {string} account */
  const hold = async (account) => {
    await storeOf(account).deleteData(whole, account, Date.now(), 0);
    assert.equal(storeOf(account).deleteJobs().length, 1, 'still open');
  };
  // Accepted while the model is answering, from records read before it: the finding isn't stored.
  const during = await answering(async (patterns) => {
    await hold('parent_b');
    const { id, plain } = patterns.find((pattern) => pattern.kind === 'together');
    return { findings: [{ pattern: id, text: plain }] };
  });
  assert.deepEqual([during.people, during.refused, during.stored], [1, 0, 0]);
  // Accepted before the run: nothing hidden is read, sent as already told, or written about.
  assert.equal(await peopleRead(), 0, 'a relative’s delete');
  const cited = async () =>
    new Set(
      (await list('parent_a')).flatMap(({ people: by }) => (by.length ? ['other'] : ['own'])),
    );
  assert.ok((await cited()).has('own'), 'their own findings stay');
  await hold('parent_a');
  const after = (await run('parent_a')).report;
  assert.deepEqual([after.outcome, after.records, after.stored], ['no_patterns', 0, 0]);
  // What is left cites neither of them: the finding about friend_e, who deleted nothing.
  assert.deepEqual(
    (await list('parent_a')).map(({ text }) => text),
    ['Someone slept 6 h 6 min.'],
  );
}
// Asking for a run by hand exists only behind the synthetic gate, which myself.md never opens.
const gate = { SYNTHETIC_LOGIN_ENABLED: '1', SYNTHETIC_PASSWORD: 'x'.repeat(24) };
for (const closed of [env, { ...env, ...gate, PUBLIC_URL: 'https://myself.md' }])
  assert.equal(
    // oxlint-disable-next-line eslint/no-await-in-loop -- two checks
    await cloudInsightsRequest(
      new Request('https://cloud.test/api/cloud/insights/run', { method: 'POST' }),
      closed,
      { subject: 'subject-parent_a', client: 'myselfmd-dashboard' },
    ),
    null,
  );
console.log(
  'insights job verified: scheduled reads, checked wording, no values in logs or prompts',
);
