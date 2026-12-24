// Deletes as jobs (worker/cloud/delete-jobs.js), against the real CloudStore in Node
// (scripts/cloud-world.js). A delete accepted with no time to run (budget 0) is hidden from every
// store reader at once; the alarm finishes it as a stopped request would leave it; the queue keeps
// one job per selection, refuses a fourth (not `all` or disconnect-and-delete), and `all` replaces
// the queued ones; account deletion leaves no job or file behind. Synthetic accounts and
// fictional values only. The HTTP side (202, the jobs route, viewers) is in the isolation suite.
import assert from 'node:assert/strict';
import { connect, healthDay, manifestOf, storeOf, upload } from './cloud-world.js';

const account = 'stranger_g';
const store = /** @type {any} */ (storeOf(account));
const sql = store.sql;
const credential = await connect(account, 'health_md');
const sleepMetric = 'healthmd.health_data#/sleep/total_hours';
const stepsMetric = 'healthmd.health_data#/activity/steps';
/** Recent fictional days, `from` days back. @param {number} from @param {number} count */
const days = (from, count) =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.now() - (from + index) * 86_400_000).toISOString().slice(0, 10),
  );
/** @param {string} date @param {Uint8Array} [bytes] */
const send = (date, bytes = healthDay(date)) => upload(credential, manifestOf(bytes, date), bytes);
/** A different version of a day (new bytes). @param {string} date */
const newer = (date) =>
  new TextEncoder().encode(
    JSON.stringify({
      schema: 'healthmd.health_data',
      schema_version: 8,
      date,
      activity: { steps: 4321 },
      sleep: { total_hours: 6 },
    }),
  );
/** Accept a delete without running any step (as if its request stopped at once).
 * @param {any} selection */
const accept = (selection) => store.deleteData(selection, account, Date.now(), 0);
/** Run the alarm until no delete job is left (each alarm runs a bounded part). */
async function drain() {
  for (let alarm = 0; alarm < 20 && store.deleteJobs().length; alarm += 1)
    // oxlint-disable-next-line no-await-in-loop -- alarms run one after another
    await store.alarm();
  assert.deepEqual(store.deleteJobs(), [], 'every job finished');
}
const visibleDates = () =>
  new Set(store.scanArtifacts(null, 1000).artifacts.map((/** @type {any} */ a) => a.owner_date));
const runDates = () =>
  new Set(store.scanSeries({}, null, 1000).runs.map((/** @type {any} */ run) => run.owner_date));
/** @param {string} date */
const fileOf = (date) =>
  String(
    sql
      .exec(
        'SELECT sha256 FROM revisions WHERE owner_date=? AND authoritative=1 ORDER BY seq DESC',
        date,
      )
      .toArray()[0]?.sha256,
  );

const all = days(20, 6);
for (const date of all)
  // oxlint-disable-next-line no-await-in-loop -- sequential uploads, like an app
  await send(date);

