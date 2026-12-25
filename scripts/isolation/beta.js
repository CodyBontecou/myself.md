// The family beta allowlist (docs/cloud/app-api.md, "Family beta"): an account the owner lists, and
// the members of a family it organizes, may connect without a valid purchase. Nobody else, not one
// field in a request changes that, a child still needs consent, and it ends with the membership.
// Every purchase here is one the store refuses. The list is changed the way the owner does it.
import assert from 'node:assert/strict';
import { joinFamily } from './cast.js';
import { visitsDay } from './world.js';

/** @typedef {import('./world.js').Person} Person */

/** A purchase of nothing this app sells, as a TestFlight build's is to production. */
const worthless = { store: 'test', product_id: 'nothing', reference: 'beta', expires_at: null };

/** @param {Person} person @param {{app?:'whereday'|'screentime_md'|'health_md', purchase?:unknown, extra?:object}} [options] */
const connect = (person, { app = 'whereday', purchase = worthless, extra = {} } = {}) =>
  person.call('/v1/connections', {
    as: app,
    body: {
      app,
      device: { id: `beta-${person.name}`, name: 'Beta phone', platform: 'apple' },
      profile: { id: 'beta', name: 'Beta', schedule: 'Daily' },
      purchase,
      ...extra,
    },
  });

/** The id the owner reads in their own download. @param {Person} person @returns {Promise<string>} */
async function accountId(person) {
  const { files } = await person.download((await person.export()).parts[0].url);
  const { account_id: id } = JSON.parse(String(files.get('account/account.json')));
  assert.ok(id, 'the download names the account');
  return id;
}
/** @param {Person} person @param {string} app */
const planFor = async (person, app) =>
  (await person.ok('/api/cloud/apps')).plan.apps.find((/** @type {any} */ one) => one.app === app);

/** The plan as the person's own page and assistant show it. @param {Person} person */
const planOf = async (person) => (await person.ok('/api/cloud/apps')).plan;

/** @param {Person} person @param {string} when */
const refusedFor = async (person, when) => {
  const answer = await connect(person);
  assert.equal(answer.status, 402, `${when}: ${person.name}: ${answer.text}`);
  assert.equal(answer.value.error, 'purchase_required', when);
  assert.equal(answer.value.upload_credential, undefined);
};

/** @param {import('./cast.js').Cast} cast */
export function betaCases({ test, world, people }) {
  const { ana, ben, cat, dan, eve } = people;
  const { list } = world.target;
  let id = '';
  let credential = '';

  test('beta: without the list, a worthless purchase opens nothing', async () => {
    for (const person of [ana, ben, cat, dan, eve])
      // oxlint-disable-next-line no-await-in-loop
      await refusedFor(person, 'nobody is listed');
  });

  test('beta: the list covers the organizer and their family, and nobody else', async () => {
    id = await accountId(cat);
    await list(id, true);
    // Before the first connect too: the page shows the plan, and nothing is recorded yet.
    const before = await planOf(dan);
    assert.ok(before.beta_until, 'shown before the first connect');
    assert.equal(before.active, true, 'active before the first connect');
    assert.equal(await planFor(dan, 'whereday'), undefined, 'no purchase before the connect');
    for (const person of [cat, dan]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other, as they'd join
      const answer = await connect(person);
      assert.equal(answer.status, 201, `${person.name}: ${answer.text}`);
      // oxlint-disable-next-line no-await-in-loop
      const plan = await planFor(person, 'whereday');
      assert.equal(plan.active, true, person.name);
      assert.ok(Date.parse(plan.expires_at) < Date.parse('2027-02-02'), 'it ends with the beta');
      if (person === dan) credential = answer.value.upload_credential;
    }
    for (const person of [ana, ben, eve])
      // oxlint-disable-next-line no-await-in-loop
      await refusedFor(person, 'another family, or none');
  });

  test('beta: only people on the list are told they are in it', async () => {
    for (const person of [cat, dan]) {
      // oxlint-disable-next-line no-await-in-loop
      const plan = await planOf(person);
      assert.match(plan.beta_until ?? '', /^2027-01-\d\d$/, person.name);
      assert.equal(plan.active, true, person.name);
      // Nothing about who listed them, or whose family it comes from.
      assert.ok(!JSON.stringify(plan).includes(id), `${person.name}: names the listed account`);
    }
    for (const person of [ana, ben, eve])
      // oxlint-disable-next-line no-await-in-loop
      assert.equal((await planOf(person)).beta_until, null, person.name);
  });

  test('beta: nothing in the request puts someone on the list', async () => {
    for (const options of [
      { purchase: { store: 'beta', reference: `${id}:whereday` } },
      { purchase: { ...worthless, store: 'beta' } },
      { purchase: { ...worthless, account_id: id } },
      { purchase: { ...worthless, reference: `${id}:whereday` } },
      { extra: { account_id: id } },
      { extra: { owner: id } },
      { extra: { family_id: id } },
    ]) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = await connect(eve, options);
      assert.ok([400, 402].includes(answer.status), `${JSON.stringify(options)}: ${answer.text}`);
    }
    // A member can't widen it either: only the organizer invites.
    const invite = await dan.call('/api/cloud/family/invites', { body: { role: 'member' } });
    assert.equal(invite.status, 403, invite.text);
  });

  test('beta: leaving the family ends it', async () => {
    /** @param {number} back */
    const upload = (back) =>
      dan.upload(
        { credential },
        visitsDay(dan, new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10)),
      );
    assert.equal((await upload(1)).value?.outcome, 'accepted', 'while in the family');
    await dan.ok('/api/cloud/family/leave', { body: { confirm: 'leave' } });
    await refusedFor(dan, 'after leaving');
    const after = await upload(2);
    assert.notEqual(after.value?.outcome, 'accepted', 'an upload after leaving');
    assert.equal((await planFor(dan, 'whereday'))?.active ?? false, false, 'the plan has ended');
    assert.equal((await planOf(dan)).beta_until, null, 'no longer shown as in the beta');
  });

  test('beta: taking the owner off the list ends it for the whole family', async () => {
    await joinFamily(cat, dan, { role: 'member' });
    assert.equal((await connect(dan)).status, 201, 'back in the family');
    await list(id, false);
    for (const person of [cat, dan]) {
      // oxlint-disable-next-line no-await-in-loop
      await refusedFor(person, 'off the list');
      // oxlint-disable-next-line no-await-in-loop
      const plan = await planFor(person, 'whereday');
      assert.equal(plan?.active ?? false, false, `${person.name}'s plan has ended`);
      // oxlint-disable-next-line no-await-in-loop
      assert.equal((await planOf(person)).beta_until, null, `${person.name} isn't shown it`);
    }
  });
}

/** Runs while kid (14, no consent needed) and tot (8, needs it) are in ana's family.
 * @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function childBetaCases({ test, world, people }, { kid, tot }) {
  const { ana } = people;
  test('beta: a child on the list still needs verified consent', async () => {
    const id = await accountId(ana);
    await world.target.list(id, true);
    try {
      const older = await connect(kid);
      assert.equal(older.status, 201, `kid needs none: ${older.text}`);
      const young = await connect(tot);
      assert.equal(young.status, 403, young.text);
      assert.equal(young.value.reason, 'guardian_consent_required');
      assert.equal(young.value.upload_credential, undefined);
    } finally {
      await world.target.list(id, false);
    }
  });
}
