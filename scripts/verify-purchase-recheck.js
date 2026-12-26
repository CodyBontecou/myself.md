// Asking Apple and Google again about a stored Cloud purchase (worker/cloud/purchase-recheck.js),
// against fake store clients that answer as the App Store Server API and the Play Developer API
// do, on the real directory schema in SQLite: subscription statuses, grace periods, Family Sharing,
// lifetime refunds, Google's states and its 410, the sealed Google token, and every way the answer
// is "unavailable" (then the cron waits). How the cron uses it: `npm run verify:access-ended`.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** Loaded by URL, so the script's type check stays out of the Worker's types. @param {string} path */
const workerModule = (path) => import(new URL(path, import.meta.url).href);
const { recheckPurchase, recheckAccount, rememberPurchaseToken } = await workerModule(
  '../worker/cloud/purchase-recheck.js',
);

const day = 86_400_000;
const now = Date.parse('2027-03-01T03:17:00Z');
const sqlite = new DatabaseSync(':memory:');
sqlite.exec(readFileSync(new URL('../worker/directory.sql', import.meta.url), 'utf8'));
const db = {
  withSession: () => db,
  /** @param {string} sql */
  prepare: (sql) => ({
    /** @param {...any} values */
    bind: (...values) => ({
      first: async () => sqlite.prepare(sql).get(...values) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
      run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
    }),
  }),
  /** @param {Array<{run:()=>Promise<unknown>}>} statements */
  batch: async (statements) => {
    // oxlint-disable-next-line no-await-in-loop -- in order, as D1 runs a batch
    for (const statement of statements) await statement.run();
  },
};
const env = /** @type {any} */ ({
  DIRECTORY: db,
  CLOUD_MASTER_KEY: randomBytes(32).toString('hex'),
  PUBLIC_URL: 'https://myself.md',
});

/** @param {Partial<Record<string, unknown>>} fields */
const row = (fields) => ({
  store: 'app_store',
  reference: '2000000000000001',
  account_id: 'acct',
  app: 'health_md',
  product_id: 'com.codybontecou.obsidianhealth.pro.yearly.v2',
  kind: 'subscription',
  expires_at: now - day,
  revoked: 0,
  ...fields,
});

/** Apple, faked. @param {{statuses?:any, transaction?:any, fail?:boolean}} answers @param {string[]} [asked] */
const apple = (answers, asked = []) => ({
  apple: async () => {
    if (answers.fail) throw new Error('Apple purchase verification is not configured.');
    return {
      library: {},
      verifier: {
        /** @param {any} payload */
        verifyAndDecodeTransaction: async (payload) => payload,
        /** @param {any} payload */
        verifyAndDecodeRenewalInfo: async (payload) => payload,
      },
      client: {
        /** @param {string} id */
        getAllSubscriptionStatuses: async (id) => {
          asked.push(`status:${id}`);
          return answers.statuses;
        },
        /** @param {string} id */
        getTransactionInfo: async (id) => {
          asked.push(`transaction:${id}`);
          return answers.transaction;
        },
      },
    };
  },
  google: async () => {
    throw new Error('not Google');
  },
});
/** @param {number} status @param {any} transaction @param {any} [renewal] @param {string} [original] */
const statuses = (status, transaction, renewal, original = '2000000000000001') => ({
  data: [
    {
      lastTransactions: [
        {
          status,
          originalTransactionId: original,
          signedTransactionInfo: transaction,
          signedRenewalInfo: renewal,
        },
      ],
    },
  ],
});

// ---------------------------------------------------------------- Apple subscriptions
assert.deepEqual(
  await recheckPurchase(
    env,
    row({}),
    now,
    apple({ statuses: statuses(1, { expiresDate: now + 30 * day }) }),
  ),
  { state: 'current', expiresAt: now + 30 * day, revoked: false },
  'active: the new expiry is recorded',
);
assert.deepEqual(
  await recheckPurchase(
    env,
    row({}),
    now,
    apple({
      statuses: statuses(4, { expiresDate: now - day }, { gracePeriodExpiresDate: now + 6 * day }),
    }),
  ),
  { state: 'current', expiresAt: now + 6 * day, revoked: false },
  'billing grace period: paid until it ends',
);
assert.deepEqual(
  await recheckPurchase(
    env,
    row({}),
    now,
    apple({ statuses: statuses(3, { expiresDate: now - 2 * day }) }),
  ),
  { state: 'current', expiresAt: now - 2 * day, revoked: false },
  'billing retry without grace: ended',
);
assert.deepEqual(
  await recheckPurchase(
    env,
    row({ expires_at: now + 200 * day }),
    now,
    apple({ statuses: statuses(5, { expiresDate: now + 200 * day, revocationDate: now - day }) }),
  ),
  { state: 'current', expiresAt: now, revoked: true },
  'refunded subscription: ended now, revoked',
);
{
  const asked = /** @type {string[]} */ ([]);
  await recheckPurchase(
    env,
    row({ reference: 'family:2000000000000009:2000000000000077' }),
    now,
    apple(
      { statuses: statuses(1, { expiresDate: now + day }, undefined, '2000000000000009') },
      asked,
    ),
  );
  assert.deepEqual(asked, ['status:2000000000000009'], "Family Sharing: the organizer's original");
}
for (const [why, answers, fields] of /** @type {const} */ ([
  ['no status for this purchase', { statuses: { data: [] } }, {}],
  [
    'another subscription only',
    { statuses: statuses(1, { expiresDate: now + day }, undefined, '1') },
    {},
  ],
  ['Apple not configured', { fail: true }, {}],
  ['a reference that is no transaction', { statuses: statuses(1, {}) }, { reference: 'nonsense' }],
]))
  assert.equal(
    // oxlint-disable-next-line no-await-in-loop
    (await recheckPurchase(env, row(fields), now, apple(answers))).state,
    'unavailable',
    why,
  );

