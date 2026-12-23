// The three apps that upload to myself.md Cloud: OAuth clients and the paid products that let
// an app send (docs/cloud/app-api.md). Product ids are confirmed by each app's workstream.

/** @typedef {'health_md'|'whereday'|'screentime_md'} CloudApp */
/** @typedef {'subscription'|'lifetime'} ProductKind */
/** @typedef {{clients:string[],appStore:{bundleId:string,products:Record<string,ProductKind>,paidDownloadBefore:number|null},googlePlay:{packageName:string,products:Record<string,ProductKind>}}} CloudAppConfig */

/** @type {Record<CloudApp, CloudAppConfig>} */
export const cloudAppConfig = {
  health_md: {
    clients: ['healthmd-phone'],
    appStore: {
      bundleId: 'com.codybontecou.obsidianhealth',
      products: {
        'com.codybontecou.obsidianhealth.unlock': 'lifetime',
        'com.codybontecou.obsidianhealth.unlock.family': 'lifetime',
        'com.codybontecou.obsidianhealth.unlock.family.upgrade': 'lifetime',
        'com.codybontecou.obsidianhealth.pro.weekly': 'subscription',
        'com.codybontecou.obsidianhealth.pro.yearly.v2': 'subscription',
        'com.codybontecou.obsidianhealth.pro.family.weekly': 'subscription',
        'com.codybontecou.obsidianhealth.pro.family.yearly.v2': 'subscription',
      },
      // A paid download before the app went freemium counts as a purchase (existing claim flow).
      paidDownloadBefore: Date.UTC(2026, 3, 26),
    },
    googlePlay: {
      packageName: 'com.healthmd.android',
      products: {
        health_md_premium_weekly: 'subscription',
        health_md_premium_yearly: 'subscription',
        health_md_premium_lifetime: 'lifetime',
      },
    },
  },
  whereday: {
    clients: ['whereday-phone'],
    appStore: {
      bundleId: 'com.bontecou.isome',
      products: {
        'com.bontecou.isome.lifetime.individual': 'lifetime',
        'com.bontecou.isome.lifetime': 'lifetime',
        'com.bontecou.isome.lifetime.family.upgrade': 'lifetime',
        'com.bontecou.isome.individual.weekly': 'subscription',
        'com.bontecou.isome.individual.yearly': 'subscription',
        'com.bontecou.isome.family.weekly': 'subscription',
        'com.bontecou.isome.family.yearly': 'subscription',
      },
      // Whereday also had paid downloads; its freemium date isn't confirmed yet, so none count.
      paidDownloadBefore: null,
    },
    googlePlay: {
      packageName: 'com.bontecou.whereday',
      products: { whereday_individual: 'subscription', whereday_export_lifetime: 'lifetime' },
    },
  },
  screentime_md: {
    clients: ['screentime-phone', 'screentime-desktop'],
    appStore: {
      bundleId: 'tech.isolated.screentime',
      products: {
        'tech.isolated.screentime.pro.yearly': 'subscription',
        'tech.isolated.screentime.pro.weekly': 'subscription',
        'tech.isolated.screentime.lifetime': 'lifetime',
      },
      paidDownloadBefore: null,
    },
    googlePlay: {
      packageName: 'tech.isolated.screentime',
      products: {
        'tech.isolated.screentime.pro.yearly': 'subscription',
        'tech.isolated.screentime.pro.weekly': 'subscription',
        'tech.isolated.screentime.lifetime': 'lifetime',
      },
    },
  },
};

/** The app an OAuth client connects for, or null. @param {unknown} clientId @returns {CloudApp|null} */
export function appOfClient(clientId) {
  for (const [app, config] of Object.entries(cloudAppConfig))
    if (typeof clientId === 'string' && config.clients.includes(clientId))
      return /** @type {CloudApp} */ (app);
  return null;
}

/** Included storage while the size is a placeholder (beta: generous). Phase 1 cost measurement
 * sets the real number. @type {number} */
export const includedQuotaBytes = 10_000_000_000;
/** False while pricing is unset: the store enforces includedQuotaBytes, but owner-facing
 * reads show the included amount as unknown (null). */
export const includedQuotaAnnounced = false;

/** History sent at sign-up (owner decision, 23 December 2026): the included plan accepts days
 * up to this many days before the Cloud account was created; older history is a Plus feature.
 * Placeholder until Plus is priced. @type {number} */
export const includedHistoryDays = 365;

/** The oldest day (YYYY-MM-DD) the included plan accepts for an account created at `createdMs`:
 * the UTC date of creation minus `days`, minus one more day so no time zone loses a day.
 * @param {number} createdMs @param {number} days */
export function historyEarliestDate(createdMs, days) {
  const day = 86_400_000;
  return new Date(createdMs - (days + 1) * day).toISOString().slice(0, 10);
}

/** What a store reported about one purchase, after server-side verification.
 * @typedef {{store:'app_store'|'google_play',productId:string|null,reference:string,revoked:boolean,expiresAt:number|null,familyShared:boolean,paidDownloadAt?:number}} PurchaseEvidence */
/** @typedef {{eligible:true,kind:ProductKind|'paid_download',expiresAt:number|null}|{eligible:false,reason:string}} PurchaseDecision */

/** Whether verified store evidence is a paid plan of this app that is active now. A paid
 * download only counts for apps that were paid before going freemium.
 * @param {CloudApp} app @param {PurchaseEvidence} evidence @param {number} now @returns {PurchaseDecision} */
export function purchaseEligibility(app, evidence, now) {
  const config = cloudAppConfig[app];
  if (evidence.revoked) return { eligible: false, reason: 'refunded or revoked' };
  if (evidence.paidDownloadAt !== undefined) {
    const before = evidence.store === 'app_store' ? config.appStore.paidDownloadBefore : null;
    return before !== null && evidence.paidDownloadAt < before
      ? { eligible: true, kind: 'paid_download', expiresAt: null }
      : { eligible: false, reason: 'not a paid download of this app' };
  }
  const products =
    evidence.store === 'app_store' ? config.appStore.products : config.googlePlay.products;
  const kind =
    evidence.productId && Object.hasOwn(products, evidence.productId)
      ? products[evidence.productId]
      : undefined;
  if (!kind) return { eligible: false, reason: "not this app's paid plan" };
  if (kind === 'subscription' && (evidence.expiresAt === null || evidence.expiresAt <= now))
    return { eligible: false, reason: 'subscription expired' };
  return { eligible: true, kind, expiresAt: kind === 'subscription' ? evidence.expiresAt : null };
}
