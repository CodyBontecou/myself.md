// Ask Apple and Google again whether a stored Cloud purchase is still paid (owner ruling of
// 26 December 2026 on access-ended.js): nobody's 90 days start, and nothing is deleted, unless the
// store itself says the purchase ended. A stored expiry can be stale (a renewal the app never
// reported), so it is never enough on its own. When a store can't be asked (no key, an outage, no
// stored token), the answer is `unavailable` and the caller waits.
//
// - Apple (App Store Server API, the same key as connect): a subscription's latest status
//   (getAllSubscriptionStatuses), a lifetime purchase's transaction (getTransactionInfo, whose
//   revocationDate is a refund). A paid download (`app:` reference) never ends.
// - Google (Play Developer API, the same service account): needs the purchase token, which connect
//   and the purchase refresh now keep sealed with CLOUD_MASTER_KEY (`cloud_purchase_checks`).
//   Purchases recorded before that have none and stay `unavailable` until the app refreshes.
// - The family beta (`beta`) is the server's own record, and test purchases (local and staging
//   only) are their own truth: neither is asked.
import { z } from 'zod';
import { cloudAppConfig } from '../../core/cloud-apps.js';
import { openPurchaseToken, sealPurchaseToken } from './crypto.js';
import { appleClients, googleClient } from './purchases.js';
import { testPurchasesAllowed } from './test-purchases.js';

/** @typedef {import('../../core/cloud-apps.js').CloudApp} CloudApp */
/** @typedef {{store:string, reference:string, account_id:string, app:CloudApp, product_id:string|null, kind:string, expires_at:number|null, revoked:number}} PurchaseRow */
/** What the store says now, or why it couldn't be asked.
 * @typedef {{state:'current', expiresAt:number|null, revoked:boolean}|{state:'unavailable', why:string}} Recheck */
/** The store clients, replaceable in tests.
 * @typedef {{apple:(app:CloudApp)=>Promise<{library:any, client:any, verifier:any}>, google:()=>Promise<{request:(options:{url:string,timeout:number})=>Promise<{data:unknown}>}>}} StoreClients */

/** @type {StoreClients} */
export const storeClients = { apple: appleClients, google: googleClient };

/** A purchase is asked again at most this often by the weekly refresh (lifetime refunds). */
const refreshMs = 7 * 86_400_000;

/** Apple subscription statuses (App Store Server API `Status`). */
const appleActive = new Set([1, 4]); // active, billing grace period
const appleRevoked = 5;

/** @param {PurchaseRow} row @returns {Recheck} */
const asStored = (row) => ({
  state: 'current',
  expiresAt: row.expires_at,
  revoked: Boolean(row.revoked),
});
/** @param {string} why @returns {Recheck} */
const unavailable = (why) => ({ state: 'unavailable', why });

/**
 * Ask the store about one stored purchase. @public (scripts/verify-purchase-recheck.js loads it)
 * @param {Env} env @param {PurchaseRow} row @param {number} now @param {StoreClients} [clients]
 * @returns {Promise<Recheck>}
 */
export async function recheckPurchase(env, row, now, clients = storeClients) {
  if (row.store === 'beta') return asStored(row);
  if (row.reference.startsWith('test:'))
    return testPurchasesAllowed(env) ? asStored(row) : unavailable('test_purchase');
  try {
    if (row.store === 'app_store') return await appleRecheck(row, now, clients);
    if (row.store === 'google_play') return await googleRecheck(env, row, now, clients);
  } catch (error) {
    return unavailable(error instanceof Error ? error.name : 'error');
  }
  return unavailable('unknown_store');
}

