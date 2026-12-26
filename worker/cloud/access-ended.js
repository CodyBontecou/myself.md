// When a person's paid access ends (docs/cloud/storage-api.md, "When access ends"; owner ruling
// of 26 December 2026, in the Health.md privacy policy and terms): a purchase lapses or is
// refunded, or the family beta ends for them. Their stored data then stays read-only and
// downloadable for 90 days, they get a notice and a reminder by email, and then the uploads are
// deleted. Getting access back before then restores normal use and cancels the deletion.
//
// - Read-only needs nothing here: ingest refuses uploads without an active plan (`plan_inactive`,
//   app-api.md), and Ask and weekly insights refuse with `no_plan`. Reads, shares and exports go on.
// - `cloud_access_ended` (DIRECTORY) holds one row per account whose access ended: when, the
//   deletion date, the outcome of each email, and the delete job. Account ids and times only.
// - The daily cron runs `sweepAccessEnded` when CLOUD_ACCESS_ENDED is `on`. Without it nothing is
//   recorded, nobody is emailed and nothing is deleted.
// - What goes at the deadline is the account's uploads and everything derived from them, through
//   the owner's own "delete everything" job (store.js deleteData `{type:'all'}`). The account,
//   sharing, family and purchase records stay until the account itself is deleted, as the privacy
//   policy says.
import { consentAgeReached } from '../../core/consent-age.js';
import { createEmailSender } from '../../server/email.js';
import { emailBrandOf } from './sign-in-hosts.js';
import { peopleDatabase } from '../identity-people.js';
import { storeIn } from './accounts.js';
import { betaEnd, betaListedSql, purchaseCountsSql } from './beta.js';
import { recheckAccount, refreshPurchases, storeClients } from './purchase-recheck.js';

const dayMs = 86_400_000;
/** How long the data stays read-only after access ends. */
const retentionDays = 90;
/** The reminder goes this many days before the deletion, and never less before it. */
const reminderDays = 7;
/** Accounts handled per step and run; the rest wait for the next day's run. */
const pageSize = 200;

/** @typedef {{CLOUD_ACCESS_ENDED?:string, CLOUD_BETA_UNTIL?:string}} AccessEndedVars */
/** @typedef {'us'|'eu'} Region */

/**
 * SQL: whether the account in `column` has paid access now. `?1` is now (ms), `?2` is 1 while the
 * family beta runs. The same rule as an upload's `plan_active` (routes.js credentialRoute), plus a
 * listed beta account whose recorded beta plan predates a later CLOUD_BETA_UNTIL: such a person
 * still has access, so they are never counted as ended.
 * @param {string} column
 */
const accessSql = (column) =>
  `(EXISTS(SELECT 1 FROM cloud_purchases p WHERE p.account_id=${column} AND p.revoked=0
      AND (p.expires_at IS NULL OR p.expires_at>?1) AND ${purchaseCountsSql('p')})
    OR (?2=1 AND ${betaListedSql(column)}))`;

/** SQL: the account in `column` is in the sweep's `only` list (`?5`, JSON), or there is none.
 * @param {string} column */
const within = (column) => `(?5 IS NULL OR ${column} IN (SELECT value FROM json_each(?5)))`;

/** @param {AccessEndedVars} env @param {number} now */
const betaOn = (env, now) => (betaEnd(/** @type {any} */ (env), now) === null ? 0 : 1);

/** @param {number} ms */
const iso = (ms) => new Date(ms).toISOString();

/**
 * The account's access-ended state for its page and its apps, or null while it has access (or
 * never had any, or the sweep is off). `deleted_at` is when the deletion was started.
 * @param {Env} env @param {string} accountId @param {number} now
 * @returns {Promise<{ended_at:string, delete_at:string, deleted_at:string|null}|null>}
 */
export async function accessEndedOf(env, accountId, now) {
  const row = await env.DIRECTORY.withSession('first-primary')
    .prepare(
      `SELECT e.ended_at, e.delete_at, e.deleted_at FROM cloud_access_ended e
       WHERE e.account_id=?3 AND NOT ${accessSql('e.account_id')}`,
    )
    .bind(now, betaOn(/** @type {any} */ (env), now), accountId)
    .first();
  if (!row) return null;
  return {
    ended_at: iso(Number(row.ended_at)),
    delete_at: iso(Number(row.delete_at)),
    deleted_at: row.deleted_at === null ? null : iso(Number(row.deleted_at)),
  };
}

/** Access came back (a connect or purchase refresh succeeded): normal use, no deletion.
 * @param {Env} env @param {string} accountId */
export async function accessRegained(env, accountId) {
  await env.DIRECTORY.withSession('first-primary')
    .prepare('DELETE FROM cloud_access_ended WHERE account_id=? AND deleted_at IS NULL')
    .bind(accountId)
    .run();
}

