// Insights while a delete is still running (docs/cloud/storage-api.md, deletes as jobs): from the
// moment a delete is accepted, no finding that cites what it selects is listed, opened (by the
// person or their assistant) or exported, for the owner or for a relative, while findings about the rest of the same
// files stay. A delete is held open with no time to run (budget 0) and finished by the alarm. The
// weekly run that overlaps one is in verify-insights-job.js. Synthetic accounts, fictional values.
import assert from 'node:assert/strict';
import {
  connect,
  directoryDb,
  env,
  healthDay,
  manifestOf,
  storeOf,
  upload,
  workerModule,
} from './cloud-world.js';

const { storeInsights } = await workerModule('../worker/cloud/insights.js');
// Deferred for now, so off unless this is set.
/** @type {any} */ (env).IN_APP_AGENT_ENABLED = '1';
const { cloudInsightsRequest } = await workerModule('../worker/cloud/insights-routes.js');
const { insightFiles } = await workerModule('../worker/cloud/insights-export.js');
const sleep = 'healthmd.health_data#/sleep/total_hours';
const steps = 'healthmd.health_data#/activity/steps';
const dates = ['2026-03-15', '2026-03-16', '2026-03-17'];
const now = Date.now();

/** @param {string} account @param {string} [path] @param {string} [client] */
async function get(account, path = '', client = 'myselfmd-dashboard') {
  const response = await cloudInsightsRequest(
    new Request(`https://cloud.test/api/cloud/insights${path}`),
    env,
    { subject: `subject-${account}`, client },
  );
  return { status: response.status, body: await response.json() };
}
/** @param {string} owner @param {string} metric @param {string} [date] @returns {string[]} */
const ids = (owner, metric, date) =>
  storeOf(owner)
    .sql.exec(
      `SELECT l.record_id FROM record_lookup l JOIN series s ON s.series_id = l.series_id
       WHERE EXISTS (SELECT 1 FROM json_each(s.metric_ids) m WHERE m.value = ?)
         AND (? IS NULL OR s.owner_date = ?) ORDER BY s.owner_date`,
      metric,
      date ?? null,
      date ?? null,
    )
    .toArray()
    .map((/** @type {any} */ row) => String(row.record_id));
/** @param {string} text @param {Array<[string, string[]]>} cites */
const finding = (text, cites) => ({
  text,
  apps: ['health_md'],
  basis: { count: 2, of: 7, unit: 'nights' },
  inputs: cites.map(([owner, record_ids]) => ({ owner, record_ids })),
});
/** @param {string} account @returns {string[]} the texts its store holds, shown or not */
const stored = (account) =>
  storeOf(account)
    .storedInsights(account)
    .map((/** @type {any} */ insight) => insight.finding.text);
/** @param {string} account @returns {string[]} */
const exported = (account) =>
  insightFiles(storeOf(account).sql, account).flatMap((/** @type {any} */ file) =>
    file.insights.map((/** @type {any} */ insight) => insight.text),
  );
/** Every id ever listed, so a hidden one can still be asked for. @type {Map<string, string>} */
const known = new Map();
/**
 * What an account is shown, on the web and to its assistant, in the list and one by one.
 * @param {string} account @param {string[]} expected @param {string} why
 */
async function shows(account, expected, why) {
  for (const client of ['myselfmd-dashboard', 'claude-ai']) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- two quick reads
    const { insights } = (await get(account, '', client)).body;
    assert.deepEqual(
      insights.map((/** @type {any} */ insight) => insight.text),
      expected,
      `${why} (${client})`,
    );
    for (const { id, text } of insights) known.set(`${account} ${text}`, id);
    for (const [key, id] of known) {
      if (!key.startsWith(`${account} `)) continue;
      const text = key.slice(account.length + 1);
      // oxlint-disable-next-line eslint/no-await-in-loop -- a few quick reads
      const { status, body } = await get(account, `/${id}`, client);
      assert.equal(status, expected.includes(text) ? 200 : 404, `${why}: ${text} (${client})`);
      if (status === 404) assert.deepEqual(body, { error: 'not_found' });
    }
  }
}
/** Accept a delete and run none of it. @param {string} account @param {any} selection */
async function hold(account, selection) {
  const job = await storeOf(account).deleteData(selection, account, Date.now(), 0);
  assert.equal(storeOf(account).deleteJobs().length, 1, 'the delete is still open');
  return job;
}
/** @param {string} account @param {string} jobId */
async function finish(account, jobId) {
  const store = storeOf(account);
  for (let alarm = 0; alarm < 20 && store.deleteJobs().length; alarm += 1)
    // oxlint-disable-next-line eslint/no-await-in-loop -- alarms run one after another
    await store.alarm();
  assert.equal(store.job(jobId).status, 'completed');
}

/** How many reads are in Riley's access log. */
const logged = async () =>
  (
    await storeOf('parent_b').manageShares(
      { account: 'parent_b', principal: 'person' },
      { owner: 'parent_b', type: 'access_log', limit: 100 },
    )
  ).entries.length;

