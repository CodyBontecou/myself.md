// myself.md Cloud accounts: an opaque account id per signed-in person and the region that
// holds their data. The directory (D1) stores only this routing; data stays in CloudStore.

/** EU and EEA countries. Accounts created from these are stored in the EU from the start.
 * @type {ReadonlySet<string>} */
const euCountries = new Set(
  (
    'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO'
  ).split(' '),
);

/** @typedef {'us'|'eu'} Region */

/** @param {string|null|undefined} country ISO 3166-1 alpha-2 from request.cf.country @returns {Region} */
export function regionForCountry(country) {
  return country && euCountries.has(country.toUpperCase()) ? 'eu' : 'us';
}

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
  const region = regionForCountry(country);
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
  const namespace = region === 'eu' ? env.CLOUD_STORES.jurisdiction('eu') : env.CLOUD_STORES;
  return namespace.getByName(accountId);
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