/**
 * The product name, link and sender of an email to `subject`: the brand of the host they last
 * signed in on (worker/cloud/sign-in-hosts.js), myself.md's when there's none.
 * @param {Env} env @param {string} subject
 */
async function emailBrand(env, subject) {
  const { brand, origin } = await emailBrandOf(env, subject);
  return { name: brand.name, manageUrl: `${origin}/dashboard/apps`, brand };
}

/** "31 January 2027" (UTC). @param {number} ms */
const longDate = (ms) =>
  new Date(ms).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

/** @param {string} text */
const escapeHtml = (text) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * The notice (`start`) or the reminder, to the person or to a child's guardian. No health data,
 * no account id.
 * @param {{name:string, manageUrl:string}} brand @param {'start'|'reminder'} kind
 * @param {number} deleteAt @param {string|null} child the child's name, when written to a guardian
 */
function accessEndedEmail(brand, kind, deleteAt, child) {
  const date = longDate(deleteAt);
  const whose = child === null ? 'your' : `${child}'s`;
  const subject =
    kind === 'start'
      ? `Your ${brand.name} Cloud data is now read-only`
      : `Reminder: ${whose} ${brand.name} Cloud data will be deleted on ${date}`;
  const lines = [
    child === null
      ? `Your access to ${brand.name} Cloud has ended: the app purchase lapsed or was refunded, or the beta ended for you.`
      : `${child}'s access to ${brand.name} Cloud has ended: the app purchase lapsed or was refunded, or the beta ended for them. You get this email as their guardian.`,
    `The data stays read-only until ${date}: nothing new is stored, and you can still view and download everything at ${brand.manageUrl}.`,
    `On ${date} the stored uploads are deleted. To keep using the cloud instead, restore or renew the app purchase before then; the app reconnects and nothing is deleted.`,
  ];
  return {
    subject,
    text: `${lines.join('\n\n')}\n\n${brand.name}\n`,
    html: `${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}<p>${escapeHtml(brand.name)}</p>`,
  };
}

/**
 * Whom to write to: the person, or for a child below the age of digital consent their guardian
 * only (child-data-law.md: the guardian manages the child's data; we don't use a child's address).
 * Reads `minor_ages`, `family_members` and `cloud_profiles` in DIRECTORY, like beta.js: when
 * sharing moves them to SHARING_DIRECTORY (eu-directory-plan.md step 3), this lookup moves too.
 * Null when nobody can be written to (no sign-in address, or a child without a guardian).
 * @param {Env} env @param {string} accountId @param {number} now
 * @returns {Promise<{to:string, subject:string, child:string|null}|null>}
 */
async function recipient(env, accountId, now) {
  const row = await env.DIRECTORY.withSession('first-primary')
    .prepare(
      `SELECT a.subject, y.birth_month, y.country, g.subject guardian_subject, n.name
       FROM cloud_accounts a
       LEFT JOIN minor_ages y ON y.account_id=a.account_id
       LEFT JOIN family_members m ON m.account_id=a.account_id
       LEFT JOIN cloud_accounts g ON g.account_id=m.guardian
       LEFT JOIN cloud_profiles n ON n.account_id=a.account_id
       WHERE a.account_id=?`,
    )
    .bind(accountId)
    .first();
  if (!row) return null;
  const child =
    row.birth_month !== null &&
    !consentAgeReached(String(row.birth_month), String(row.country), now);
  const subject = child ? row.guardian_subject : row.subject;
  if (typeof subject !== 'string') return null;
  const to = await emailOf(env, subject);
  if (!to) return null;
  return {
    to,
    subject,
    child: child ? (typeof row.name === 'string' ? row.name : 'Your child') : null,
  };
}

/** The sign-in email of a subject, or null. @param {Env} env @param {string} subject */
async function emailOf(env, subject) {
  if (env.IDENTITY_ENABLED !== '1') return null;
  const userId = subject.split('|').pop() ?? '';
  if (!userId) return null;
  const user = await peopleDatabase(env)
    .prepare('SELECT email FROM "user" WHERE id=?')
    .bind(userId)
    .first();
  return typeof user?.email === 'string' && user.email ? user.email : null;
}

/** @param {Env} env @param {string} accountId @param {Region} region */
const storeOf = (env, accountId, region) =>
  /** @type {{usedBytes:()=>Promise<number>, deleteData:(s:{type:'all'},a:string,n:number,b?:number)=>Promise<{job_id:string,status:string}>}} */ (
    /** @type {unknown} */ (storeIn(env, accountId, region))
  );

