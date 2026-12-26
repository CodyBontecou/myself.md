// When paid access ends (docs/cloud/storage-api.md, "When access ends"; worker/cloud/access-ended.js),
// end to end in the local Worker: uploads are refused while reads and the download go on, the
// page and the app see the deletion date, the delete-everything job runs at day 90 exactly once,
// and access coming back cancels it. Local only: the daily run is started at chosen times through
// the generated entry, for these cases' own accounts. The SQL, the emails and the children's rule
// are checked by `npm run verify:access-ended`.
import assert from 'node:assert/strict';
import { visitsDay } from './world.js';

/** @typedef {import('./world.js').Person} Person */

const day = 86_400_000;
const subscription = 'com.bontecou.isome.individual.yearly';

/** The account id the owner reads in their own download. @param {Person} person */
async function accountId(person) {
  const { files } = await person.download((await person.export()).parts[0].url);
  return String(JSON.parse(String(files.get('account/account.json'))).account_id);
}

/** Connect Whereday with a subscription that runs out in a few seconds, and upload one day.
 * @param {Person} person @param {number} expires */
async function shortSubscriber(person, expires) {
  const answer = await person.call('/v1/connections', {
    as: 'whereday',
    body: {
      app: 'whereday',
      device: { id: `${person.subject}-phone`, name: 'Phone', platform: 'apple' },
      profile: { id: 'daily', name: 'Daily', schedule: 'Daily' },
      purchase: {
        store: 'test',
        product_id: subscription,
        reference: person.purchase('whereday-short'),
        expires_at: expires,
      },
    },
  });
  assert.equal(answer.status, 201, answer.text);
  const credential = String(answer.value.upload_credential);
  const yesterday = new Date(Date.now() - day).toISOString().slice(0, 10);
  const sent = await person.upload({ credential }, visitsDay(person, yesterday));
  assert.equal(sent.value?.outcome, 'accepted', sent.text);
  return credential;
}

/** @param {number} until */
const waitUntil = (until) =>
  new Promise((done) => setTimeout(done, Math.max(0, until - Date.now() + 50)));

/** @param {import('./cast.js').Cast} cast */
export function accessEndedCases({ test, world }) {
  const run = world.target.accessEnded;
  if (!run) return;
  const fay = world.person('fay');
  const gus = world.person('gus');
  let fayId = '';
  let gusId = '';
  let fayCredential = '';
  let gusCredential = '';
  const now = Date.now() + 6000;

  test('access ended: uploads are refused, reads and the download go on', async () => {
    [fayCredential, gusCredential] = await Promise.all([
      shortSubscriber(fay, now - 1000),
      shortSubscriber(gus, now - 1000),
    ]);
    [fayId, gusId] = await Promise.all([accountId(fay), accountId(gus)]);
    const before = await fay.sees(null);
    assert.ok(before.length > 0, 'stored');
    await waitUntil(now);
    const yesterday = new Date(Date.now() - 2 * day).toISOString().slice(0, 10);
    const refused = await fay.upload({ credential: fayCredential }, visitsDay(fay, yesterday));
    assert.equal(refused.status, 403, refused.text);
    assert.equal(refused.value.reason, 'plan_inactive');
    assert.equal(refused.value.error, 'quota_exceeded');

    const counts = await run(now, [fayId, gusId]);
    assert.equal(counts.ended, 2, JSON.stringify(counts));
    // Locally there is no sign-in database, so there is nobody to write to.
    assert.equal(counts.notices, 2, JSON.stringify(counts));
    const page = await fay.ok('/api/cloud/apps');
    assert.equal(page.plan.active, false);
    assert.equal(page.plan.access_ended.delete_at, new Date(now + 90 * day).toISOString());
    assert.equal(page.plan.access_ended.deleted_at, null);
    const status = await fay.ok('/v1/connection', { authorization: `Bearer ${fayCredential}` });
    assert.equal(status.access_ended.delete_at, page.plan.access_ended.delete_at, 'the app too');
    assert.deepEqual(await fay.sees(null), before, 'still readable');
    const { files } = await fay.download((await fay.export()).parts[0].url);
    assert.ok(
      [...files.keys()].some((name) => name.startsWith('whereday/')),
      'still downloadable',
    );
    const purchases = JSON.parse(String(files.get('account/purchases.json')));
    assert.equal(purchases.access_ended.delete_at, page.plan.access_ended.delete_at);
  });

  test('access ended: access coming back cancels the deletion', async () => {
    const renewed = await gus.call('/v1/connection/purchase', {
      method: 'PUT',
      authorization: `Bearer ${gusCredential}`,
      body: {
        purchase: {
          store: 'test',
          product_id: subscription,
          reference: gus.purchase('whereday-short'),
          expires_at: Date.now() + 365 * day,
        },
      },
    });
    assert.equal(renewed.status, 200, renewed.text);
    assert.equal(renewed.value.access_ended, null, 'normal use at once');
    assert.equal((await gus.ok('/api/cloud/apps')).plan.access_ended, null);
  });

  test('access ended: the uploads are deleted at day 90, once', async () => {
    const gusBefore = await gus.sees(null);
    let counts = await run(now + 83 * day, [fayId, gusId]);
    assert.equal(counts.reminders, 1, JSON.stringify(counts));
    counts = await run(now + 90 * day - 60_000, [fayId, gusId]);
    assert.equal(counts.deleted, 0, 'not a minute early');
    counts = await run(now + 90 * day, [fayId, gusId]);
    assert.equal(counts.deleted, 1, JSON.stringify(counts));
    counts = await run(now + 91 * day, [fayId, gusId]);
    assert.equal(counts.deleted, 0, 'exactly once');
    const page = await fay.ok('/api/cloud/apps');
    assert.ok(page.plan.access_ended.deleted_at, 'the page says it was deleted');
    for (let tries = 0; ; tries += 1) {
      // oxlint-disable-next-line no-await-in-loop -- polling the store's alarm
      const jobs = (await fay.ok('/api/cloud/apps')).delete_jobs;
      if (!jobs.length) break;
      assert.ok(tries < 300, `not deleted: ${JSON.stringify(jobs)}`);
      // oxlint-disable-next-line no-await-in-loop
      await new Promise((done) => setTimeout(done, 300));
    }
    assert.deepEqual(await fay.sees(null), [], 'nothing left to read');
    assert.equal((await fay.ok('/api/cloud/apps')).plan.used_bytes, 0);
    assert.deepEqual(await gus.sees(null), gusBefore, 'access came back: kept');
  });
}
