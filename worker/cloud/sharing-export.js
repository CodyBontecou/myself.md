// "Download all my data": the sharing and family parts (account/sharing.json, account/family.json;
// docs/cloud/data-inventory.md). Each part is what the person's own pages show them, read through
// the same routes, so the export follows the same visibility rules: never another person's
// account id, an invite's token or a child's details the person isn't their guardian for.
import { ageReachedOf } from './sharing-store.js';
import { cloudSharingRequest, people } from './sharing-routes.js';

/** The web app's client id: the export is the person's own, as on their pages. */
const personClient = 'myselfmd-dashboard';

/**
 * The person's sharing and family, as their pages show them.
 * @param {any} env Worker env @param {{subject:string, country?:string|null}} caller the signed-in person
 * @returns {Promise<{sharing: Record<string, unknown>, family: Record<string, unknown>}>}
 */
export async function sharingExport(env, caller) {
  const person = { subject: caller.subject, client: personClient, country: caller.country ?? null };
  /** @param {string} path */
  const get = async (path) => {
    const response = await cloudSharingRequest(
      new Request(`https://export.invalid${path}`),
      env,
      person,
    );
    if (!response || !response.ok) throw new Error(`Export read failed: ${path}`);
    return /** @type {any} */ (await response.json());
  };
  const [profile, shares, contacts, sharedWithMe, family] = await Promise.all([
    get('/api/cloud/profile'),
    get('/api/cloud/shares'),
    get('/api/cloud/contacts'),
    get('/api/cloud/shared-with-me'),
    get('/api/cloud/family'),
  ]);
  // The whole access log, page by page (the page's own paging).
  /** @type {unknown[]} */
  const accessLog = [];
  /** @type {number|null} */
  let before = null;
  for (let page = 0; page < 10_000; page += 1) {
    const query = `/api/cloud/access-log?limit=200${before === null ? '' : `&before=${before}`}`;
    // oxlint-disable-next-line no-await-in-loop -- pages in order
    const log = await get(query);
    accessLog.push(...log.entries);
    before = log.next_before ?? null;
    if (before === null) break;
  }
  return {
    sharing: {
      your_name: profile.name ?? null,
      shares: shares.shares ?? [],
      invites: shares.invites ?? [],
      effective: shares.effective ?? [],
      contacts: contacts.people ?? [],
      shared_with_me: sharedWithMe.owners ?? [],
      access_log: accessLog,
    },
    family: { ...family, ages: await agesOf(env, caller, family) },
  };
}

/**
 * Birth month and country the service keeps for the age of digital consent: the person's own,
 * and their wards' while those are under it (the guardian gave them). Keyed by the same person
 * ids the family part uses. Nothing for anyone else, and nothing once the age is reached (it is
 * deleted then).
 * @param {any} env @param {{subject:string}} caller @param {any} family
 */
async function agesOf(env, caller, family) {
  const me = /** @type {any} */ (
    await env.DIRECTORY.prepare('SELECT account_id FROM cloud_accounts WHERE subject=?')
      .bind(caller.subject)
      .first()
  );
  if (!me) return [];
  const rows = /** @type {{results: Array<Record<string, unknown>>}} */ (
    await env.DIRECTORY.prepare(
      `SELECT y.account_id, y.birth_month, y.country, m.family_id, m.consent_age_reached
       FROM minor_ages y LEFT JOIN family_members m ON m.account_id=y.account_id
       WHERE y.account_id=?1 OR m.guardian=?1`,
    )
      .bind(String(me.account_id))
      .all()
  ).results;
  const now = Date.now();
  const names = await people(env, String(me.account_id));
  // Wards as the family part shows them: under the consent age, with this person as guardian.
  const wardIds = new Set(
    (family?.family?.members ?? [])
      .filter((/** @type {any} */ m) => m.under_consent_age && m.guardian && !m.you)
      .map((/** @type {any} */ m) => String(m.id)),
  );
  /** @type {Array<{person:string, birth_month:string, country:string}>} */
  const ages = [];
  for (const row of rows) {
    const own = row.account_id === me.account_id;
    if (!own && ageReachedOf(row, now)) continue;
    // A ward is named by the id the family part gives them; their account id never leaves.
    // oxlint-disable-next-line no-await-in-loop -- one HMAC per ward, cached
    const handle = own ? 'you' : await names.handle(String(row.account_id));
    if (!own && !wardIds.has(handle)) continue;
    ages.push({
      person: handle,
      birth_month: String(row.birth_month),
      country: String(row.country),
    });
  }
  return ages;
}