/**
 * Send one email, or say why none went. `null` means try again on the next run: the address is
 * there but the mail service isn't (missing binding, rate limit, outage). Every other outcome is
 * final, so a deletion never waits forever on an address that can't take mail.
 * @param {Env} env @param {string} accountId @param {Region} region @param {'start'|'reminder'} kind
 * @param {number} deleteAt @param {number} now @returns {Promise<string|null>}
 */
async function notify(env, accountId, region, kind, deleteAt, now) {
  if ((await storeOf(env, accountId, region).usedBytes()) === 0) return 'nothing_stored';
  const to = await recipient(env, accountId, now);
  if (!to) return 'no_address';
  const brand = await emailBrand(env, to.subject);
  const mailer = createEmailSender(/** @type {any} */ (env), brand.brand);
  if (!mailer.configured) return null;
  try {
    await mailer.send({
      to: to.to,
      ...accessEndedEmail(brand, kind, deleteAt, to.child),
    });
    return 'sent';
  } catch (error) {
    const failure = /** @type {{code?:string, retryable?:boolean}} */ (error);
    if (failure.retryable !== false) return null;
    return `failed:${failure.code ?? 'unknown'}`;
  }
}

/**
 * The daily step (worker/index.js scheduled). In order: ask the stores again about purchases that
 * still count (refunds, weekly per purchase); cancel for everyone whose access is back; record
 * everyone whose access ended, once Apple or Google confirm it; send due notices and reminders;
 * delete what is due, after asking the stores once more. When a store can't be asked, that
 * account waits: its 90 days don't start, and nothing of it is deleted. Each
 * step re-reads access, and the deletion claims its row with the access check in the same
 * statement, so nobody with access now is ever deleted, and each deletion starts exactly once.
 * Returns counts for the log (no ids). `only` limits it to some accounts: local isolation runs
 * only, where other cases' people share the directory; the cron never passes it.
 * @param {Env} env @param {number} now @param {string[]|null} [only]
 * @param {import('./purchase-recheck.js').StoreClients} [clients] the stores (tests pass fakes)
 */