// ---------------------------------------------------------------- Apple lifetime and downloads
const lifetime = {
  kind: 'lifetime',
  expires_at: null,
  product_id: 'com.codybontecou.obsidianhealth.unlock',
};
assert.deepEqual(
  await recheckPurchase(
    env,
    row(lifetime),
    now,
    apple({ transaction: { signedTransactionInfo: {} } }),
  ),
  { state: 'current', expiresAt: null, revoked: false },
);
assert.deepEqual(
  await recheckPurchase(
    env,
    row(lifetime),
    now,
    apple({ transaction: { signedTransactionInfo: { revocationDate: now - day } } }),
  ),
  { state: 'current', expiresAt: null, revoked: true },
  'a refunded lifetime purchase is found',
);
assert.equal(
  (await recheckPurchase(env, row(lifetime), now, apple({ transaction: {} }))).state,
  'unavailable',
);
assert.deepEqual(
  await recheckPurchase(
    env,
    row({ reference: 'app:42', kind: 'paid_download', expires_at: null }),
    now,
    apple({ fail: true }),
  ),
  { state: 'current', expiresAt: null, revoked: false },
  'a paid download never ends, and Apple is not asked',
);

// ---------------------------------------------------------------- beta and test purchases
assert.equal(
  (await recheckPurchase(env, row({ store: 'beta' }), now, apple({ fail: true }))).state,
  'current',
);
assert.equal(
  (await recheckPurchase(env, row({ reference: 'test:x' }), now, apple({ fail: true }))).state,
  'unavailable',
  'a test purchase is no proof on myself.md',
);
assert.equal(
  (
    await recheckPurchase(
      { ...env, PUBLIC_URL: 'http://127.0.0.1', ALLOW_HTTP_DEV: '1' },
      row({ reference: 'test:x' }),
      now,
      apple({ fail: true }),
    )
  ).state,
  'current',
  'locally a test purchase is its own truth',
);

// ---------------------------------------------------------------- Google
sqlite.exec(`INSERT INTO cloud_purchases(store,reference,account_id,app,product_id,kind,expires_at,revoked,verified_at) VALUES
  ('google_play','sub:g1','acct','health_md','health_md_premium_yearly','subscription',${now - day},0,0),
  ('google_play','order:g2','acct','health_md','health_md_premium_yearly','lifetime',NULL,0,0)`);
await rememberPurchaseToken(env, 'sub:g1', 'acct', 'secret-token/1');
await rememberPurchaseToken(env, 'sub:g1', 'someone-else', 'stolen');
const stored = /** @type {any} */ (
  sqlite
    .prepare("SELECT token, account_id FROM cloud_purchase_checks WHERE reference='sub:g1'")
    .get()
);
assert.equal(stored.account_id, 'acct', 'only the account the purchase is bound to');
assert.ok(!String(stored.token).includes('secret-token'), 'sealed, not stored as sent');