{
  // Dates: hidden from every store reader at acceptance, before any step.
  const [first, second] = all;
  const firstFile = fileOf(String(first));
  const answer = await accept({ type: 'dates', start: second, end: first });
  assert.notEqual(answer.status, 'completed');
  assert.match(answer.job_id, /^job_/);
  for (const date of [first, second]) {
    assert.ok(!visibleDates().has(date), `${date}: not listed`);
    assert.ok(!runDates().has(date), `${date}: no records`);
  }
  assert.equal(store.getArtifact(firstFile), null);
  await assert.rejects(store.readArtifactChunk(firstFile, 0, 10), /not stored/);
  const summary = store.appsSummary();
  assert.equal(summary.apps[0].artifacts, all.length - 2, 'the overview counts what stays');
  assert.deepEqual(
    summary.delete_jobs.map((/** @type {any} */ job) => [job.job_id, job.selection_type]),
    [[answer.job_id, 'dates']],
  );
  // The same bytes sent again stay hidden; a new version of the day is new data and shows.
  await send(String(first));
  assert.ok(!visibleDates().has(first), 're-sent bytes stay hidden');
  await send(String(second), newer(String(second)));
  assert.ok(visibleDates().has(second), 'a newer version shows');
  // A stopped request: the alarm finishes the job.
  await drain();
  assert.equal(store.job(answer.job_id).status, 'completed');
  assert.equal(sql.exec('SELECT 1 FROM blobs WHERE sha256=?', firstFile).toArray().length, 0);
  assert.ok(!visibleDates().has(first), 'gone');
  assert.ok(visibleDates().has(second), 'the newer version is kept');
  assert.equal(store.job(answer.job_id).deleted_artifacts, 2);
}
{
  // A metric: hidden in the catalog and in reads at acceptance, its files refused whole until
  // redacted; afterwards the other metric reads again from the redacted copies.
  const answer = await accept({ type: 'metrics', metricIds: [sleepMetric] });
  assert.ok(!store.coverage().some((/** @type {any} */ row) => row.metric_id === sleepMetric));
  assert.ok(store.coverage().some((/** @type {any} */ row) => row.metric_id === stepsMetric));
  for (const run of /** @type {any[]} */ (store.scanSeries({}, null, 1000).runs))
    assert.ok(!run.metric_ids.includes(sleepMetric), 'no hidden run is read');
  const partly = fileOf(String(all[3]));
  assert.equal(store.getArtifact(partly), null, 'a partly hidden file is not listed');
  await assert.rejects(store.readArtifactChunk(partly, 0, 10), /not stored/);
  // Posting the same selection again gives the same job.
  assert.equal((await accept({ type: 'metrics', metricIds: [sleepMetric] })).job_id, answer.job_id);
  await drain();
  assert.equal(store.job(answer.job_id).status, 'completed');
  assert.ok(!store.coverage().some((/** @type {any} */ row) => row.metric_id === sleepMetric));
  assert.ok(store.coverage().some((/** @type {any} */ row) => row.metric_id === stepsMetric));
  assert.ok(visibleDates().has(all[3]), 'the redacted file shows again');
}
{
  // The queue: three waiting deletes, a fourth refused; `all` is never refused and takes over
  // every unfinished one, which reads as unfinished until it completes.
  const [a, b, c, d] = days(40, 4);
  for (const date of [a, b, c, d])
    // oxlint-disable-next-line no-await-in-loop -- sequential uploads
    await send(String(date));
  const jobs = [];
  for (const date of [a, b, c])
    // oxlint-disable-next-line no-await-in-loop -- accepted one after another
    jobs.push(await accept({ type: 'dates', start: date, end: date }));
  await assert.rejects(accept({ type: 'dates', start: d, end: d }), /Three deletes/);
  const everything = await accept({ type: 'all' });
  assert.notEqual(everything.status, 'completed');
  for (const job of jobs) {
    const replaced = store.job(job.job_id);
    assert.equal(replaced.status, 'running', 'not deleted yet');
    assert.equal(replaced.reason, 'replaced_by_all');
  }
  assert.deepEqual([...visibleDates()], [], 'everything hidden at once');
  await drain();
  assert.equal(store.job(everything.job_id).status, 'completed');
  for (const job of jobs) assert.equal(store.job(job.job_id).status, 'completed');
  assert.equal(sql.exec('SELECT COUNT(*) n FROM blobs').one().n, 0);
}
{
  // Asking again takes what arrived since: `all` accepted, a new day sent, `all` again: the same
  // job, and once it completes the new day is gone too.
  const [early, late] = days(50, 2);
  await send(String(early));
  const first = await accept({ type: 'all' });
  await send(String(late));
  assert.ok(visibleDates().has(late), 'sent after acceptance: new data');
  const again = await accept({ type: 'all' });
  assert.equal(again.job_id, first.job_id);
  assert.ok(!visibleDates().has(late), 'asked again: hidden too');
  await drain();
  assert.equal(sql.exec('SELECT COUNT(*) n FROM blobs').one().n, 0, 'both days gone');
}
{
  // A job waiting to retry holds up no other; a store reset mid-step (no catch runs) is found
  // at the next step, counted, resumed with half-size steps; a finished job leaves no row.
  const [stuck, other] = days(70, 2);
  await send(String(stuck));
  await send(String(other));
  // Its steps keep failing (a file that can't be redacted, say).
  const step = store.deleteJobStep.bind(store);
  /** @type {string} */
  let failing = '';
  store.deleteJobStep = (/** @type {string} */ id) =>
    id === failing ? Promise.reject(new Error('synthetic')) : step(id);
  const waiting = await accept({ type: 'dates', start: stuck, end: stuck });
  failing = waiting.job_id;
  await store.runDeleteJobs(Date.now() + 1000);
  assert.equal(store.job(waiting.job_id).status, 'retrying');
  sql.exec('UPDATE delete_jobs SET next_try=0 WHERE job_id=?', waiting.job_id);
  const next = await store.deleteData(
    { type: 'dates', start: other, end: other },
    account,
    Date.now(),
  );
  assert.equal(next.status, 'completed', 'ran past the failing job');
  assert.equal(store.job(waiting.job_id).status, 'retrying');
  assert.equal(
    sql.exec('SELECT COUNT(*) n FROM delete_jobs WHERE job_id=?', next.job_id).one().n,
    0,
  );
  failing = '';
  // The reset: a step marked started that never ended.
  sql.exec(
    'UPDATE delete_jobs SET status=?, in_step=1, attempts=0, next_try=0 WHERE job_id=?',
    'running',
    waiting.job_id,
  );
  /** @type {string[]} */
  const logged = [];
  const error = console.error;
  console.error = (...line) => logged.push(line.join(' '));
  try {
    await store.stepStarting(waiting.job_id);
  } finally {
    console.error = error;
  }
  const marked = sql.exec('SELECT * FROM delete_jobs WHERE job_id=?', waiting.job_id).one();
  assert.equal(marked.attempts, 1);
  assert.equal(marked.shrink, 1, 'steps halve');
  assert.ok(Number(marked.next_try) > Date.now(), 'due again later, in case this step dies too');
  assert.ok(Number(await store.ctx.storage.getAlarm()) <= Number(marked.next_try), 'alarm set');
  assert.match(logged.join('\n'), /durable_object_reset/);
  sql.exec('UPDATE delete_jobs SET in_step=0, next_try=0 WHERE job_id=?', waiting.job_id);
  await drain();
  assert.equal(store.job(waiting.job_id).status, 'completed');
  assert.equal(sql.exec('SELECT COUNT(*) n FROM delete_jobs').one().n, 0, 'no record kept');
}
{
  // Asked again while the last step ends: that step's "done" covers only what it planned, so
  // the job runs on and what arrived in between goes too.
  const [before, between] = days(80, 2);
  await send(String(before));
  const step = store.deleteJobStep.bind(store);
  let asked = false;
  store.deleteJobStep = async (/** @type {string} */ id) => {
    const done = await step(id);
    if (!asked) {
      asked = true;
      await send(String(between));
      store.acceptDelete({ type: 'all' }, account, Date.now(), null);
    }
    return done;
  };
  const answer = await store.deleteData({ type: 'all' }, account, Date.now());
  store.deleteJobStep = step;
  await drain();
  assert.equal(store.job(answer.job_id).status, 'completed');
  assert.equal(sql.exec('SELECT COUNT(*) n FROM blobs').one().n, 0, 'the day sent between is gone');
}
{
  // Account deletion that fails leaves the account, and its deletes, working.
  const [day] = days(90, 1);
  await send(String(day));
  const deleteAll = store.ctx.storage.deleteAll;
  store.ctx.storage.deleteAll = () => Promise.reject(new Error('synthetic'));
  await assert.rejects(store.destroyAccount(account, 'us', Date.now()));
  store.ctx.storage.deleteAll = deleteAll;
  const after = await store.deleteData(
    { type: 'dates', start: day, end: day },
    account,
    Date.now(),
  );
  assert.equal(after.status, 'completed');
  assert.notEqual(after.reason, 'account_deleted');
  assert.ok(!visibleDates().has(day));
}
{
  // Account deletion while a delete waits: no job, row or file comes back.
  const [day] = days(60, 1);
  await send(String(day));
  await accept({ type: 'dates', start: day, end: day });
  // A request still accepting while the account goes: destroyAccount waits for it.
  const late = store.deleteData({ type: 'all' }, account, Date.now());
  await store.destroyAccount(account, 'us', Date.now());
  await late;
  assert.equal(sql.exec('SELECT COUNT(*) n FROM delete_jobs').one().n, 0);
  // A step run now (a request still in flight) finds no job and writes nothing.
  await store.runDeleteJobs(Date.now() + 1000);
  assert.equal(sql.exec('SELECT COUNT(*) n FROM blobs').one().n, 0);
  assert.equal(sql.exec('SELECT COUNT(*) n FROM delete_jobs').one().n, 0);
}
console.log(
  'delete jobs: hidden at acceptance, resumed by the alarm, one job per selection, queue limit, all, account deletion pass',
);
