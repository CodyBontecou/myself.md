// Guardian consent the law requires for a child's data (docs/cloud/child-data-law.md; not legal
// advice, a lawyer must confirm). Two purposes: `collection` (storing what the child's apps
// upload; ingest refuses with guardian_consent_required without it) and `disclosure` (sharing).
// A guardian starts a consent after seeing the notice; it counts only once a verification
// method has completed and the server records it with `recordVerifiedConsent`. No route can set
// that: until a verification provider is connected, a child who needs consent stays blocked.
import {
  collectionOnlyMethods,
  consentAgeReached,
  consentMethods,
  guardianConsentRequired,
} from '../../core/consent-age.js';

/** @typedef {'collection'|'disclosure'} ConsentPurpose */
/** The D1 directory binding. @typedef {{prepare:(sql:string)=>any}} Db */
/** @typedef {(typeof consentMethods)[number]} ConsentMethod */

/**
 * Whether `account` needs a guardian's verified consent now, and whether it has one, per purpose.
 * The recorded age alone decides `required`: leaving or being removed from the family doesn't
 * end what we know. Without a guardian, nothing is consented. Accounts with no recorded child age
 * need none. The age row is dropped once the child reaches the age of digital consent.
 * @param {Db} db @param {string} account @param {number} nowMs
 */
export async function guardianConsentState(db, account, nowMs) {
  const age = await db
    .prepare(
      `SELECT y.birth_month, y.country, m.guardian FROM minor_ages y
       LEFT JOIN family_members m ON m.account_id=y.account_id WHERE y.account_id=?`,
    )
    .bind(account)
    .first();
  if (age !== null && consentAgeReached(String(age.birth_month), String(age.country), nowMs))
    await db.prepare('DELETE FROM minor_ages WHERE account_id=?').bind(account).run();
  const guardian =
    age?.guardian === null || age?.guardian === undefined ? null : String(age.guardian);
  const child = {
    birthMonth: age === null ? null : String(age.birth_month),
    country: age === null ? null : String(age.country),
    guardian,
  };
  const required = consentStateOf(child, new Set(), nowMs).required;
  const rows =
    required && guardian !== null
      ? (
          await db
            .prepare(
              "SELECT purpose FROM guardian_consents WHERE child=? AND guardian=? AND status='verified'",
            )
            .bind(account, guardian)
            .all()
        ).results.map((/** @type {any} */ row) => String(row.purpose))
      : [];
  return consentStateOf(child, new Set(rows), nowMs);
}

/**
 * The rule of `guardianConsentState`, on rows already read: consent is required while the law
 * says so for the recorded age, and only verified consents with the current guardian count.
 * @param {{birthMonth:string|null, country:string|null, guardian:string|null}} child
 * @param {ReadonlySet<string>} verified purposes verified with that guardian
 * @param {number} nowMs
 */
export function consentStateOf(child, verified, nowMs) {
  const required =
    child.birthMonth !== null &&
    guardianConsentRequired(child.birthMonth, String(child.country), nowMs);
  /** @param {ConsentPurpose} purpose */
  const counts = (purpose) => !required || (child.guardian !== null && verified.has(purpose));
  return { required, collection: counts('collection'), disclosure: counts('disclosure') };
}

/** One consent record as the guardian's view shows it. @param {Record<string, unknown>} row */
export function consentRecordOf(row) {
  return {
    purpose: String(row.purpose),
    status: String(row.status),
    notice_version: String(row.notice_version),
    method: row.method === null ? null : String(row.method),
    requested: new Date(Number(row.requested)).toISOString(),
    verified: row.verified === null ? null : new Date(Number(row.verified)).toISOString(),
  };
}

/**
 * The guardian starts a consent: they have been shown `noticeVersion`. Pending until verified.
 * A statement, for the caller's batch.
 * @param {Db} db
 * @param {{consentId:string, child:string, guardian:string, purpose:ConsentPurpose, noticeVersion:string, nowMs:number}} input
 */
export function requestConsentStatement(db, input) {
  return db
    .prepare(
      "INSERT INTO guardian_consents(consent_id,child,guardian,purpose,notice_version,status,requested) VALUES(?,?,?,?,?,'pending',?)",
    )
    .bind(
      input.consentId,
      input.child,
      input.guardian,
      input.purpose,
      input.noticeVersion,
      input.nowMs,
    );
}

/**
 * Server only, for a verification provider's completed result: mark a pending consent verified,
 * with the method and evidence (a reference, never the ID or card itself).
 * @param {Db} db
 * @param {{consentId:string, method:ConsentMethod, evidence:string, nowMs:number}} input
 */
export async function recordVerifiedConsent(db, input) {
  if (!consentMethods.includes(input.method)) throw new Error('Unknown consent method.');
  if (input.evidence.length === 0 || input.evidence.length > 200) throw new Error('Bad evidence.');
  const row = await db
    .prepare("SELECT purpose FROM guardian_consents WHERE consent_id=? AND status='pending'")
    .bind(input.consentId)
    .first();
  if (!row) throw new Error('No pending consent.');
  if (row.purpose === 'disclosure' && collectionOnlyMethods.has(input.method))
    throw new Error('Email-plus and text-plus cannot verify consent to sharing.');
  await db
    .prepare(
      "UPDATE guardian_consents SET status='verified', method=?, evidence=?, verified=? WHERE consent_id=?",
    )
    .bind(input.method, input.evidence, input.nowMs, input.consentId)
    .run();
}

/**
 * The guardian withdraws a consent: every pending or verified consent for `purpose` between them
 * and `child` becomes `withdrawn`, so `guardianConsentState` stops counting it at once. A
 * statement, for the caller's batch; its result's `meta.changes` is how many were withdrawn.
 * @param {Db} db @param {{child:string, guardian:string, purpose:ConsentPurpose}} input
 */
export function withdrawConsentStatement(db, input) {
  return db
    .prepare(
      "UPDATE guardian_consents SET status='withdrawn' WHERE child=? AND guardian=? AND purpose=? AND status IN ('pending','verified')",
    )
    .bind(input.child, input.guardian, input.purpose);
}