/** Google, faked. @param {any} data @param {number} [status] @param {string[]} [urls] */
const google = (data, status, urls = []) => ({
  apple: async () => {
    throw new Error('not Apple');
  },
  google: async () => ({
    /** @param {{url:string}} options */
    request: async ({ url }) => {
      urls.push(url);
      if (status) throw Object.assign(new Error('HTTP'), { response: { status } });
      return { data };
    },
  }),
});
const sub = row({
  store: 'google_play',
  reference: 'sub:g1',
  product_id: 'health_md_premium_yearly',
});
/** @param {string} state @param {number} expiry */
const subscription = (state, expiry) => ({
  subscriptionState: state,
  lineItems: [
    { productId: 'health_md_premium_yearly', expiryTime: new Date(expiry).toISOString() },
  ],
});
{
  const urls = /** @type {string[]} */ ([]);
  assert.deepEqual(
    await recheckPurchase(
      env,
      sub,
      now,
      google(subscription('SUBSCRIPTION_STATE_ACTIVE', now + 9 * day), 0, urls),
    ),
    { state: 'current', expiresAt: now + 9 * day, revoked: false },
  );
  assert.ok(
    urls[0]?.endsWith(`/subscriptionsv2/tokens/${encodeURIComponent('secret-token/1')}`),
    'the token, opened',
  );
}
assert.equal(
  (
    await recheckPurchase(
      env,
      sub,
      now,
      google(subscription('SUBSCRIPTION_STATE_CANCELED', now + 3 * day)),
    )
  ).expiresAt,
  now + 3 * day,
  'renewal cancelled: paid until expiry',
);
for (const state of [
  'SUBSCRIPTION_STATE_EXPIRED',
  'SUBSCRIPTION_STATE_ON_HOLD',
  'SUBSCRIPTION_STATE_PAUSED',
])
  assert.deepEqual(
    // oxlint-disable-next-line no-await-in-loop
    await recheckPurchase(env, sub, now, google(subscription(state, now - 4 * day))),
    { state: 'current', expiresAt: now - 4 * day, revoked: false },
    state,
  );
assert.equal(
  (await recheckPurchase(env, sub, now, google(null, 410))).state,
  'current',
  "410: Google dropped a long-ended subscription's token",
);
for (const status of [400, 401, 403, 404, 500, 503])
  assert.equal(
    // oxlint-disable-next-line no-await-in-loop
    (await recheckPurchase(env, sub, now, google(null, status))).state,
    'unavailable',
    `HTTP ${status}: wait`,
  );
const order = row({
  store: 'google_play',
  reference: 'order:g2',
  kind: 'lifetime',
  expires_at: null,
  product_id: 'health_md_premium_yearly',
});
assert.equal(
  (await recheckPurchase(env, order, now, google({ purchaseState: 1 }))).state,
  'unavailable',
  'no token kept for this purchase: wait',
);
await rememberPurchaseToken(env, 'order:g2', 'acct', 'order-token');
// A one-time product id, as the app config lists them (Whereday's lifetime export).
const oneTime = { ...order, app: 'whereday', product_id: 'whereday_export_lifetime' };
assert.deepEqual(
  await recheckPurchase(env, oneTime, now, google({ purchaseState: 1 })),
  { state: 'current', expiresAt: null, revoked: true },
  'a refunded one-time purchase',
);
assert.deepEqual(await recheckPurchase(env, oneTime, now, google({ purchaseState: 0 })), {
  state: 'current',
  expiresAt: null,
  revoked: false,
});
assert.equal(
  (await recheckPurchase(env, oneTime, now, google({ purchaseState: 2 }))).state,
  'unavailable',
);

// ---------------------------------------------------------------- recording the answers
sqlite.exec(`INSERT INTO cloud_purchases(store,reference,account_id,app,product_id,kind,expires_at,revoked,verified_at) VALUES
  ('app_store','2000000000000001','acct2','health_md','com.codybontecou.obsidianhealth.pro.yearly.v2','subscription',${now - day},0,0),
  ('beta','acct2:health_md','acct2','health_md',NULL,'beta',${now - day},0,0)`);
assert.equal(
  await recheckAccount(
    env,
    'acct2',
    now,
    apple({ statuses: statuses(1, { expiresDate: now + 300 * day }) }),
  ),
  true,
);
const updated = /** @type {any} */ (
  sqlite
    .prepare(
      "SELECT expires_at, revoked FROM cloud_purchases WHERE account_id='acct2' AND store='app_store'",
    )
    .get()
);
assert.equal(updated.expires_at, now + 300 * day, 'the renewal is stored');
const check = /** @type {any} */ (
  sqlite
    .prepare("SELECT checked_at, outcome FROM cloud_purchase_checks WHERE account_id='acct2'")
    .get()
);
assert.deepEqual({ ...check }, { checked_at: now, outcome: 'ok' });
assert.equal(await recheckAccount(env, 'acct2', now + day, apple({ fail: true })), false, 'wait');
assert.equal(
  /** @type {any} */ (
    sqlite
      .prepare(
        "SELECT expires_at FROM cloud_purchases WHERE account_id='acct2' AND store='app_store'",
      )
      .get()
  ).expires_at,
  now + 300 * day,
  'an unavailable store changes nothing',
);
console.log('purchase re-check: Apple, Google, tokens and waiting pass');