export async function sweepAccessEnded(env, now, only = null, clients = storeClients) {
  const counts = {
    rechecked: 0,
    refunded: 0,
    cancelled: 0,
    renewed: 0,
    ended: 0,
    notices: 0,
    reminders: 0,
    deleted: 0,
    waiting: 0,
  };
  if (/** @type {AccessEndedVars} */ (env).CLOUD_ACCESS_ENDED !== 'on') return counts;
  const db = env.DIRECTORY.withSession('first-primary');
  const beta = betaOn(/** @type {any} */ (env), now);
  const scope = only === null ? null : JSON.stringify(only);
  const refreshed = await refreshPurchases(env, now, pageSize, only, clients);
  counts.rechecked = refreshed.asked;
  counts.refunded = refreshed.refunded;
  counts.cancelled =
    (
      await db
        .prepare(
          `DELETE FROM cloud_access_ended WHERE ${accessSql('cloud_access_ended.account_id')}
           AND ${within('cloud_access_ended.account_id')}`,
        )
        .bind(now, beta, null, null, scope)
        .run()
    ).meta.changes ?? 0;
  // Only an account that had access: one with a recorded purchase or beta plan. Accounts made by
  // sharing alone (viewers, family members who never connected an app) never had any, and can't
  // have uploads. The stored purchases say access ended; the stores must confirm it (a renewal the
  // app never reported is found here and recorded). Least recently asked first, so accounts that
  // keep waiting don't hold up the rest.
  const candidates = /** @type {Array<{account_id:string}>} */ (
    /** @type {unknown} */ (
      (
        await db
          .prepare(
            `SELECT a.account_id FROM cloud_accounts a
             WHERE EXISTS(SELECT 1 FROM cloud_purchases p WHERE p.account_id=a.account_id)
               AND NOT ${accessSql('a.account_id')}
               AND NOT EXISTS(SELECT 1 FROM cloud_access_ended e WHERE e.account_id=a.account_id)
               AND ${within('a.account_id')}
             ORDER BY (SELECT COALESCE(MAX(c.checked_at), 0) FROM cloud_purchase_checks c
               WHERE c.account_id=a.account_id), a.account_id LIMIT ?4`,
          )
          .bind(now, beta, null, pageSize, scope)
          .all()
      ).results
    )
  );
  for (const { account_id: accountId } of candidates) {
    // oxlint-disable-next-line no-await-in-loop -- one account's stores at a time
    if (!(await recheckAccount(env, accountId, now, clients))) {
      counts.waiting += 1;
      continue;
    }
    // The 90 days count from when the store confirmed it, so never fewer than 90.
    // oxlint-disable-next-line no-await-in-loop
    const inserted = await db
      .prepare(
        `INSERT INTO cloud_access_ended(account_id, ended_at, delete_at)
         SELECT ?3,
           MIN(?1, COALESCE((SELECT MAX(p.expires_at) FROM cloud_purchases p WHERE p.account_id=?3), ?1)),
           ?1 + ?4
         WHERE NOT ${accessSql('?3')}
         ON CONFLICT(account_id) DO NOTHING`,
      )
      .bind(now, beta, accountId, retentionDays * dayMs)
      .run();
    if (inserted.meta.changes) counts.ended += 1;
    else counts.renewed += 1;
  }

  /** @param {string} where @returns {Promise<Array<{account_id:string, region:Region, delete_at:number}>>} */
  const due = async (where) =>
    /** @type {any} */ (
      (
        await db
          .prepare(
            `SELECT e.account_id, a.region, e.delete_at FROM cloud_access_ended e
             JOIN cloud_accounts a ON a.account_id=e.account_id
             WHERE e.deleted_at IS NULL AND ${where} AND NOT ${accessSql('e.account_id')}
               AND ${within('e.account_id')}
             ORDER BY e.delete_at LIMIT ?4`,
          )
          .bind(now, beta, reminderDays * dayMs, pageSize, scope)
          .all()
      ).results
    );

  for (const row of await due('e.notice IS NULL')) {
    // oxlint-disable-next-line no-await-in-loop -- one email at a time, each outcome saved
    const outcome = await notify(env, row.account_id, row.region, 'start', row.delete_at, now);
    if (outcome === null) {
      counts.waiting += 1;
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop
    await db
      .prepare(
        'UPDATE cloud_access_ended SET notice=?, notice_at=? WHERE account_id=? AND notice IS NULL',
      )
      .bind(outcome, now, row.account_id)
      .run();
    counts.notices += 1;
  }

  // Never on the notice's own run: two emails at once would be one too many.
  for (const row of await due(
    'e.notice IS NOT NULL AND e.notice_at < ?1 AND e.reminder IS NULL AND e.delete_at - ?3 <= ?1',
  )) {
    // oxlint-disable-next-line no-await-in-loop
    const outcome = await notify(env, row.account_id, row.region, 'reminder', row.delete_at, now);
    if (outcome === null) {
      counts.waiting += 1;
      continue;
    }
    // A late reminder (an outage, or the run came late) moves the deletion: always 7 days' notice.
    // oxlint-disable-next-line no-await-in-loop
    await db
      .prepare(
        `UPDATE cloud_access_ended SET reminder=?, reminder_at=?, delete_at=MAX(delete_at, ?)
         WHERE account_id=? AND reminder IS NULL`,
      )
      .bind(outcome, now, now + reminderDays * dayMs, row.account_id)
      .run();
    counts.reminders += 1;
  }

  for (const row of await due('e.reminder IS NOT NULL AND e.delete_at <= ?1')) {
    // Ask the stores once more (a renewal during the 90 days); wait if they can't be asked.
    // oxlint-disable-next-line no-await-in-loop
    if (!(await recheckAccount(env, row.account_id, now, clients))) {
      counts.waiting += 1;
      continue;
    }
    // Claim it: only while still due, unclaimed and without access, in one statement.
    // oxlint-disable-next-line no-await-in-loop
    const claimed = await db
      .prepare(
        `UPDATE cloud_access_ended SET deleted_at=?1
         WHERE account_id=?3 AND deleted_at IS NULL AND reminder IS NOT NULL AND delete_at<=?1
           AND NOT ${accessSql('cloud_access_ended.account_id')}`,
      )
      .bind(now, beta, row.account_id)
      .run();
    if (!claimed.meta.changes) continue;
    try {
      // The owner's own "delete everything": hidden at once, removed in steps by the store's alarm.
      // A repeat returns the same unfinished job.
      // oxlint-disable-next-line no-await-in-loop
      const job = await storeOf(env, row.account_id, row.region).deleteData(
        { type: 'all' },
        row.account_id,
        now,
        1000,
      );
      // oxlint-disable-next-line no-await-in-loop
      await db
        .prepare('UPDATE cloud_access_ended SET delete_job=? WHERE account_id=?')
        .bind(job.job_id, row.account_id)
        .run();
      counts.deleted += 1;
    } catch (error) {
      // Not started: the next run tries again.
      // oxlint-disable-next-line no-await-in-loop
      await db
        .prepare(
          'UPDATE cloud_access_ended SET deleted_at=NULL WHERE account_id=? AND delete_job IS NULL',
        )
        .bind(row.account_id)
        .run();
      console.error(
        JSON.stringify({
          access_ended_delete_error: error instanceof Error ? error.name : 'unknown',
        }),
      );
    }
  }
  console.log(JSON.stringify({ access_ended: counts }));
  return counts;
}
