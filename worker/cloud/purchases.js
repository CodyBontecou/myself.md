// Verify an app's purchase proof with Apple or Google before connecting it to myself.md Cloud.
// The client's claim is never trusted: every proof is re-read from the store's server API.
import process from 'node:process';
import { z } from 'zod';
import { cloudAppConfig } from '../../core/cloud-apps.js';
import { appleRoots, googleCredentials } from '../../server/purchase-credentials.js';
import { testPurchasesAllowed } from './test-purchases.js';

/** @typedef {import('../../core/cloud-apps.js').CloudApp} CloudApp */
/** @typedef {import('../../core/cloud-apps.js').PurchaseEvidence} PurchaseEvidence */

export const purchaseSchema = z.union([
  z
    .object({ store: z.literal('app_store'), signed_transaction: z.string().min(1).max(30000) })
    .strict(),
  z
    .object({ store: z.literal('app_store'), app_transaction: z.string().min(1).max(30000) })
    .strict(),
  z
    .object({ store: z.literal('app_store'), transaction_id: z.string().regex(/^\d{1,32}$/) })
    .strict(),
  z
    .object({
      store: z.literal('google_play'),
      product_id: z.string().min(1).max(200),
      purchase_token: z.string().min(1).max(30000),
    })
    .strict(),
  // Local and CI fixtures (ALLOW_HTTP_DEV=1) and the synthetic staging Worker
  // (CLOUD_TEST_PURCHASES=1); never accepted on myself.md (testPurchasesAllowed).
  z
    .object({
      store: z.literal('test'),
      product_id: z.string().min(1).max(200),
      reference: z.string().min(1).max(200),
      expires_at: z.number().int().nullable(),
    })
    .strict(),
]);
/** @typedef {z.infer<typeof purchaseSchema>} PurchaseProof */

export class PurchaseUnavailable extends Error {}
export class PurchaseRejected extends Error {}

/** Apple app ids for production verification. Health.md and Whereday share the team key. */
const appleAppIds = {
  health_md: () => Number(process.env.HEALTH_MD_APPLE_APP_ID),
  whereday: () => Number(process.env.ISO_ME_APPLE_APP_ID),
  screentime_md: () => 6841074668,
};

/** @param {Env} env @param {CloudApp} app @param {PurchaseProof} proof @returns {Promise<PurchaseEvidence>} */
export async function verifyPurchase(env, app, proof) {
  if (proof.store === 'test') {
    if (!testPurchasesAllowed(env)) throw new PurchaseRejected('Test purchases are disabled.');
    const appStore = cloudAppConfig[app].appStore.products;
    return {
      store: Object.hasOwn(appStore, proof.product_id) ? 'app_store' : 'google_play',
      productId: proof.product_id,
      reference: `test:${proof.reference}`,
      revoked: false,
      expiresAt: proof.expires_at,
      familyShared: false,
    };
  }
  return proof.store === 'google_play' ? googlePurchase(app, proof) : applePurchase(app, proof);
}

/** The App Store Server API client and signed-data verifier for an app, from the configured key
 * (APPLE_IAP_PRIVATE_KEY, APPLE_IAP_KEY_ID, APPLE_IAP_ISSUER_ID, root certificates, app ids).
 * Throws PurchaseUnavailable when any is missing. Shared by connect and the re-check
 * (purchase-recheck.js). @param {CloudApp} app */
export async function appleClients(app) {
  const library = await import('@apple/app-store-server-library');
  const { SignedDataVerifier, AppStoreServerAPIClient, Environment } = library;
  const roots = appleRoots();
  const appId = appleAppIds[app]();
  const environment =
    process.env.IAP_SANDBOX === '1' ? Environment.SANDBOX : Environment.PRODUCTION;
  const key = process.env.APPLE_IAP_PRIVATE_KEY;
  if (
    !roots.length ||
    !Number.isSafeInteger(appId) ||
    !key ||
    !process.env.APPLE_IAP_KEY_ID ||
    !process.env.APPLE_IAP_ISSUER_ID
  )
    throw new PurchaseUnavailable('Apple purchase verification is not configured.');
  const bundleId = cloudAppConfig[app].appStore.bundleId;
  const verifier = new SignedDataVerifier(roots, true, environment, bundleId, appId);
  const client = new AppStoreServerAPIClient(
    key,
    process.env.APPLE_IAP_KEY_ID,
    process.env.APPLE_IAP_ISSUER_ID,
    bundleId,
    environment,
  );
  return { library, client, verifier };
}