/** @param {PurchaseRow} row @param {number} now @param {StoreClients} clients @returns {Promise<Recheck>} */
async function appleRecheck(row, now, clients) {
  if (row.reference.startsWith('app:')) return asStored(row);
  // `<original>` or, for Family Sharing, `family:<original>:<the member's transaction>`.
  const parts = row.reference.split(':');
  const family = parts[0] === 'family';
  const original = family ? parts[1] : row.reference;
  const transactionId = family ? parts[2] : row.reference;
  if (!original || !transactionId || !/^\d{1,32}$/.test(original))
    return unavailable('apple_reference');
  const { client, verifier } = await clients.apple(row.app);
  if (row.kind === 'subscription') {
    const answer = await client.getAllSubscriptionStatuses(original);
    /** @type {Array<{status?:number, originalTransactionId?:string, signedTransactionInfo?:string, signedRenewalInfo?:string}>} */
    const items = (answer?.data ?? []).flatMap(
      (/** @type {{lastTransactions?:unknown[]}} */ group) => group.lastTransactions ?? [],
    );
    const item = items.find((one) => one.originalTransactionId === original);
    if (!item?.signedTransactionInfo || typeof item.status !== 'number')
      return unavailable('apple_no_status');
    const transaction = await verifier.verifyAndDecodeTransaction(item.signedTransactionInfo);
    const expires = Number(transaction.expiresDate);
    if (appleActive.has(item.status)) {
      const renewal =
        item.status === 4 && item.signedRenewalInfo
          ? await verifier.verifyAndDecodeRenewalInfo(item.signedRenewalInfo)
          : null;
      const until = Math.max(
        Number.isFinite(expires) ? expires : 0,
        Number(renewal?.gracePeriodExpiresDate ?? 0),
      );
      // Apple says it's active: never earlier than now, whatever the dates say.
      return { state: 'current', expiresAt: Math.max(until, now + 86_400_000), revoked: false };
    }
    return {
      state: 'current',
      expiresAt: Math.min(Number.isFinite(expires) ? expires : now, now),
      revoked: item.status === appleRevoked || Boolean(transaction.revocationDate),
    };
  }
  const answer = await client.getTransactionInfo(transactionId);
  if (!answer?.signedTransactionInfo) return unavailable('apple_no_transaction');
  const transaction = await verifier.verifyAndDecodeTransaction(answer.signedTransactionInfo);
  return { state: 'current', expiresAt: null, revoked: Boolean(transaction.revocationDate) };
}