directoryDb.prepare('INSERT INTO cloud_profiles VALUES(?,?,0)').run('parent_b', 'Riley');
for (const owner of ['parent_a', 'parent_b']) {
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered setup
  const credential = await connect(owner, 'health_md');
  for (const date of dates)
    // oxlint-disable-next-line eslint/no-await-in-loop -- ordered uploads to one store
    await upload(credential, manifestOf(healthDay(date), date), healthDay(date));
}
await storeOf('parent_b').manageShares(
  { account: 'parent_b', principal: 'person' },
  {
    owner: 'parent_b',
    type: 'save',
    intent: {
      audience: { type: 'person', account: 'parent_a' },
      what: { type: 'some', categories: ['sleep', 'activity'], metricIds: [] },
      sensitive: [],
      from: null,
      until: null,
      detail: 'summary',
      bulkDownload: false,
    },
  },
);
const [firstDay = '', secondDay = ''] = dates;
const written = [
  finding('Own first night.', [['parent_a', ids('parent_a', sleep, firstDay)]]),
  finding('Own sleep.', [['parent_a', ids('parent_a', sleep)]]),
  finding('Own steps.', [['parent_a', ids('parent_a', steps)]]),
  finding('{{person:1}}’s sleep.', [['parent_b', ids('parent_b', sleep)]]),
  finding('{{person:1}}’s steps.', [['parent_b', ids('parent_b', steps)]]),
  finding('Both sleep.', [
    ['parent_a', ids('parent_a', sleep, secondDay)],
    ['parent_b', ids('parent_b', sleep, secondDay)],
  ]),
];
assert.equal(await storeInsights(env, 'parent_a', written, now), written.length);
assert.equal(
  await storeInsights(
    env,
    'parent_b',
    [finding('Riley’s own sleep.', [['parent_b', ids('parent_b', sleep)]])],
    now,
  ),
  1,
);
await shows(
  'parent_a',
  [
    'Own first night.',
    'Own sleep.',
    'Own steps.',
    'Riley’s sleep.',
    'Riley’s steps.',
    'Both sleep.',
  ],
  'before any delete',
);
await shows('parent_b', ['Riley’s own sleep.'], 'before any delete');
assert.deepEqual(exported('parent_a'), ['Own first night.', 'Own sleep.', 'Own steps.']);

// One day: a finding that cites that day among others goes too, the rest stay.
{
  const left = ['Riley’s sleep.', 'Riley’s steps.', 'Both sleep.'];
  const job = await hold('parent_a', { type: 'dates', start: firstDay, end: firstDay });
  await shows('parent_a', left, 'own day, delete running');
  assert.deepEqual(exported('parent_a'), [], 'nor in an export made meanwhile');
  await finish('parent_a', job.job_id);
  await shows('parent_a', left, 'own day, delete done');
  assert.equal(stored('parent_a').length, left.length, 'the text itself is gone from the store');
}

// A relative deletes one metric. Only part of each file goes, so findings about the rest of the
// same files must still open, for the relative's reader too, while the delete runs and after.
{
  const job = await hold('parent_b', { type: 'metrics', metricIds: [sleep] });
  await shows('parent_b', [], 'their own finding, delete running');
  assert.deepEqual(exported('parent_b'), []);
  await shows('parent_a', ['Riley’s steps.'], 'a relative’s metric, delete running');
  const before = await logged();
  assert.equal((await get('parent_a', `/${known.get('parent_a Riley’s sleep.')}`)).status, 404);
  assert.equal(await logged(), before, 'a refusal isn’t logged as a read');
  await finish('parent_b', job.job_id);
  await shows('parent_a', ['Riley’s steps.'], 'a relative’s metric, delete done');
  assert.deepEqual(stored('parent_b'), []);
}

// Everything: also findings that cite only a relative, whose records are not hidden. Their text
// goes with the acceptance, not with the last step.
{
  const { sources } = (await get('parent_a', `/${known.get('parent_a Riley’s steps.')}`)).body;
  assert.ok(
    sources.every((/** @type {any} */ source) => source.person !== null),
    'cites Riley alone',
  );
  const job = await hold('parent_a', { type: 'all' });
  assert.deepEqual(stored('parent_a'), [], 'the text is gone at acceptance');
  await shows('parent_a', [], 'all, delete running');
  // Nothing new can be written from what is hidden, and a relative's data is still theirs.
  assert.equal(await storeInsights(env, 'parent_a', written.slice(1, 3), now), 0);
  assert.equal(
    ids('parent_b', steps).length,
    dates.length,
    'nothing of the relative’s was deleted',
  );
  await finish('parent_a', job.job_id);
  await shows('parent_a', [], 'all, delete done');
}

console.log(
  'insights during a delete verified: hidden at acceptance for owner and relatives, in lists, one by one, for assistants and in exports; findings about the rest stay',
);
