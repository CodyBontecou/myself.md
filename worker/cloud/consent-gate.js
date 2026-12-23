// The store-held consent gate (docs/cloud/eu-directory-plan.md, step 2). Uploads check a child's
// guardian consent to storing without reading the family directory: each family member's own
// store keeps a copy of what the gate needs, and the global directory keeps a routing-only marker
// (`consent_gates`) saying "ask the store". The marker is set for every family member, not only
// children, so it doesn't reveal who is a minor.
//
// Fail closed:
// - a marker without a copy refuses;
// - a change that can only tighten the gate (a child joins, a consent is withdrawn, a guardian
//   leaves or is deleted) writes the tighter copy BEFORE its directory commit, and the copy is
//   then refreshed from the directory after it;
// - a change that loosens it (a consent is verified) refreshes the copy only AFTER its commit.
// The copy holds no birth month or country: only the instant consent stops being required.
// It is not part of the owner's export and stays when the owner deletes their data.
import { guardianConsentRequired, guardianConsentRequiredUntil } from '../../core/consent-age.js';

/** The copy in a store. requiredUntil: ms instant until which the law needs a guardian's consent
 * to storing (null: never); collection: whether a verified consent to storing counts now.
 * @typedef {{requiredUntil:number|null, collection:boolean}} ConsentGate */
/** How to reach another account's store (accounts.js passes its own; no import cycle).
 * @typedef {{regionOf:(env:Env, account:string)=>Promise<'us'|'eu'|null>, storeIn:(env:Env, account:string, region:'us'|'eu')=>any}} Stores */
/** @typedef {import('./sharing-schema.js').SqlLike} SqlLike */

/** Store side: whether the copy refuses an upload now. No copy refuses.
 * @param {SqlLike} sql @param {number} nowMs */
export function gateRefuses(sql, nowMs) {
  const row = sql.exec('SELECT required_until, collection FROM sharing_consent_gate').toArray()[0];
  if (!row) return true;
  return row.required_until !== null && nowMs < Number(row.required_until) && !row.collection;
}

/** Store side: replace the copy. @param {SqlLike} sql @param {ConsentGate} gate @param {number} nowMs */
export function writeGate(sql, gate, nowMs) {
  sql.exec(
    'INSERT OR REPLACE INTO sharing_consent_gate(id, required_until, collection, updated) VALUES(1, ?, ?, ?)',
    gate.requiredUntil,
    gate.collection ? 1 : 0,
    nowMs,
  );
}

/** What the directory says now, as guardianConsentState judges it.
 * @param {{prepare:(sql:string)=>any}} db @param {string} account @param {number} nowMs
 * @returns {Promise<ConsentGate>} */
async function gateFromDirectory(db, account, nowMs) {
  const row = await db
    .prepare(
      `SELECT y.birth_month, y.country,
         EXISTS(SELECT 1 FROM guardian_consents c JOIN family_members m ON m.account_id=c.child
           WHERE c.child=?1 AND c.guardian=m.guardian AND c.purpose='collection' AND c.status='verified') collection
       FROM (SELECT ?1 AS account_id) a LEFT JOIN minor_ages y ON y.account_id=a.account_id`,
    )
    .bind(account)
    .first();
  if (!row || row.birth_month === null) return { requiredUntil: null, collection: true };
  const birthMonth = String(row.birth_month);
  const country = String(row.country);
  return {
    requiredUntil: guardianConsentRequired(birthMonth, country, nowMs)
      ? guardianConsentRequiredUntil(birthMonth, country)
      : null,
    collection: Boolean(row.collection),
  };
}

/** Write a copy into `account`'s store, then its marker. A store being deleted takes no copy.
 * @param {Env} env @param {Stores} stores @param {string} account @param {ConsentGate} gate @param {number} nowMs */
async function place(env, stores, account, gate, nowMs) {
  const region = await stores.regionOf(env, account);
  if (!region) return;
  await stores.storeIn(env, account, region).setConsentGate(gate, nowMs);
  await env.DIRECTORY.prepare('INSERT OR IGNORE INTO consent_gates(account_id) VALUES(?)')
    .bind(account)
    .run();
}

/**
 * Before a commit that can only tighten the gate for these accounts: their copies stop counting
 * any consent. `requiredUntil` overrides the known age (a child joining with a new birth month).
 * @param {Env} env @param {Stores} stores @param {readonly string[]} accounts @param {number} nowMs
 * @param {{requiredUntil?:number|null}} [known]
 */
export async function tightenGates(env, stores, accounts, nowMs, known = {}) {
  await Promise.all(
    accounts.map(async (account) => {
      const current = await gateFromDirectory(env.DIRECTORY, account, nowMs);
      const requiredUntil =
        known.requiredUntil === undefined ? current.requiredUntil : known.requiredUntil;
      await place(env, stores, account, { requiredUntil, collection: false }, nowMs);
    }),
  );
}

/** The gate for a known age and consent (no directory read).
 * @param {string|null} birthMonth @param {string|null} country @param {boolean} collection @param {number} nowMs
 * @returns {ConsentGate} */
export function gateFor(birthMonth, country, collection, nowMs) {
  const requiredUntil =
    birthMonth !== null && guardianConsentRequired(birthMonth, String(country), nowMs)
      ? guardianConsentRequiredUntil(birthMonth, String(country))
      : null;
  return { requiredUntil, collection: requiredUntil === null || collection };
}

/** Write copies already worked out from rows the caller read (fail closed: before the commit,
 * and only states at least as tight as what the commit leaves).
 * @param {Env} env @param {Stores} stores @param {ReadonlyArray<[string, ConsentGate]>} gates @param {number} nowMs */
export async function placeGates(env, stores, gates, nowMs) {
  await Promise.all(gates.map(([account, gate]) => place(env, stores, account, gate, nowMs)));
}

/** After a commit: each copy says what the directory says.
 * @param {Env} env @param {Stores} stores @param {readonly string[]} accounts @param {number} nowMs */
export async function refreshGates(env, stores, accounts, nowMs) {
  await Promise.all(
    accounts.map(async (account) =>
      place(env, stores, account, await gateFromDirectory(env.DIRECTORY, account, nowMs), nowMs),
    ),
  );
}