/** @param {Env} env @param {PurchaseRow} row @param {number} now @param {StoreClients} clients @returns {Promise<Recheck>} */
async function googleRecheck(env, row, now, clients) {
  const sealed = await env.DIRECTORY.withSession('first-primary')
    .prepare('SELECT token FROM cloud_purchase_checks WHERE store=? AND reference=?')
    .bind(row.store, row.reference)
    .first();
  if (typeof sealed?.token !== 'string') return unavailable('google_no_token');
  const config = cloudAppConfig[row.app].googlePlay;
  const productId = row.product_id ?? '';
  const kind = Object.hasOwn(config.products, productId) ? config.products[productId] : undefined;
  if (!kind) return unavailable('google_product');
  const token = await openPurchaseToken(
    env.CLOUD_MASTER_KEY,
    row.store,
    row.reference,
    sealed.token,
  );
  const client = await clients.google();
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(config.packageName)}/purchases`;
  /** @type {unknown} */
  let data;
  try {
    ({ data } = await client.request({
      url:
        kind === 'subscription'
          ? `${base}/subscriptionsv2/tokens/${encodeURIComponent(token)}`
          : `${base}/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}`,
      timeout: 10000,
    }));
  } catch (error) {
    const status = /** @type {{response?:{status?:number}}} */ (error).response?.status;
    // Google answers 410 for a subscription that ended long ago (its token is gone).
    if (status === 410 && kind === 'subscription')
      return { state: 'current', expiresAt: Math.min(row.expires_at ?? now, now), revoked: false };
    return unavailable(`google_${status ?? 'error'}`);
  }
  if (kind === 'subscription') {
    const result = z
      .object({
        subscriptionState: z.string().optional(),
        lineItems: z
          .array(z.object({ productId: z.string(), expiryTime: z.string().optional() }).loose())
          .optional(),
      })
      .loose()
      .parse(data);
    const item = result.lineItems?.find((line) => line.productId === productId);
    const expiry = item?.expiryTime ? Date.parse(item.expiryTime) : NaN;
    const running = [
      'SUBSCRIPTION_STATE_ACTIVE',
      'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
      'SUBSCRIPTION_STATE_CANCELED', // cancelled renewal: paid until its expiry
    ].includes(result.subscriptionState ?? '');
    if (running && Number.isFinite(expiry) && expiry > now)
      return { state: 'current', expiresAt: expiry, revoked: false };
    if (result.subscriptionState === 'SUBSCRIPTION_STATE_PENDING')
      return unavailable('google_pending');
    return {
      state: 'current',
      expiresAt: Math.min(Number.isFinite(expiry) ? expiry : now, now),
      revoked: false,
    };
  }
  const product = z.object({ purchaseState: z.number().optional() }).loose().parse(data);
  if (product.purchaseState === 2) return unavailable('google_pending');
  // 0 purchased; 1 cancelled, which for a one-time product is a refund or chargeback.
  return { state: 'current', expiresAt: null, revoked: product.purchaseState !== 0 };
}

/**
 * Ask again about every store purchase of an account and record the answers (expiry, refund).
 * Returns false when any store couldn't be asked: the caller then waits.
 * @param {Env} env @param {string} accountId @param {number} now @param {StoreClients} [clients]
 */
export async function recheckAccount(env, accountId, now, clients = storeClients) {
  const { results } = await env.DIRECTORY.withSession('first-primary')
    .prepare(
      `SELECT store, reference, account_id, app, product_id, kind, expires_at, revoked
       FROM cloud_purchases WHERE account_id=? AND store<>'beta'`,
    )
    .bind(accountId)
    .all();
  let complete = true;
  for (const row of /** @type {PurchaseRow[]} */ (/** @type {unknown} */ (results))) {
    // oxlint-disable-next-line no-await-in-loop -- one store call at a time
    const answer = await recheckPurchase(env, row, now, clients);
    // oxlint-disable-next-line no-await-in-loop
    await record(env, row, answer, now);
    if (answer.state === 'unavailable') complete = false;
  }
  return complete;
}

/**
 * The weekly refresh: ask again about purchases that still count, oldest check first, so a refund
 * of a lifetime purchase (which never expires on its own) or of a running subscription is found.
 * Returns how many were asked and how many turned out refunded.
 * @param {Env} env @param {number} now @param {number} limit @param {string[]|null} [only]
 * @param {StoreClients} [clients]
 */
export async function refreshPurchases(env, now, limit, only = null, clients = storeClients) {
  const { results } = await env.DIRECTORY.withSession('first-primary')
    .prepare(
      `SELECT p.store, p.reference, p.account_id, p.app, p.product_id, p.kind, p.expires_at, p.revoked
       FROM cloud_purchases p LEFT JOIN cloud_purchase_checks c ON c.store=p.store AND c.reference=p.reference
       WHERE p.store IN ('app_store','google_play') AND p.revoked=0
         AND (p.expires_at IS NULL OR p.expires_at>?1)
         AND (c.checked_at IS NULL OR c.checked_at<=?1-?2)
         AND (?4 IS NULL OR p.account_id IN (SELECT value FROM json_each(?4)))
       ORDER BY COALESCE(c.checked_at, 0), p.store, p.reference LIMIT ?3`,
    )
    .bind(now, refreshMs, limit, only === null ? null : JSON.stringify(only))
    .all();
  let refunded = 0;
  for (const row of /** @type {PurchaseRow[]} */ (/** @type {unknown} */ (results))) {
    // oxlint-disable-next-line no-await-in-loop
    const answer = await recheckPurchase(env, row, now, clients);
    // oxlint-disable-next-line no-await-in-loop
    await record(env, row, answer, now);
    if (answer.state === 'current' && answer.revoked) refunded += 1;
  }
  return { asked: results.length, refunded };
}

/** Save the store's answer on the purchase, and when it was asked.
 * @param {Env} env @param {PurchaseRow} row @param {Recheck} answer @param {number} now */
async function record(env, row, answer, now) {
  const db = env.DIRECTORY.withSession('first-primary');
  const statements = [
    db
      .prepare(
        `INSERT INTO cloud_purchase_checks(store, reference, account_id, checked_at, outcome) VALUES(?,?,?,?,?)
         ON CONFLICT(store, reference) DO UPDATE SET checked_at=excluded.checked_at, outcome=excluded.outcome`,
      )
      .bind(
        row.store,
        row.reference,
        row.account_id,
        now,
        answer.state === 'current' ? (answer.revoked ? 'revoked' : 'ok') : answer.why,
      ),
  ];
  if (answer.state === 'current')
    statements.push(
      db
        .prepare(
          'UPDATE cloud_purchases SET expires_at=?, revoked=? WHERE store=? AND reference=? AND account_id=?',
        )
        .bind(answer.expiresAt, answer.revoked ? 1 : 0, row.store, row.reference, row.account_id),
    );
  await db.batch(statements);
}

/**
 * Keep a Google purchase token, sealed, so the re-check can ask Google later. Only for the
 * account the purchase is bound to. @param {Env} env @param {string} reference
 * @param {string} accountId @param {string} token
 */
export async function rememberPurchaseToken(env, reference, accountId, token) {
  const sealed = await sealPurchaseToken(env.CLOUD_MASTER_KEY, 'google_play', reference, token);
  await env.DIRECTORY.withSession('first-primary')
    .prepare(
      `INSERT INTO cloud_purchase_checks(store, reference, account_id, token)
       SELECT 'google_play', ?1, ?2, ?3
       WHERE EXISTS(SELECT 1 FROM cloud_purchases WHERE store='google_play' AND reference=?1 AND account_id=?2)
       ON CONFLICT(store, reference) DO UPDATE SET token=excluded.token, account_id=excluded.account_id`,
    )
    .bind(reference, accountId, sealed)
    .run();
}
