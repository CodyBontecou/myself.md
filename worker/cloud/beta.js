// The family beta allowlist (owner decision 2026-12-24, docs/cloud/app-api.md "Family beta").
// TestFlight and developer builds can only make Apple sandbox or local test purchases, which
// production refuses. An account on the list connects without a valid store purchase, as a `beta`
// plan that ends with the beta. The store proof is still checked first: a real purchase is
// recorded as itself.
//
// - `beta_accounts` (DIRECTORY): the accounts on the list, added by the owner with
//   `scripts/beta-allow.js`; a row takes effect at once, without a deploy.
// - Everyone in a family whose organizer is on the list is on it too, so family members add
//   themselves by joining the family on the web. No email or other detail is collected.
// - CLOUD_BETA_UNTIL (variable): the beta's last day, YYYY-MM-DD (UTC); the plan ends at the end of
//   that day. Without it, or after that day, nobody is on the list.

/** @typedef {{CLOUD_BETA_UNTIL?:string, DIRECTORY:D1Database}} BetaEnv */

/** The end of the beta in ms, or null when it's off or over. @param {BetaEnv} env @param {number} now */
function betaEnd(env, now) {
  const day = env.CLOUD_BETA_UNTIL ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const end = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
  return Number.isFinite(end) && end > now ? end : null;
}

/**
 * When the account's beta plan ends, or null when it isn't on the list. Give the Cloud account id,
 * or the sign-in subject of an account that already exists (an app's first connect).
 * @param {BetaEnv} env @param {{subject?:string, accountId?:string}} who @param {number} now
 * @returns {Promise<number|null>}
 */
export async function betaUntil(env, who, now) {
  const end = betaEnd(env, now);
  if (end === null) return null;
  const row = await env.DIRECTORY.withSession('first-primary')
    .prepare(
      `WITH me(account_id) AS (
         SELECT ?1 WHERE ?1 IS NOT NULL
         UNION SELECT account_id FROM cloud_accounts WHERE ?1 IS NULL AND subject=?2)
       SELECT EXISTS(SELECT 1 FROM me JOIN beta_accounts b ON b.account_id=me.account_id)
         OR EXISTS(SELECT 1 FROM me JOIN family_members m ON m.account_id=me.account_id
           JOIN families f ON f.family_id=m.family_id
           JOIN beta_accounts b ON b.account_id=f.organizer) listed`,
    )
    .bind(who.accountId ?? null, who.subject ?? null)
    .first();
  return row?.listed ? end : null;
}
