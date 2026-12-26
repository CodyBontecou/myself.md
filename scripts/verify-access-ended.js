// When paid access ends (worker/cloud/access-ended.js; storage-api.md "When access ends"), with
// fictional accounts against the real directory schema in SQLite, fake stores and a fake mail
// binding: who counts as ended, the notice and the reminder each sent once, the deletion at day 90
// started exactly once, access coming back cancelling it, the family beta ending, a child's
// guardian written to instead of the child, mail outages holding the deletion back, and the switch.
// The read-only part (uploads refused, reads and the download kept) runs in local workerd:
// `npm run verify:isolation -- --only "access ended"`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** Loaded by URL, so the script's type check stays out of the Worker's types. @param {string} path */
const workerModule = (path) => import(new URL(path, import.meta.url).href);
const { sweepAccessEnded, accessEndedOf, accessRegained } = await workerModule(
  '../worker/cloud/access-ended.js',
);

const day = 86_400_000;
const start = Date.parse('2027-03-01T03:17:00Z');
/** @param {number} days */
const at = (days) => start + days * day;

/** @param {DatabaseSync} sqlite */
function d1(sqlite) {
  const db = {
    withSession: () => db,
    /** @param {string} sql */
    prepare: (sql) => ({
      /** @param {...any} values */
      bind: (...values) => ({
        first: async () => sqlite.prepare(sql).get(...values) ?? null,
        all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
        run: async () => ({
          meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) },
        }),
      }),
    }),
  };
  return db;
}