/** @param {CloudApp} app @param {Extract<PurchaseProof,{store:'app_store'}>} proof @returns {Promise<PurchaseEvidence>} */
async function applePurchase(app, proof) {
  const { library, client, verifier } = await appleClients(app);
  const { VerificationException } = library;
  try {
    if ('app_transaction' in proof) {
      const supplied = await verifier.verifyAndDecodeAppTransaction(proof.app_transaction);
      if (!supplied.appTransactionId) throw new PurchaseRejected('App transaction id is missing.');
      const current = await client.getAppTransactionInfo(supplied.appTransactionId);
      if (!current.signedAppTransactionInfo) throw new PurchaseRejected('Unknown app transaction.');
      const decoded = await verifier.verifyAndDecodeAppTransaction(
        current.signedAppTransactionInfo,
      );
      return {
        store: 'app_store',
        productId: null,
        reference: `app:${decoded.appTransactionId}`,
        revoked: false,
        expiresAt: null,
        familyShared: false,
        paidDownloadAt: decoded.originalPurchaseDate ?? Number.POSITIVE_INFINITY,
      };
    }
    const transactionId =
      'transaction_id' in proof
        ? proof.transaction_id
        : (await verifier.verifyAndDecodeTransaction(proof.signed_transaction)).transactionId;
    if (!transactionId) throw new PurchaseRejected('Transaction id is missing.');
    const current = await client.getTransactionInfo(transactionId);
    if (!current.signedTransactionInfo) throw new PurchaseRejected('Unknown transaction.');
    const transaction = await verifier.verifyAndDecodeTransaction(current.signedTransactionInfo);
    if (!transaction.originalTransactionId)
      throw new PurchaseRejected('Transaction is incomplete.');
    return {
      store: 'app_store',
      productId: transaction.productId ?? null,
      // Family members each get their own transaction, so each binds to their own account.
      reference: `${transaction.inAppOwnershipType === 'FAMILY_SHARED' ? 'family:' : ''}${transaction.originalTransactionId}${transaction.inAppOwnershipType === 'FAMILY_SHARED' ? `:${transaction.transactionId}` : ''}`,
      revoked: Boolean(transaction.revocationDate),
      expiresAt: transaction.expiresDate ?? null,
      familyShared: transaction.inAppOwnershipType === 'FAMILY_SHARED',
    };
  } catch (error) {
    if (error instanceof PurchaseRejected) throw error;
    if (error instanceof VerificationException) {
      if (error.status === library.VerificationStatus.RETRYABLE_VERIFICATION_FAILURE)
        throw new PurchaseUnavailable('Apple verification is temporarily unavailable.');
      throw new PurchaseRejected('Apple could not verify this purchase.');
    }
    if (error instanceof library.APIException && error.httpStatusCode === 404)
      throw new PurchaseRejected('Unknown transaction.');
    throw new PurchaseUnavailable('Apple verification is temporarily unavailable.');
  }
}

/** @param {CloudApp} app @param {Extract<PurchaseProof,{store:'google_play'}>} proof @returns {Promise<PurchaseEvidence>} */
async function googlePurchase(app, proof) {
  const config = cloudAppConfig[app].googlePlay;
  const kind = Object.hasOwn(config.products, proof.product_id)
    ? config.products[proof.product_id]
    : undefined;
  if (!kind) throw new PurchaseRejected("Not this app's paid plan.");
  const client = await googleClient();
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(config.packageName)}/purchases`;
  const token = encodeURIComponent(proof.purchase_token);
  /** @type {unknown} */
  let data;
  try {
    ({ data } = await client.request({
      url:
        kind === 'subscription'
          ? `${base}/subscriptionsv2/tokens/${token}`
          : `${base}/products/${encodeURIComponent(proof.product_id)}/tokens/${token}`,
      timeout: 10000,
    }));
  } catch (error) {
    const status = /** @type {{response?:{status?:number}}} */ (error).response?.status;
    if (status === 404 || status === 400 || status === 410)
      throw new PurchaseRejected('Unknown purchase.');
    throw new PurchaseUnavailable('Google Play verification is temporarily unavailable.');
  }
  if (kind === 'subscription') {
    const result = z
      .object({
        subscriptionState: z.string().optional(),
        latestOrderId: z.string().optional(),
        lineItems: z
          .array(z.object({ productId: z.string(), expiryTime: z.string().optional() }).loose())
          .optional(),
      })
      .loose()
      .parse(data);
    const item = result.lineItems?.find((line) => line.productId === proof.product_id);
    const active = [
      'SUBSCRIPTION_STATE_ACTIVE',
      'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
      'SUBSCRIPTION_STATE_CANCELED',
    ].includes(result.subscriptionState ?? '');
    const expiry = item?.expiryTime ? Date.parse(item.expiryTime) : NaN;
    return {
      store: 'google_play',
      productId: item ? proof.product_id : null,
      reference: `sub:${await digestToken(proof.purchase_token)}`,
      revoked: false,
      expiresAt: active && Number.isFinite(expiry) ? expiry : null,
      familyShared: false,
    };
  }
  const result = z
    .object({ purchaseState: z.number().optional(), orderId: z.string().optional() })
    .loose()
    .parse(data);
  return {
    store: 'google_play',
    productId: proof.product_id,
    reference: `order:${result.orderId ?? (await digestToken(proof.purchase_token))}`,
    revoked: result.purchaseState !== 0,
    expiresAt: null,
    familyShared: false,
  };
}

/** The Play Developer API client from the configured service account (googleCredentials). Throws
 * PurchaseUnavailable when it isn't configured. Shared with the re-check (purchase-recheck.js).
 * @returns {Promise<{request:(options:{url:string,timeout:number})=>Promise<{data:unknown}>}>} */
export async function googleClient() {
  const credentials = googleCredentials();
  if (!credentials) throw new PurchaseUnavailable('Google Play verification is not configured.');
  const { GoogleAuth } = await import('google-auth-library');
  return /** @type {any} */ (
    await new GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/androidpublisher'],
      credentials,
    }).getClient()
  );
}

/** Purchase tokens are long and secret-ish; bind by their hash. @param {string} token */
async function digestToken(token) {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
