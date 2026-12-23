// Account deletion, the sharing workstream's part (docs/cloud/sharing-api.md, "Account deletion").
// Ingest's deleteCloudAccount calls it after the account's store is destroyed and before its own
// directory rows go. It never waits on anyone else, and every step is safe to repeat.
import { guardianConsentState } from './guardian-consent.js';
import { refreshGates, tightenGates } from './consent-gate.js';
import { readDirectory, refusalThrown } from './sharing-store.js';

/**
 * How to reach another account's store; accounts.js passes its own (no import cycle).
 * @typedef {{regionOf:(env:Env, account:string)=>Promise<'us'|'eu'|null>, storeIn:(env:Env, account:string, region:'us'|'eu')=>any}} Stores
 */

/** @param {Env} env @param {Stores} stores @param {string} owner @param {Record<string, unknown>} action */
async function systemAction(env, stores, owner, action) {
  const region = await stores.regionOf(env, owner);
  if (!region) return;
  refusalThrown(
    await stores
      .storeIn(env, owner, region)
      .manageShares({ account: owner, principal: 'system' }, { owner, ...action }),
  );
}

/**
 * Remove `accountId` from sharing and families:
 * - shares it owned: their edges and invite routes (the documents went with its store);
 * - shares to it: each owner's share ends;
 * - its family: an organizer hands over to the earliest-joined adult, or, with no adult left,
 *   the family ends and the children leave it;
 * - children it was guardian of: no guardian, their consents with it end and, where the law
 *   needs consent, all their sharing stops; their recorded age stays;
 * - its own rows: membership, invites it made, hidden views, and its age and consents as a child.
 * The deleted account's store is not called: it is already gone.
 * @param {Env} env @param {string} accountId @param {number} nowMs @param {Stores} stores
 */
export async function sharingAccountDeleted(env, accountId, nowMs, stores) {
  const db = env.DIRECTORY;
  const all = async (/** @type {string} */ sql, /** @type {unknown[]} */ ...values) =>
    (
      await db
        .prepare(sql)
        .bind(...values)
        .all()
    ).results;

  // Shares to this person end in each owner's store.
  const owners = await all(
    "SELECT DISTINCT owner FROM share_edges WHERE audience_type='person' AND audience_id=? AND owner<>?",
    accountId,
    accountId,
  );
  for (const row of owners)
    // oxlint-disable-next-line no-await-in-loop -- one owner's store at a time
    await systemAction(env, stores, String(row.owner), {
      type: 'audience_deleted',
      account: accountId,
    });

  // Children this person was the guardian of.
  const wards = (
    await all('SELECT account_id FROM family_members WHERE guardian=?', accountId)
  ).map((row) => String(row.account_id));
  // Their store-held consent gates stop counting consent first (consent-gate.js). Then consents,
  // the children's sharing, then the guardian link: a retry after a failure part-way still finds
  // the children.
  await tightenGates(env, stores, wards, nowMs);
  await db
    .prepare('DELETE FROM guardian_consents WHERE guardian=? OR child=?')
    .bind(accountId, accountId)
    .run();
  for (const ward of wards)
    if (!(await guardianConsentState(db, ward, nowMs)).disclosure)
      await systemAction(env, stores, ward, { type: 'consent_ended' });
  await db
    .prepare('UPDATE family_members SET guardian=NULL WHERE guardian=?')
    .bind(accountId)
    .run();
  await refreshGates(env, stores, wards, nowMs);

  // The family: hand over, or end it.
  const family = await db
    .prepare('SELECT family_id FROM families WHERE organizer=?')
    .bind(accountId)
    .first();
  if (family) {
    const familyId = String(family.family_id);
    const others = await all(
      'SELECT account_id FROM family_members WHERE family_id=? AND account_id<>? ORDER BY joined, account_id',
      familyId,
      accountId,
    );
    const ids = others.map((row) => String(row.account_id));
    const directory = await readDirectory(db, accountId, ids);
    const next = ids.find((id) => directory.get(id)?.consentAgeReached !== false);
    if (next)
      await db.batch([
        db.prepare('UPDATE families SET organizer=? WHERE family_id=?').bind(next, familyId),
        db.prepare("UPDATE family_members SET role='organizer' WHERE account_id=?").bind(next),
      ]);
    else {
      // The children leave, and without a guardian no consent counts: gates tighten first.
      await tightenGates(env, stores, ids, nowMs);
      await db.batch([
        db
          .prepare('DELETE FROM family_members WHERE family_id=? AND account_id<>?')
          .bind(familyId, accountId),
        db.prepare('DELETE FROM families WHERE family_id=?').bind(familyId),
        db.prepare('DELETE FROM family_names WHERE family_id=?').bind(familyId),
        db.prepare("UPDATE family_invites SET status='withdrawn' WHERE family_id=?").bind(familyId),
      ]);
      for (const child of ids)
        // oxlint-disable-next-line no-await-in-loop -- each child's store
        await systemAction(env, stores, child, { type: 'family_left' });
      await refreshGates(env, stores, ids, nowMs);
    }
  }

  // Its own rows. cloud_profiles goes with ingest's batch.
  await db.batch([
    db
      .prepare("UPDATE family_invites SET status='withdrawn' WHERE created_by=? AND status='open'")
      .bind(accountId),
    db.prepare('DELETE FROM invite_routes WHERE owner=?').bind(accountId),
    db.prepare('DELETE FROM share_edges WHERE owner=?').bind(accountId),
    db
      .prepare("DELETE FROM share_edges WHERE audience_type='person' AND audience_id=?")
      .bind(accountId),
    db.prepare('DELETE FROM shared_hidden WHERE viewer=? OR owner=?').bind(accountId, accountId),
    db.prepare('DELETE FROM minor_ages WHERE account_id=?').bind(accountId),
    db.prepare('DELETE FROM family_members WHERE account_id=?').bind(accountId),
    db.prepare('DELETE FROM consent_gates WHERE account_id=?').bind(accountId),
  ]);
}
