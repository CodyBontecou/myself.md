// When paid access ends (worker/cloud/access-ended.js; storage-api.md "When access ends"), with
// fictional accounts against the real directory schema in SQLite, fake stores and a fake mail
// binding: who counts as ended, the notice and the reminder each sent once, the deletion at day 90
// started exactly once, access coming back cancelling it, the family beta ending, a child's
// guardian written to instead of the child, mail outages holding the deletion back, and the switch.
// The read-only part (uploads refused, reads and the download kept) runs in local workerd:
// `npm run verify:isolation -- --only "access ended"`.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createCipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** Loaded by URL, so the script's type check stays out of the Worker's types. @param {string} path */
const workerModule = (path) => import(new URL(path, import.meta.url).href);
const {
  sweepAccessEnded: sweepWith,
  accessEndedOf,
  accessRegained,
} = await workerModule('../worker/cloud/access-ended.js');

const day = 86_400_000;
const start = Date.parse('2027-03-01T03:17:00Z');
/** @param {number} days */
const at = (days) => start + days * day;

/** @param {DatabaseSync} sqlite */
function d1(sqlite) {
  const db = {
    withSession: () => db,
    /** @param {Array<{run:()=>Promise<unknown>}>} statements */
    batch: async (statements) => {
      sqlite.exec('BEGIN');
      try {
        // oxlint-disable-next-line no-await-in-loop -- in order, inside one transaction
        for (const statement of statements) await statement.run();
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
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

const master = randomBytes(32).toString('hex');
/** A Google token sealed as worker/cloud/crypto.js sealPurchaseToken does. @param {string} reference @param {string} token */
function sealed(reference, token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(master, 'hex'), iv);
  cipher.setAAD(Buffer.from(`myselfmd-cloud:purchase-token:v1:google_play:${reference}`));
  const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([Buffer.from([1]), iv, body]).toString('base64');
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
    CLOUD_MASTER_KEY: master,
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
  /** Store references are numbers, as Apple's are. @type {Map<string, string>} */
  const refs = new Map();
  /** @param {string} name */
  const refOf = (name) => {
    if (!refs.has(name)) refs.set(name, String(100000 + refs.size));
    return String(refs.get(name));
  };
  /** @param {string} id @param {string} store @param {number|null} expires @param {string} name */
  const buy = (id, store, expires, name) => {
    const reference = store === 'beta' ? `${id}:health_md` : refOf(name);
    const product =
      store === 'google_play'
        ? 'health_md_premium_yearly'
        : expires === null
          ? 'com.codybontecou.obsidianhealth.unlock'
          : 'com.codybontecou.obsidianhealth.pro.yearly.v2';
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO cloud_purchases(store,reference,account_id,app,product_id,kind,expires_at,revoked,verified_at)
         VALUES(?,?,?,'health_md',?,?,?,0,0)`,
      )
      .run(store, reference, id, product, expires === null ? 'lifetime' : 'subscription', expires);
    if (store === 'google_play')
      sqlite
        .prepare(
          'INSERT OR REPLACE INTO cloud_purchase_checks(store,reference,account_id,token) VALUES(?,?,?,?)',
        )
        .run(store, reference, id, sealed(reference, `token-${reference}`));
  };
  /** The stores, faked: they agree with what is stored, unless a case says otherwise. */
  const clock = { now: 0 };
  /** reference → what the store says, overriding the stored row. @type {Map<string, {expires?:number, revoked?:boolean}>} */
  const truth = new Map();
  /** Stores that can't be reached. */
  const down = { apple: false, google: false };
  /** @param {string} reference */
  const said = (reference) => {
    const stored = /** @type {any} */ (
      sqlite
        .prepare('SELECT expires_at, revoked FROM cloud_purchases WHERE reference=?')
        .get(reference)
    );
    const override = truth.get(reference) ?? {};
    return {
      expires: override.expires ?? stored?.expires_at ?? null,
      revoked: override.revoked ?? Boolean(stored?.revoked),
    };
  };
  const clients = {
    apple: async () => {
      if (down.apple) throw new Error('Apple verification is temporarily unavailable.');
      return {
        library: {},
        verifier: {
          /** @param {any} payload */
          verifyAndDecodeTransaction: async (payload) => payload,
          /** @param {any} payload */
          verifyAndDecodeRenewalInfo: async (payload) => payload,
        },
        client: {
          /** @param {string} original */
          getAllSubscriptionStatuses: async (original) => {
            const { expires, revoked } = said(original);
            const status = revoked ? 5 : expires !== null && expires > clock.now ? 1 : 2;
            return {
              data: [
                {
                  lastTransactions: [
                    {
                      status,
                      originalTransactionId: original,
                      signedTransactionInfo: {
                        expiresDate: expires,
                        revocationDate: revoked ? 1 : undefined,
                      },
                    },
                  ],
                },
              ],
            };
          },
          /** @param {string} id */
          getTransactionInfo: async (id) => ({
            signedTransactionInfo: { revocationDate: said(id).revoked ? 1 : undefined },
          }),
        },
      };
    },
    google: async () => {
      if (down.google) throw new Error('Google Play verification is not configured.');
      return {
        /** @param {{url:string}} options */
        request: async ({ url }) => {
          const reference = decodeURIComponent(String(url.split('/tokens/')[1])).replace(
            'token-',
            '',
          );
          const { expires } = said(reference);
          const active = expires !== null && expires > clock.now;
          return {
            data: {
              subscriptionState: active
                ? 'SUBSCRIPTION_STATE_ACTIVE'
                : 'SUBSCRIPTION_STATE_EXPIRED',
              lineItems: [
                {
                  productId: 'health_md_premium_yearly',
                  expiryTime: new Date(Number(expires ?? 0)).toISOString(),
                },
              ],
            },
          };
        },
      };
    },
  };
  /** @param {number} now @param {string[]|null} [only] */
  const sweep = (now, only = null) => {
    clock.now = now;
    return sweepWith(env, now, only, clients);
  };
  /** @param {string} id */
  const row = (id) =>
    /** @type {any} */ (
      sqlite.prepare('SELECT * FROM cloud_access_ended WHERE account_id=?').get(id) ?? null
    );
  /** @param {string} to */
  const mailTo = (to) => sent.filter((message) => message.to === to);
  return { sqlite, env, stores, sent, mail, account, buy, row, mailTo, sweep, truth, down, refOf };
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

    let counts = await w.sweep(at(0));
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
    await w.sweep(at(0) + 60_000);
    for (let d = 1; d < 83; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await w.sweep(at(d));
    assert.equal(w.mailTo('lapsed@example.invalid').length, 1, 'one notice, no repeats');
    assert.equal(w.row('lapsed').reminder, null);

    counts = await w.sweep(at(83));
    assert.equal(counts.reminders, 1);
    assert.equal(w.mailTo('lapsed@example.invalid').length, 2, 'the reminder, 7 days before');
    assert.match(
      String(w.mailTo('lapsed@example.invalid')[1]?.subject),
      /^Reminder: .*30 May 2027$/,
    );
    assert.equal(w.row('lapsed').delete_at, at(90), 'an on-time reminder keeps the date');
    for (let d = 84; d < 90; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await w.sweep(at(d));
    assert.equal(w.stores.get('lapsed')?.deletes.length, 0, 'nothing deleted before day 90');
    assert.equal(w.mailTo('lapsed@example.invalid').length, 2, 'one reminder');

    // One minute early, then the deadline, then later runs: one delete-everything job.
    await w.sweep(at(90) - 60_000);
    assert.equal(w.stores.get('lapsed')?.deletes.length, 0, 'not a minute early');
    counts = await w.sweep(at(90));
    assert.equal(counts.deleted, 1);
    await w.sweep(at(90) + 60_000);
    await w.sweep(at(91));
    await w.sweep(at(200));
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
    await w.sweep(at(0));
    assert.ok(w.row('renews') && w.row('returns'));
    // The app refreshes its purchase (PUT /v1/connection/purchase), which calls accessRegained.
    w.buy('renews', 'app_store', at(400), 'renews-0');
    await accessRegained(w.env, 'renews');
    assert.equal(w.row('renews'), null, 'cancelled at once by the refresh');
    // A renewal recorded without the route (the cron sees it on its next run).
    w.buy('returns', 'google_play', at(400), 'returns-0');
    assert.equal(await accessEndedOf(w.env, 'returns', at(40)), null, 'the page shows access');
    const counts = await w.sweep(at(40));
    assert.equal(counts.cancelled, 1);
    assert.equal(w.row('returns'), null);
    for (let d = 41; d <= 100; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await w.sweep(at(d));
    for (const id of ['renews', 'returns'])
      assert.equal(w.stores.get(id)?.deletes.length, 0, `${id}: never deleted`);

    // Access back on the deletion day itself, before the run: the claim re-checks access.
    w.account('late', { purchases: [['app_store', at(-1)]] });
    for (let d = 0; d <= 89; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await w.sweep(at(d));
    assert.equal(w.row('late').reminder, 'sent');
    w.buy('late', 'app_store', at(500), 'late-1');
    await w.sweep(at(90));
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
    await w.sweep(during);
    assert.equal(w.row('organizer'), null, 'listed: access');
    assert.equal(w.row('member'), null, "in a listed organizer's family: access");
    assert.ok(w.row('unlisted'), 'taken off the list: ended at once');
    // The owner extends the beta; the recorded beta plans still say 1 February.
    w.env.CLOUD_BETA_UNTIL = '2027-03-31';
    await w.sweep(Date.parse('2027-02-10T03:17:00Z'));
    assert.equal(w.row('organizer'), null, 'an extended beta still counts');
    // The beta is over.
    const after = Date.parse('2027-04-01T03:17:00Z');
    const counts = await w.sweep(after);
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
    await w.sweep(at(0));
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
      await w.sweep(at(d));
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
      await w.sweep(at(d));
    assert.equal(w.row('outage').notice, null, 'not sent: still due');
    assert.equal(w.stores.get('outage')?.deletes.length, 0, 'no deletion without the emails');
    w.mail.down = false;
    await w.sweep(at(96));
    assert.equal(w.row('outage').notice, 'sent');
    assert.equal(w.row('outage').reminder, null, 'not both on one day');
    await w.sweep(at(97));
    assert.equal(w.row('outage').reminder, 'sent');
    assert.equal(w.row('outage').delete_at, at(104), 'a late reminder still gives 7 days');
    await w.sweep(at(103));
    assert.equal(w.stores.get('outage')?.deletes.length, 0);
    await w.sweep(at(104));
    assert.equal(w.stores.get('outage')?.deletes.length, 1);

    // An address that refuses mail for good doesn't hold the deletion forever.
    w.account('suppressed', { purchases: [['app_store', at(200)]] });
    w.buy('suppressed', 'app_store', at(199), 'suppressed-0');
    w.mail.permanent = true;
    for (let d = 200; d <= 290; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await w.sweep(at(d));
    assert.equal(w.row('suppressed').notice, 'failed:E_RECIPIENT_SUPPRESSED');
    assert.equal(w.stores.get('suppressed')?.deletes.length, 1);
    w.mail.permanent = false;

    // No mail binding: an address waits for it (production has one).
    w.account('unbound', { purchases: [['app_store', at(300)]] });
    w.buy('unbound', 'app_store', at(299), 'unbound-0');
    const binding = w.env.EMAIL;
    delete w.env.EMAIL;
    await w.sweep(at(301));
    assert.equal(w.row('unbound').notice, null);
    w.env.EMAIL = binding;

    // Nothing stored: no email, and the empty store's delete is harmless.
    w.account('empty', { bytes: 0, purchases: [['app_store', at(300)]] });
    w.buy('empty', 'app_store', at(299), 'empty-0');
    await w.sweep(at(302));
    assert.equal(w.row('empty').notice, 'nothing_stored');
    assert.equal(w.mailTo('empty@example.invalid').length, 0);

    // A store that fails to accept the delete: the claim is given back, the next run does it.
    w.account('flaky', { purchases: [['app_store', at(400)]] });
    w.buy('flaky', 'app_store', at(399), 'flaky-0');
    for (let d = 400; d < 490; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await w.sweep(at(d));
    const flaky = /** @type {{fail:boolean, deletes:unknown[]}} */ (w.stores.get('flaky'));
    flaky.fail = true;
    await w.sweep(at(490));
    assert.equal(w.row('flaky').deleted_at, null, 'given back');
    flaky.fail = false;
    await w.sweep(at(491));
    assert.equal(flaky.deletes.length, 1);
    assert.equal(w.row('flaky').delete_job, 'job_flaky');
  }

  // ---------------------------------------------------------------- the stores must confirm it
  {
    const w = world();
    // The app never reported a renewal: the stored expiry is stale, Apple says it renewed.
    w.account('stale', { purchases: [['app_store', at(-1)]] });
    w.truth.set(w.refOf('stale-0'), { expires: at(364) });
    let counts = await w.sweep(at(0));
    assert.equal(w.row('stale'), null, 'renewed at the store: never ended');
    assert.equal(counts.renewed, 1);
    assert.ok(
      Number(
        w.sqlite.prepare('SELECT expires_at e FROM cloud_purchases WHERE account_id=?').get('stale')
          ?.e,
      ) >= at(364),
      'the renewal is recorded, so uploads work again',
    );

    // Apple can't be asked: wait, record nothing; once it answers, the 90 days start then.
    w.account('unsure', { purchases: [['app_store', at(-1)]] });
    w.down.apple = true;
    for (let d = 1; d <= 120; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await w.sweep(at(d));
    assert.equal(w.row('unsure'), null, 'Apple unavailable: no 90 days');
    assert.equal(w.sent.length, 0);
    assert.equal(w.stores.get('unsure')?.deletes.length, 0);
    w.down.apple = false;
    counts = await w.sweep(at(121));
    assert.equal(w.row('unsure').delete_at, at(121 + 90), 'from when Apple confirmed it');

    // A Google purchase recorded before tokens were kept can't be asked: it waits, for good.
    w.account('tokenless', { purchases: [['google_play', at(130)]] });
    w.sqlite.prepare('DELETE FROM cloud_purchase_checks WHERE account_id=?').run('tokenless');
    for (let d = 131; d <= 260; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await w.sweep(at(d));
    assert.equal(w.row('tokenless'), null, 'no token: never ended');
    assert.equal(w.stores.get('tokenless')?.deletes.length, 0);
    // With its token (the app refreshed its purchase), Google confirms it and the 90 days start.
    w.buy('tokenless', 'google_play', at(130), 'tokenless-0');
    await w.sweep(at(261));
    assert.ok(w.row('tokenless'), 'Google confirmed it ended');
  }
  {
    const w = world();
    // A lifetime purchase refunded at Apple: found by the weekly re-check, then the 90 days.
    w.account('refunded', { purchases: [['app_store', null]] });
    w.account('kept', { purchases: [['app_store', null]] });
    let counts = await w.sweep(at(0));
    assert.equal(counts.rechecked, 2, 'every purchase that counts is asked');
    assert.equal(w.row('refunded'), null);
    w.truth.set(w.refOf('refunded-0'), { revoked: true });
    counts = await w.sweep(at(3));
    assert.equal(counts.rechecked, 0, 'asked at most weekly');
    counts = await w.sweep(at(7));
    assert.equal(counts.rechecked, 2);
    assert.equal(counts.refunded, 1);
    assert.equal(counts.ended, 1, 'the refund ends access in the same run');
    assert.equal(w.row('refunded').delete_at, at(97));
    assert.equal(w.row('kept'), null);
    assert.equal(
      w.sqlite.prepare('SELECT revoked FROM cloud_purchases WHERE account_id=?').get('refunded')
        ?.revoked,
      1,
      'uploads stop too',
    );

    // Renewed at the store during the 90 days, without the app: the last check before deleting
    // finds it, and nothing is deleted.
    w.account('comeback', { purchases: [['app_store', at(-1)]] });
    for (let d = 8; d <= 97; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await w.sweep(at(d));
    assert.equal(w.row('comeback').reminder, 'sent');
    w.truth.set(w.refOf('comeback-0'), { expires: at(500) });
    await w.sweep(at(98));
    assert.equal(w.stores.get('comeback')?.deletes.length, 0, 'renewed: not deleted');
    await w.sweep(at(99));
    assert.equal(w.row('comeback'), null, 'and cancelled');

    // The store can't be asked on the deletion day: wait, delete once it answers.
    w.account('cloudy', { purchases: [['app_store', at(100)]] });
    for (let d = 101; d <= 190; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await w.sweep(at(d));
    assert.equal(w.row('cloudy').reminder, 'sent');
    w.down.apple = true;
    await w.sweep(at(192));
    assert.equal(w.stores.get('cloudy')?.deletes.length, 0, 'store unavailable: no deletion');
    w.down.apple = false;
    await w.sweep(at(193));
    assert.equal(w.stores.get('cloudy')?.deletes.length, 1);
  }

  // ---------------------------------------------------------------- the switch
  {
    const w = world();
    w.account('lapsed', { purchases: [['app_store', at(-1)]] });
    delete w.env.CLOUD_ACCESS_ENDED;
    for (let d = 0; d <= 100; d += 1)
      // oxlint-disable-next-line no-await-in-loop
      await w.sweep(at(d));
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
    await w.sweep(at(0), ['named']);
    assert.equal(w.row('other'), null, 'only the listed accounts');
    const [email] = w.sent;
    assert.ok(email && !String(email.html).includes('<b>Sam'), 'names are escaped in HTML');
    assert.ok(email && !/[\r\n]/.test(email.subject), 'one-line subject');
  }

  // ---------------------------------------------------------------- the brand of the last sign-in
  {
    const w = world();
    w.env.HOSTS = 'healthmd https://cloud.example';
    w.account('health', { purchases: [['app_store', at(-1)]] });
    w.account('both', { purchases: [['app_store', at(-1)]] });
    w.account('never', { purchases: [['app_store', at(-1)]] });
    // Signed in last on the Health.md host; on both, last on myself.md's; never recorded.
    w.sqlite.exec(`INSERT INTO sign_in_hosts(subject, brand, at) VALUES
      ('https://fixture.invalid|user-health', 'healthmd', 2),
      ('https://fixture.invalid|user-both', 'myselfmd', 3)`);
    await w.sweep(at(0));
    const [health] = w.mailTo('health@example.invalid');
    assert.deepEqual(/** @type {any} */ (health).from, {
      email: 'support@healthmd.app',
      name: 'Health.md',
    });
    assert.match(String(health?.subject), /^Your Health\.md Cloud data is now read-only$/);
    assert.match(String(health?.text), /https:\/\/cloud\.example\/dashboard\/apps/);
    assert.ok(!String(health?.text).includes('myself'), 'no myself.md in a Health.md email');
    for (const to of ['both@example.invalid', 'never@example.invalid']) {
      const [mail] = w.mailTo(to);
      assert.deepEqual(/** @type {any} */ (mail).from, {
        email: 'support@myself.md',
        name: 'myself.md',
      });
      assert.match(String(mail?.subject), /myself\.md Cloud/);
      assert.match(String(mail?.text), /https:\/\/myself\.example\/dashboard\/apps/);
    }
  }
} finally {
  console.log = quiet;
  console.error = errors;
}
console.log('access ended: all checks passed');
