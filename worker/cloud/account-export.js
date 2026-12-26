// "Download all my data": the account files the Worker collects when an export starts
// (docs/cloud/data-inventory.md). Each is the person's own rows, never a secret: no tokens, token
// hashes, password hashes or another person's account id. The store writes them into the zip
// under account/ next to its own (assistants.json, jobs.json; export.js).
import { createAnalytics } from '../analytics.js';
import { peopleDatabase } from '../identity-people.js';
import { sharingExport } from './sharing-export.js';
import { authorizedApps, signInFile } from './sign-in-export.js';
import { digest } from '../tickets.js';

/** @param {unknown} value */
const iso = (value) =>
  value === null || value === undefined
    ? null
    : new Date(typeof value === 'number' ? value : String(value)).toISOString();

/**
 * Collected once, when the export starts.
 * @param {Env} env @param {{subject:string, country?:string|null}} caller
 * @param {{accountId:string, region:string}} account
 * @returns {Promise<Record<string, unknown>>} file name under account/ → its JSON
 */
export async function accountFiles(env, caller, account) {
  const userId = caller.subject.slice(caller.subject.indexOf('|') + 1);
  const [directory, signIn, apps, purchases, analytics, sharing, before, ended, lastHost] =
    await Promise.all([
      env.DIRECTORY.prepare(
        'SELECT account_id, region, created FROM cloud_accounts WHERE account_id=?',
      )
        .bind(account.accountId)
        .first(),
      env.IDENTITY_ENABLED === '1' ? signInFile(peopleDatabase(env), userId) : null,
      env.IDENTITY_ENABLED === '1' ? authorizedApps(env.IDENTITY, userId) : null,
      env.DIRECTORY.prepare(
        `SELECT p.store, p.reference, p.app, p.product_id, p.kind, p.expires_at, p.revoked, p.verified_at,
         c.checked_at, c.outcome
       FROM cloud_purchases p LEFT JOIN cloud_purchase_checks c ON c.store=p.store AND c.reference=p.reference
       WHERE p.account_id=? ORDER BY p.verified_at`,
      )
        .bind(account.accountId)
        .all(),
      env.ANALYTICS ? createAnalytics(env).exportData(caller.subject) : null,
      sharingExport(env, caller),
      // The person's account before Cloud (the phone app's hosted storage and settings).
      /** @type {Promise<ReturnType<import('../account.js').Account['personalExport']>>} */ (
        /** @type {any} */ (env.ACCOUNTS.getByName(digest(caller.subject))).personalExport(
          caller.subject,
        )
      ),
      env.DIRECTORY.prepare(
        `SELECT ended_at, delete_at, notice, notice_at, reminder, reminder_at, deleted_at, delete_job
       FROM cloud_access_ended WHERE account_id=?`,
      )
        .bind(account.accountId)
        .first(),
      // The host the person last signed in on: their emails' brand (sign-in-hosts.js).
      env.DIRECTORY.prepare('SELECT brand, at FROM sign_in_hosts WHERE subject=?')
        .bind(caller.subject)
        .first()
        .catch(() => null),
    ]);
  return {
    'account.json': {
      account_id: account.accountId,
      region: account.region,
      created_at: iso(directory?.created),
      last_sign_in_host: lastHost ? { brand: lastHost.brand, at: iso(lastHost.at) } : null,
    },
    'sign-in.json': signIn,
    'authorized-apps.json': apps,
    'purchases.json': {
      cloud_purchases: purchases.results.map((row) => ({
        store: row.store,
        reference: row.reference,
        app: row.app,
        product_id: row.product_id,
        kind: row.kind,
        expires_at: iso(row.expires_at),
        revoked: Boolean(row.revoked),
        verified_at: iso(row.verified_at),
        // When the store was last asked again, and its answer (purchase-recheck.js). The sealed
        // Google token is a secret and stays out.
        rechecked_at: iso(row.checked_at),
        recheck: row.outcome ?? null,
      })),
      // When paid access ended: the deletion date and the emails sent (access-ended.js).
      access_ended: ended
        ? {
            ended_at: iso(ended.ended_at),
            delete_at: iso(ended.delete_at),
            notice: ended.notice,
            notice_at: iso(ended.notice_at),
            reminder: ended.reminder,
            reminder_at: iso(ended.reminder_at),
            deleted_at: iso(ended.deleted_at),
            delete_job: ended.delete_job,
          }
        : null,
    },
    ...(analytics ? { 'analytics.json': analytics } : {}),
    'sharing.json': sharing.sharing,
    'family.json': sharing.family,
    ...(before ? before.files : {}),
    ...(before?.exports.length
      ? {
          'legacy-exports.json': before.exports,
          legacy: { subject: caller.subject, exports: before.exports },
        }
      : {}),
  };
}
