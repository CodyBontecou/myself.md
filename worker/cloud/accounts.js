// myself.md Cloud accounts: an opaque account id per signed-in person and the region that
// holds their data. The directory (D1) stores only this routing; data stays in CloudStore.
import { purchaseCountsSql } from './beta.js';
import { sharingAccountDeleted } from './sharing-account.js';
import { includedQuotaBytes } from '../../core/cloud-apps.js';
import { syntheticLoginAllowed, syntheticTester } from './test-purchases.js';
import { regionForCountry } from '../../core/cloud-regions.js';

/** @typedef {import('../../core/cloud-regions.js').Region} Region */

/** A new opaque account id: 22 base64url characters, never derived from email or subject. */
function newAccountId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

/** The account id and region for a signed-in OAuth subject, created on first use. The region is
 * fixed when the account is created and doesn't change in v1.
 * @param {Env} env @param {string} subject @param {string|null|undefined} country
 * @returns {Promise<{accountId:string,region:Region}>} */
export async function accountOf(env, subject, country) {
  const db = env.DIRECTORY.withSession('first-primary');
  const existing = await db
    .prepare('SELECT account_id,region FROM cloud_accounts WHERE subject=?')
    .bind(subject)
    .first();
  if (existing)
    return { accountId: String(existing.account_id), region: asRegion(existing.region) };
  // Synthetic staging testers have a fixed region (10–12 in the EU), whichever route creates them.
  const tester = syntheticLoginAllowed(env)
    ? syntheticTester(subject.slice(subject.indexOf('|') + 1))
    : null;
  const region = tester?.region ?? regionForCountry(country);
  await db
    .prepare(
      'INSERT INTO cloud_accounts(account_id,subject,region,created) VALUES(?,?,?,?) ON CONFLICT(subject) DO NOTHING',
    )
    .bind(newAccountId(), subject, region, Date.now())
    .run();
  const created = await db
    .prepare('SELECT account_id,region FROM cloud_accounts WHERE subject=?')
    .bind(subject)
    .first();
  if (!created) throw new Error('Cloud account could not be created.');
  return { accountId: String(created.account_id), region: asRegion(created.region) };
}

/** @param {Env} env @param {string} accountId @returns {Promise<Region|null>} */
export async function regionOf(env, accountId) {
  const row = await env.DIRECTORY.withSession('first-primary')
    .prepare('SELECT region FROM cloud_accounts WHERE account_id=?')
    .bind(accountId)
    .first();
  return row ? asRegion(row.region) : null;
}

/** The owner's store, in the owner's region. Returns null for an unknown account.
 * @param {Env} env @param {string} accountId */
export async function ownerStore(env, accountId) {
  const region = await regionOf(env, accountId);
  return region ? storeIn(env, accountId, region) : null;
}

/** @param {Env} env @param {string} accountId @param {Region} region */
export function storeIn(env, accountId, region) {
  if (region !== 'eu') return env.CLOUD_STORES.getByName(accountId);
  // Local workerd doesn't implement jurisdictions; local fixtures (ALLOW_HTTP_DEV=1 only) keep
  // EU stores apart by name instead. Production always uses the EU jurisdiction.
  if (env.ALLOW_HTTP_DEV === '1') return env.CLOUD_STORES.getByName(`eu/${accountId}`);
  return env.CLOUD_STORES.jurisdiction('eu').getByName(accountId);
}

/** The account's R2 bucket for its region. @param {Env} env @param {Region} region */
export function bucketFor(env, region) {
  return region === 'eu' ? env.CLOUD_EU : env.CLOUD_US;
}

/** @param {unknown} value @returns {Region} */
function asRegion(value) {
  if (value === 'us' || value === 'eu') return value;
  throw new Error('Invalid cloud region.');
}

const forever = 9007199254740991;

/** The account's plan from its verified app purchases. Any active paid app purchase gives the
 * included tier (Plus comes later). Local fixtures (ALLOW_HTTP_DEV=1 only) may lower the quota
 * with CLOUD_TEST_QUOTA_BYTES.
 * @param {Env} env @param {string} accountId @param {number} now */
export async function planOf(env, accountId, now) {
  const { results } = await env.DIRECTORY.withSession('first-primary')
    .prepare(
      `SELECT app, MAX(CASE WHEN expires_at IS NULL THEN ${forever} ELSE expires_at END) until
       FROM cloud_purchases p WHERE account_id=? AND revoked=0 AND ${purchaseCountsSql('p')} GROUP BY app ORDER BY until DESC, app`,
    )
    .bind(accountId)
    .all();
  const apps = results.map((row) => ({
    app: String(row.app),
    active: Number(row.until) > now,
    expires_at: Number(row.until) >= forever ? null : new Date(Number(row.until)).toISOString(),
  }));
  const active = apps.filter((app) => app.active);
  return {
    tier: active.length ? /** @type {const} */ ('included') : /** @type {const} */ ('none'),
    source_app: active[0]?.app ?? null,
    active: active.length > 0,
    quota_bytes: quotaFor(env, active.length > 0),
    apps,
  };
}

/** @param {Env} env @param {boolean} planActive */
export function quotaFor(env, planActive) {
  if (!planActive) return 0;
  const test = /** @type {{CLOUD_TEST_QUOTA_BYTES?:string}} */ (env).CLOUD_TEST_QUOTA_BYTES;
  return env.ALLOW_HTTP_DEV === '1' && test ? Number(test) : includedQuotaBytes;
}

/** The account for a subject, without creating one. @param {Env} env @param {string} subject */
export async function existingAccount(env, subject) {
  const row = await env.DIRECTORY.withSession('first-primary')
    .prepare('SELECT account_id,region FROM cloud_accounts WHERE subject=?')
    .bind(subject)
    .first();
  return row ? { accountId: String(row.account_id), region: asRegion(row.region) } : null;
}

/** Remove a person's myself.md Cloud account (docs/cloud/storage-api.md, Account deletion).
 * The store goes first: its SQLite and wrapped data key are deleted at once, so every stored
 * object is unreadable, and its alarm then removes the R2 objects. The directory rows follow, so
 * upload credentials stop routing and the app purchases can be bound to another account. Safe
 * to repeat after a partial failure. Returns whether there was an account.
 * @param {Env} env @param {string} subject @param {number} now */
export async function deleteCloudAccount(env, subject, now) {
  const account = await existingAccount(env, subject);
  if (!account) return false;
  const store = /** @type {{destroyAccount:(a:string,r:Region,n:number)=>Promise<unknown>}} */ (
    /** @type {unknown} */ (storeIn(env, account.accountId, account.region))
  );
  await store.destroyAccount(account.accountId, account.region, now);
  // Sharing and families (sharing workstream): shares to and from it, its family, its children.
  await sharingAccountDeleted(env, account.accountId, now, { regionOf, storeIn });
  const db = env.DIRECTORY.withSession('first-primary');
  await db.batch(
    [
      'cloud_credentials',
      'cloud_purchases',
      'cloud_profiles',
      'beta_accounts',
      'cloud_access_ended',
      'cloud_purchase_checks',
      'cloud_accounts',
    ].map((table) => db.prepare(`DELETE FROM ${table} WHERE account_id=?`).bind(account.accountId)),
  );
  return true;
}