function world() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../worker/directory.sql', import.meta.url), 'utf8'));
  const people = new DatabaseSync(':memory:');
  people.exec('CREATE TABLE "user"(id TEXT PRIMARY KEY, email TEXT)');
  /** @type {Map<string, {bytes:number, deletes:Array<{selection:unknown, now:number}>, fail:boolean}>} */
  const stores = new Map();
  /** @type {Array<{to:string, subject:string, text:string, html:string}>} */
  const sent = [];
  const mail = { down: false, permanent: false };
  const env = /** @type {any} */ ({
    DIRECTORY: d1(sqlite),
    IDENTITY: d1(people),
    IDENTITY_ENABLED: '1',
    PUBLIC_URL: 'https://myself.example',
    CLOUD_ACCESS_ENDED: 'on',
    CLOUD_BETA_UNTIL: '2027-01-31',
    EMAIL: {
      /** @param {any} message */
      send: async (message) => {
        if (mail.down) throw Object.assign(new Error('x'), { code: 'E_RATE_LIMIT_EXCEEDED' });
        if (mail.permanent) throw Object.assign(new Error('x'), { code: 'E_RECIPIENT_SUPPRESSED' });
        sent.push(message);
        return { messageId: 'm' };
      },
    },
    CLOUD_STORES: {
      /** @param {string} id */
      getByName: (id) => {
        const store = stores.get(id) ?? { bytes: 0, deletes: [], fail: false };
        stores.set(id, store);
        return {
          usedBytes: async () => store.bytes,
          /** @param {unknown} selection @param {string} _account @param {number} now */
          deleteData: async (selection, _account, now) => {
            if (store.fail) throw new Error('store reset');
            store.deletes.push({ selection, now });
            store.bytes = 0;
            return { job_id: `job_${id}`, status: 'queued' };
          },
        };
      },
    },
  });
  /**
   * @param {string} id @param {{bytes?:number, email?:string|null, purchases?:Array<[string, number|null]>}} [options]
   *   purchases: [store, expires_at]
   */
  const account = (id, { bytes = 1000, email = `${id}@example.invalid`, purchases = [] } = {}) => {
    sqlite
      .prepare('INSERT INTO cloud_accounts(account_id,subject,region,created) VALUES(?,?,?,0)')
      .run(id, `https://fixture.invalid|user-${id}`, 'us');
    if (email) people.prepare('INSERT INTO "user"(id,email) VALUES(?,?)').run(`user-${id}`, email);
    stores.set(id, { bytes, deletes: [], fail: false });
    purchases.forEach(([store, expires], index) => buy(id, store, expires, `${id}-${index}`));
  };
  /** @param {string} id @param {string} store @param {number|null} expires @param {string} reference */
  const buy = (id, store, expires, reference) =>
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO cloud_purchases(store,reference,account_id,app,product_id,kind,expires_at,revoked,verified_at)
         VALUES(?,?,?,'health_md',NULL,'subscription',?,0,0)`,
      )
      .run(store, reference, id, expires);
  /** @param {string} id */
  const row = (id) =>
    /** @type {any} */ (
      sqlite.prepare('SELECT * FROM cloud_access_ended WHERE account_id=?').get(id) ?? null
    );
  /** @param {string} to */
  const mailTo = (to) => sent.filter((message) => message.to === to);
  return { sqlite, env, stores, sent, mail, account, buy, row, mailTo };
}

const quiet = console.log;
console.log = () => {};
const errors = console.error;
console.error = () => {};
try {
  // ---------------------------------------------------------------- the whole course
  {
    const w = world();
    w.account('lapsed', { purchases: [['app_store', at(-3)]] });
    w.account('paying', { purchases: [['app_store', at(400)]] });
    w.account('lifetime', { purchases: [['app_store', null]] });
    w.account('viewer', { purchases: [] }); // made by sharing alone: never had access
    w.account('beta-and-paid', {
      purchases: [
        ['beta', at(-20)],
        ['google_play', at(30)],
      ],
    });

    let counts = await sweepAccessEnded(w.env, at(0));
    assert.equal(counts.ended, 1, 'only the lapsed account ended');
    for (const id of ['paying', 'lifetime', 'viewer', 'beta-and-paid'])
      assert.equal(w.row(id), null, `${id}: access, or never had any`);
    const lapsed = w.row('lapsed');
    assert.equal(lapsed.ended_at, at(-3), 'ended when the purchase expired');
    assert.equal(lapsed.delete_at, at(90), '90 days from when it was seen');
    assert.equal(lapsed.notice, 'sent');
    assert.equal(w.mailTo('lapsed@example.invalid').length, 1, 'the notice');
    assert.match(String(w.sent[0]?.subject), /read-only/);
    assert.match(String(w.sent[0]?.text), /30 May 2027/, 'names the deletion date (UTC)');
    assert.match(
      String(w.sent[0]?.text),
      /https:\/\/myself\.example\/dashboard\/apps/,
      'the download link',
    );
    assert.ok(
      !String(w.sent[0]?.text).includes('lapsed@') && !String(w.sent[0]?.text).includes('job_'),
      'no ids',
    );

    const view = await accessEndedOf(w.env, 'lapsed', at(1));
    assert.deepEqual(view, {
      ended_at: new Date(at(-3)).toISOString(),
      delete_at: new Date(at(90)).toISOString(),
      deleted_at: null,
    });
    assert.equal(await accessEndedOf(w.env, 'paying', at(1)), null);

    // The same day again, and every day up to the reminder: nothing more is sent.
    await sweepAccessEnded(w.env, at(0) + 60_000);
    for (let d = 1; d < 83; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await sweepAccessEnded(w.env, at(d));
    assert.equal(w.mailTo('lapsed@example.invalid').length, 1, 'one notice, no repeats');
    assert.equal(w.row('lapsed').reminder, null);

    counts = await sweepAccessEnded(w.env, at(83));
    assert.equal(counts.reminders, 1);
    assert.equal(w.mailTo('lapsed@example.invalid').length, 2, 'the reminder, 7 days before');
    assert.match(
      String(w.mailTo('lapsed@example.invalid')[1]?.subject),
      /^Reminder: .*30 May 2027$/,
    );
    assert.equal(w.row('lapsed').delete_at, at(90), 'an on-time reminder keeps the date');
    for (let d = 84; d < 90; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await sweepAccessEnded(w.env, at(d));
    assert.equal(w.stores.get('lapsed')?.deletes.length, 0, 'nothing deleted before day 90');
    assert.equal(w.mailTo('lapsed@example.invalid').length, 2, 'one reminder');

    // One minute early, then the deadline, then later runs: one delete-everything job.
    await sweepAccessEnded(w.env, at(90) - 60_000);
    assert.equal(w.stores.get('lapsed')?.deletes.length, 0, 'not a minute early');
    counts = await sweepAccessEnded(w.env, at(90));
    assert.equal(counts.deleted, 1);
    await sweepAccessEnded(w.env, at(90) + 60_000);
    await sweepAccessEnded(w.env, at(91));
    await sweepAccessEnded(w.env, at(200));
    const deletes = w.stores.get('lapsed')?.deletes ?? [];
    assert.equal(deletes.length, 1, 'deleted exactly once');
    assert.deepEqual(deletes[0], { selection: { type: 'all' }, now: at(90) });
    assert.equal(w.row('lapsed').delete_job, 'job_lapsed', 'the job is recorded');
    assert.equal(w.row('lapsed').deleted_at, at(90));
    assert.equal(w.mailTo('lapsed@example.invalid').length, 2, 'no email after the deletion');
    for (const id of ['paying', 'lifetime', 'viewer', 'beta-and-paid'])
      assert.equal(w.stores.get(id)?.deletes.length, 0, `${id}: never deleted`);
  }

  // ---------------------------------------------------------------- access comes back
  {
    const w = world();
    w.account('renews', { purchases: [['app_store', at(-1)]] });
    w.account('returns', { purchases: [['google_play', at(-1)]] });
    await sweepAccessEnded(w.env, at(0));
    assert.ok(w.row('renews') && w.row('returns'));
    // The app refreshes its purchase (PUT /v1/connection/purchase), which calls accessRegained.
    w.buy('renews', 'app_store', at(400), 'renews-0');
    await accessRegained(w.env, 'renews');
    assert.equal(w.row('renews'), null, 'cancelled at once by the refresh');
    // A renewal recorded without the route (the cron sees it on its next run).
    w.buy('returns', 'google_play', at(400), 'returns-0');
    assert.equal(await accessEndedOf(w.env, 'returns', at(40)), null, 'the page shows access');
    const counts = await sweepAccessEnded(w.env, at(40));
    assert.equal(counts.cancelled, 1);
    assert.equal(w.row('returns'), null);
    for (let d = 41; d <= 100; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await sweepAccessEnded(w.env, at(d));
    for (const id of ['renews', 'returns'])
      assert.equal(w.stores.get(id)?.deletes.length, 0, `${id}: never deleted`);

    // Access back on the deletion day itself, before the run: the claim re-checks access.
    w.account('late', { purchases: [['app_store', at(-1)]] });
    for (let d = 0; d <= 89; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await sweepAccessEnded(w.env, at(d));
    assert.equal(w.row('late').reminder, 'sent');
    w.buy('late', 'app_store', at(500), 'late-1');
    await sweepAccessEnded(w.env, at(90));
    assert.equal(w.stores.get('late')?.deletes.length, 0, 'never deletes anyone with access');
    assert.equal(w.row('late'), null);
  }

  // ---------------------------------------------------------------- the family beta ends
  {
    const w = world();
    const betaEnd = Date.parse('2027-02-01T00:00:00Z');
    w.account('organizer', { purchases: [['beta', betaEnd]] });
    w.account('member', { purchases: [['beta', betaEnd]] });
    w.account('unlisted', { purchases: [['beta', betaEnd]] });
    w.sqlite.exec(`
      INSERT INTO beta_accounts(account_id, added) VALUES('organizer', 0);
      INSERT INTO families(family_id, organizer, created) VALUES('fam','organizer',0);
      INSERT INTO family_members(account_id, family_id, role, consent_age_reached, joined) VALUES
        ('organizer','fam','organizer',1,0), ('member','fam','member',1,0);`);
    const during = Date.parse('2027-01-20T03:17:00Z');
    await sweepAccessEnded(w.env, during);
    assert.equal(w.row('organizer'), null, 'listed: access');
    assert.equal(w.row('member'), null, "in a listed organizer's family: access");
    assert.ok(w.row('unlisted'), 'taken off the list: ended at once');
    // The owner extends the beta; the recorded beta plans still say 1 February.
    w.env.CLOUD_BETA_UNTIL = '2027-03-31';
    await sweepAccessEnded(w.env, Date.parse('2027-02-10T03:17:00Z'));
    assert.equal(w.row('organizer'), null, 'an extended beta still counts');
    // The beta is over.
    const after = Date.parse('2027-04-01T03:17:00Z');
    const counts = await sweepAccessEnded(w.env, after);
    assert.equal(counts.ended, 2, 'everyone on the beta');
    assert.equal(w.row('member').delete_at, after + 90 * day);
    assert.equal(w.mailTo('member@example.invalid').length, 1);
  }

  // ---------------------------------------------------------------- children and guardians
  {
    const w = world();
    w.account('guardian', { purchases: [['app_store', at(300)]] });
    w.account('child', { purchases: [['app_store', at(-1)]] }); // Family Sharing, lapsed
    w.account('orphan', { purchases: [['app_store', at(-1)]] }); // a child with no guardian left
    w.account('teen', { purchases: [['app_store', at(-1)]] }); // past the age of consent
    w.sqlite.exec(`
      INSERT INTO families(family_id, organizer, created) VALUES('fam','guardian',0);
      INSERT INTO family_members(account_id, family_id, role, guardian, consent_age_reached, joined) VALUES
        ('guardian','fam','organizer',NULL,1,0), ('child','fam','member','guardian',0,0),
        ('teen','fam','member','guardian',1,0);
      INSERT INTO minor_ages(account_id, birth_month, country) VALUES
        ('child','2017-05','US'), ('orphan','2016-02','DE'), ('teen','2010-01','US');
      INSERT INTO cloud_profiles(account_id, name, updated) VALUES('child','Sam',0);`);
    await sweepAccessEnded(w.env, at(0));
    assert.equal(w.mailTo('child@example.invalid').length, 0, "never the child's address");
    const toGuardian = w.mailTo('guardian@example.invalid');
    assert.equal(toGuardian.length, 1, 'the guardian is told');
    assert.match(String(toGuardian[0]?.text), /Sam's access/);
    assert.match(String(toGuardian[0]?.text), /as their guardian/);
    assert.equal(w.row('orphan').notice, 'no_address', 'no guardian: nobody is emailed');
    assert.equal(w.mailTo('teen@example.invalid').length, 1, 'past the age of consent: the teen');
    assert.equal(w.row('guardian'), null, "the guardian's own access is untouched");
    for (let d = 1; d <= 90; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await sweepAccessEnded(w.env, at(d));
    for (const id of ['child', 'orphan', 'teen'])
      assert.equal(w.stores.get(id)?.deletes.length, 1, `${id}: deleted like anyone`);
    assert.equal(w.stores.get('guardian')?.deletes.length, 0);
  }

  // ---------------------------------------------------------------- mail and store failures
  {
    const w = world();
    w.account('outage', { purchases: [['app_store', at(-1)]] });
    w.mail.down = true;
    for (let d = 0; d <= 95; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await sweepAccessEnded(w.env, at(d));
    assert.equal(w.row('outage').notice, null, 'not sent: still due');
    assert.equal(w.stores.get('outage')?.deletes.length, 0, 'no deletion without the emails');
    w.mail.down = false;
    await sweepAccessEnded(w.env, at(96));
    assert.equal(w.row('outage').notice, 'sent');
    assert.equal(w.row('outage').reminder, null, 'not both on one day');
    await sweepAccessEnded(w.env, at(97));
    assert.equal(w.row('outage').reminder, 'sent');
    assert.equal(w.row('outage').delete_at, at(104), 'a late reminder still gives 7 days');
    await sweepAccessEnded(w.env, at(103));
    assert.equal(w.stores.get('outage')?.deletes.length, 0);
    await sweepAccessEnded(w.env, at(104));
    assert.equal(w.stores.get('outage')?.deletes.length, 1);

    // An address that refuses mail for good doesn't hold the deletion forever.
    w.account('suppressed', { purchases: [['app_store', at(200)]] });
    w.buy('suppressed', 'app_store', at(199), 'suppressed-0');
    w.mail.permanent = true;
    for (let d = 200; d <= 290; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await sweepAccessEnded(w.env, at(d));
    assert.equal(w.row('suppressed').notice, 'failed:E_RECIPIENT_SUPPRESSED');
    assert.equal(w.stores.get('suppressed')?.deletes.length, 1);
    w.mail.permanent = false;

    // No mail binding: an address waits for it (production has one).
    w.account('unbound', { purchases: [['app_store', at(300)]] });
    w.buy('unbound', 'app_store', at(299), 'unbound-0');
    const binding = w.env.EMAIL;
    delete w.env.EMAIL;
    await sweepAccessEnded(w.env, at(301));
    assert.equal(w.row('unbound').notice, null);
    w.env.EMAIL = binding;

    // Nothing stored: no email, and the empty store's delete is harmless.
    w.account('empty', { bytes: 0, purchases: [['app_store', at(300)]] });
    w.buy('empty', 'app_store', at(299), 'empty-0');
    await sweepAccessEnded(w.env, at(302));
    assert.equal(w.row('empty').notice, 'nothing_stored');
    assert.equal(w.mailTo('empty@example.invalid').length, 0);

    // A store that fails to accept the delete: the claim is given back, the next run does it.
    w.account('flaky', { purchases: [['app_store', at(400)]] });
    w.buy('flaky', 'app_store', at(399), 'flaky-0');
    for (let d = 400; d < 490; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await sweepAccessEnded(w.env, at(d));
    const flaky = /** @type {{fail:boolean, deletes:unknown[]}} */ (w.stores.get('flaky'));
    flaky.fail = true;
    await sweepAccessEnded(w.env, at(490));
    assert.equal(w.row('flaky').deleted_at, null, 'given back');
    flaky.fail = false;
    await sweepAccessEnded(w.env, at(491));
    assert.equal(flaky.deletes.length, 1);
    assert.equal(w.row('flaky').delete_job, 'job_flaky');
  }

  // ---------------------------------------------------------------- the switch
  {
    const w = world();
    w.account('lapsed', { purchases: [['app_store', at(-1)]] });
    delete w.env.CLOUD_ACCESS_ENDED;
    for (let d = 0; d <= 100; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await sweepAccessEnded(w.env, at(d));
    assert.equal(w.row('lapsed'), null, 'off: nothing recorded');
    assert.equal(w.sent.length, 0, 'off: nobody emailed');
    assert.equal(w.stores.get('lapsed')?.deletes.length, 0, 'off: nothing deleted');
  }

  // ---------------------------------------------------------------- the email itself, and `only`
  {
    const w = world();
    w.account('named', { purchases: [['app_store', at(-1)]] });
    w.account('other', { purchases: [['app_store', at(-1)]] });
    w.sqlite
      .exec(`INSERT INTO cloud_profiles(account_id, name, updated) VALUES('named','<b>Sam</b>',0);
      INSERT INTO minor_ages(account_id, birth_month, country) VALUES('named','2018-01','US');
      INSERT INTO families(family_id, organizer, created) VALUES('fam','other',0);
      INSERT INTO family_members(account_id, family_id, role, guardian, consent_age_reached, joined) VALUES
        ('other','fam','organizer',NULL,1,0), ('named','fam','member','other',0,0);`);
    await sweepAccessEnded(w.env, at(0), ['named']);
    assert.equal(w.row('other'), null, 'only the listed accounts');
    const [email] = w.sent;
    assert.ok(email && !String(email.html).includes('<b>Sam'), 'names are escaped in HTML');
    assert.ok(email && !/[\r\n]/.test(email.subject), 'one-line subject');
  }
} finally {
  console.log = quiet;
  console.error = errors;
}
console.log('access ended: all checks passed');
