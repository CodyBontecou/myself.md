// myself.md Cloud app API: /v1/connections, /v1/connection, /v1/ingest (docs/cloud/app-api.md),
// and a Health.md phone's clinic report, /v1/connection/clinics (docs/cloud/clinic-connections.md).
// Apps sign in with a per-app OAuth client, exchange the short-lived access token for an
// upload-only credential, and upload one artifact per request with it.
import { hostFor, linkOrigin, tokenCheck } from '../../server/hosts.js';
import { verifyAccessToken } from '../identity-keys.js';
import { z } from 'zod';
import {
  appOfClient,
  historyEarliestDate,
  includedHistoryDays,
  purchaseEligibility,
} from '../../core/cloud-apps.js';
import {
  acceptedReceipt,
  artifactRejection,
  declaredApp,
  parseManifest,
  rejectedReceipt,
  splitUpload,
  transportError,
} from '../../core/cloud-ingest.js';
import { indexArtifact, recordIdentity, recordValues } from '../../core/agent-data-records.js';
import { accountOf, bucketFor, planOf, quotaFor, storeIn } from './accounts.js';
import { accessEndedOf, accessRegained } from './access-ended.js';
import { rememberPurchaseToken } from './purchase-recheck.js';
import { betaUntil, purchaseCountsSql } from './beta.js';
import { storeSweep } from './store-sweep.js';
import { encryptArtifact, sealRecordValue, sha256Hex, unwrapDataKey } from './crypto.js';
import { runOfOne, sealedValueLimit } from './series-index.js';
import { digest as subjectKey } from '../tickets.js';
import {
  PurchaseRejected,
  PurchaseUnavailable,
  purchaseSchema,
  verifyPurchase,
} from './purchases.js';
import { guardianConsentState, sharingSummary } from './sharing.js';
import { refusalThrown } from './sharing-store.js';
import { historyDays } from './test-purchases.js';
import { readBytes } from '../request.js';
import { peopleDatabase } from '../identity-people.js';
import { clinicLimits, clinicReportBody } from './clinics.js';

/** @typedef {import('../../core/cloud-apps.js').CloudApp} CloudApp */
/** @typedef {import('./accounts.js').Region} Region */

const maxBody = 64 * 1024 * 1024 + 64 * 1024;
const stageBatch = 2000;
const credentialPattern = /^mup_[A-Za-z0-9_-]{43}$/;
const ingestContentType = 'application/x-healthmd-agent-data-ingest';

/** Times each stage for the Server-Timing header (measure-first). */
class Timer {
  constructor() {
    /** @type {string[]} */
    this.entries = [];
    this.last = performance.now();
  }
  /** @param {string} name */
  mark(name) {
    const now = performance.now();
    this.entries.push(`${name};dur=${(now - this.last).toFixed(1)}`);
    this.last = now;
  }
  header() {
    return this.entries.join(', ');
  }
}

/** @param {unknown} body @param {number} status @param {Timer} [timer] */
function json(body, status, timer) {
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  if (timer) headers.set('Server-Timing', timer.header());
  return Response.json(body, { status, headers });
}

/** @param {string} error @param {string} message @param {number} status */
function apiError(error, message, status) {
  return json({ error, message }, status);
}

/** @param {Env} env @param {'unauthorized'|'quota_exceeded'|'consent_required'|'history_limit'} error @param {import('../../core/cloud-ingest.js').TransportReason} reason @param {Timer} [timer] */
function transport(env, error, reason, timer) {
  return json(
    transportError(error, reason, linkOrigin(env)),
    error === 'unauthorized' ? 401 : 403,
    timer,
  );
}

/** Route /v1/* app API requests. Returns null for any other path.
 * @param {Request} request @param {Env} env @returns {Promise<Response|null>} */
export async function cloudAppRequest(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/v1/')) return null;
  if (url.pathname === '/v1/connections') {
    if (request.method !== 'POST') return apiError('method_not_allowed', 'Use POST.', 405);
    return connect(request, env);
  }
  if (url.pathname === '/v1/ops/store-sweep' && request.method === 'POST')
    return storeSweep(request, env);
  if (url.pathname === '/v1/test/owner-index')
    return env.ALLOW_HTTP_DEV === '1' &&
      /** @type {{CLOUD_TEST_ROUTES?:string}} */ (env).CLOUD_TEST_ROUTES === '1' &&
      request.method === 'POST'
      ? ownerIndexFixture(request, env)
      : null;
  if (url.pathname === '/v1/test/legacy-account')
    return env.ALLOW_HTTP_DEV === '1' &&
      /** @type {{CLOUD_TEST_ROUTES?:string}} */ (env).CLOUD_TEST_ROUTES === '1' &&
      request.method === 'POST'
      ? legacyAccountFixture(request, env)
      : null;
  const routes = {
    'POST /v1/ingest': ingest,
    'POST /v1/ingest/known': knownRoute,
    'GET /v1/connection': statusRoute,
    'DELETE /v1/connection': disconnect,
    'PUT /v1/connection/purchase': refreshPurchase,
    'PUT /v1/connection/clinics': reportClinics,
  };
  const handler = /** @type {Record<string, typeof ingest>} */ (routes)[
    `${request.method} ${url.pathname}`
  ];
  if (!handler) {
    const listed = Object.keys(routes).some((route) => route.endsWith(` ${url.pathname}`));
    // Other /v1/ paths belong to the public API; leave them to the existing router.
    return listed ? apiError('method_not_allowed', 'Method not allowed.', 405) : null;
  }
  return handler(request, env, new Timer());
}

// ---------------------------------------------------------------- credentials

/** @param {Request} request */
function presentedCredential(request) {
  const value = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? null;
  return value && credentialPattern.test(value) ? value : null;
}

function newCredential() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `mup_${btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')}`;
}

/** Account routing and entitlement for a credential, in one directory query.
 * @param {Env} env @param {string} hash @param {number} now */
async function credentialRoute(env, hash, now) {
  const row = await env.DIRECTORY.withSession('first-primary')
    .prepare(
      `SELECT c.account_id, c.app, a.region, a.created,
         EXISTS(SELECT 1 FROM cloud_purchases p WHERE p.account_id=c.account_id AND p.revoked=0 AND (p.expires_at IS NULL OR p.expires_at>?1) AND ${purchaseCountsSql('p')}) plan_active,
         EXISTS(SELECT 1 FROM cloud_purchases p WHERE p.account_id=c.account_id AND p.app=c.app AND p.revoked=0 AND (p.expires_at IS NULL OR p.expires_at>?1) AND ${purchaseCountsSql('p')}) app_active,
         EXISTS(SELECT 1 FROM minor_ages y WHERE y.account_id=c.account_id) child_age_known,
         EXISTS(SELECT 1 FROM consent_gates g WHERE g.account_id=c.account_id) gated
       FROM cloud_credentials c JOIN cloud_accounts a ON a.account_id=c.account_id WHERE c.hash=?2`,
    )
    .bind(now, hash)
    .first();
  if (!row) return null;
  return {
    accountId: String(row.account_id),
    app: /** @type {CloudApp} */ (String(row.app)),
    region: /** @type {Region} */ (String(row.region)),
    created: Number(row.created),
    planActive: Boolean(row.plan_active),
    appPlanActive: Boolean(row.app_active),
    childAgeKnown: Boolean(row.child_age_known),
    gated: Boolean(row.gated),
  };
}

/** Whether storing this account's uploads needs a guardian's verified consent it doesn't have
 * (docs/cloud/child-data-law.md; sharing owns the rule), read from the family directory. Only
 * for a recorded child age without a store-held gate (consent-gate.js), until every account
 * has one. @param {Env} env @param {string} accountId @param {number} now */
async function consentBlocked(env, accountId, now) {
  const state = await guardianConsentState(
    env.DIRECTORY.withSession('first-primary'),
    accountId,
    now,
  );
  return !state.collection;
}

// ---------------------------------------------------------------- connect

const connectSchema = z
  .object({
    app: z.enum(['health_md', 'whereday', 'screentime_md']),
    device: z
      .object({
        id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        name: z.string().trim().min(1).max(64),
        platform: z.enum(['apple', 'android', 'macos']),
      })
      .strict(),
    profile: z
      .object({
        id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        name: z.string().trim().min(1).max(80),
        schedule: z.string().trim().max(120).default(''),
      })
      .strict(),
    purchase: purchaseSchema,
  })
  .strict();

/** Verify the OAuth access token an app got from sign-in: issuer, the /v1 audience, the
 * myselfmd.connect scope, and an app client. @param {Request} request @param {Env} env */
async function connectToken(request, env) {
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  if (!token || token.startsWith('mup_')) return null;
  try {
    // Paired: this host's issuer and its /v1 only (docs/cloud/hosts.md, "Sign-in").
    const { payload } = await verifyAccessToken(
      env,
      token,
      tokenCheck(env, hostFor(env, request), '/v1'),
    );
    const app = appOfClient(payload.azp);
    if (
      !payload.sub ||
      !app ||
      typeof payload.scope !== 'string' ||
      !payload.scope.split(' ').includes('myselfmd.connect')
    )
      return null;
    return { subject: `${env.ACCOUNT_NAMESPACE}|${payload.sub}`, app };
  } catch {
    return null;
  }
}

/**
 * The store proof, checked; when it's refused or isn't this app's paid plan, the family beta
 * allowlist (beta.js) may stand in for it. Returns the refusal to send otherwise.
 * @param {Env} env @param {CloudApp} app @param {unknown} proof @param {number} now
 * @param {{subject?:string, accountId?:string}} who
 * @returns {Promise<Response|{evidence:any, decision:any}|{betaUntil:number}>}
 */
async function checkedPurchase(env, app, proof, now, who) {
  /** @type {Response} */
  let refusal;
  try {
    const evidence = await verifyPurchase(env, app, /** @type {any} */ (proof));
    const decision = purchaseEligibility(app, evidence, now);
    if (decision.eligible) return { evidence, decision };
    refusal = apiError(
      'purchase_required',
      `A paid plan of this app is required (${decision.reason}).`,
      402,
    );
  } catch (error) {
    if (error instanceof PurchaseUnavailable)
      refusal = apiError(
        'purchase_unavailable',
        'Purchase verification is unavailable. Try again later.',
        503,
      );
    else if (error instanceof PurchaseRejected)
      refusal = apiError('purchase_required', 'A paid plan of this app is required.', 402);
    else throw error;
  }
  const until = await betaUntil(/** @type {any} */ (env), who, now);
  return until === null ? refusal : { betaUntil: until };
}

/** The purchase row to record: the store's, or the account's beta plan for this app.
 * @param {{evidence:any, decision:any}|{betaUntil:number}} checked @param {string} accountId @param {CloudApp} app */
function settled(checked, accountId, app) {
  if (!('betaUntil' in checked)) return checked;
  return {
    evidence: { store: 'beta', reference: `${accountId}:${app}`, productId: null },
    decision: { kind: 'beta', expiresAt: checked.betaUntil },
  };
}

/** @param {Request} request @param {Env} env */
async function connect(request, env) {
  const timer = new Timer();
  const auth = await connectToken(request, env);
  if (!auth) return apiError('unauthorized', 'Sign in to myself.md again.', 401);
  timer.mark('auth');
  let input;
  try {
    input = connectSchema.parse(
      JSON.parse(new TextDecoder().decode(await readBytes(request, 64 * 1024))),
    );
  } catch {
    return apiError('invalid_request', 'The connection request is invalid.', 400);
  }
  if (input.app !== auth.app)
    return apiError('app_mismatch', 'This app signed in as a different app.', 409);
  const now = Date.now();
  const checked = await checkedPurchase(env, input.app, input.purchase, now, {
    subject: auth.subject,
  });
  if (checked instanceof Response) return checked;
  timer.mark('purchase');
  // Local fixtures (ALLOW_HTTP_DEV=1 only) may set the sign-in country to exercise EU storage.
  const country =
    (env.ALLOW_HTTP_DEV === '1' ? request.headers.get('x-myselfmd-test-country') : null) ??
    /** @type {{cf?:{country?:string}}} */ (request).cf?.country;
  const account = await accountOf(env, auth.subject, country);
  const { evidence, decision } = settled(checked, account.accountId, input.app);
  const gate = await env.DIRECTORY.withSession('first-primary')
    .prepare(
      `SELECT EXISTS(SELECT 1 FROM consent_gates WHERE account_id=?1) gated,
         EXISTS(SELECT 1 FROM minor_ages WHERE account_id=?1) child_age_known`,
    )
    .bind(account.accountId)
    .first();
  if (
    gate?.gated
      ? await storeIn(env, account.accountId, account.region).consentGateRefuses(now)
      : gate?.child_age_known && (await consentBlocked(env, account.accountId, now))
  )
    return transport(env, 'consent_required', 'guardian_consent_required', timer);
  const db = env.DIRECTORY.withSession('first-primary');
  await db
    .prepare(
      `INSERT INTO cloud_purchases(store,reference,account_id,app,product_id,kind,expires_at,revoked,verified_at) VALUES(?,?,?,?,?,?,?,0,?)
       ON CONFLICT(store,reference) DO UPDATE SET expires_at=excluded.expires_at,revoked=0,verified_at=excluded.verified_at,product_id=excluded.product_id,kind=excluded.kind
       WHERE cloud_purchases.account_id=excluded.account_id`,
    )
    .bind(
      evidence.store,
      evidence.reference,
      account.accountId,
      input.app,
      evidence.productId,
      decision.kind,
      decision.expiresAt,
      now,
    )
    .run();
  const owner = await db
    .prepare('SELECT account_id FROM cloud_purchases WHERE store=? AND reference=?')
    .bind(evidence.store, evidence.reference)
    .first();
  if (owner?.account_id !== account.accountId)
    return apiError(
      'purchase_required',
      'This purchase is already connected to another myself.md account.',
      402,
    );
  if (input.purchase.store === 'google_play' && evidence.store === 'google_play')
    await rememberPurchaseToken(
      env,
      evidence.reference,
      account.accountId,
      input.purchase.purchase_token,
    );
  await accessRegained(env, account.accountId);
  timer.mark('directory');
  const credential = newCredential();
  const hash = await sha256Hex(new TextEncoder().encode(credential));
  const store = storeIn(env, account.accountId, account.region);
  const { connectionId, revoked } = await store.connectApp({
    accountId: account.accountId,
    region: account.region,
    app: input.app,
    device: input.device,
    profile: input.profile,
    credentialHash: hash,
    now,
  });
  await db.batch([
    db
      .prepare('INSERT INTO cloud_credentials(hash,account_id,connection_id,app) VALUES(?,?,?,?)')
      .bind(hash, account.accountId, connectionId, input.app),
    ...revoked.map((/** @type {string} */ old) =>
      db.prepare('DELETE FROM cloud_credentials WHERE hash=?').bind(old),
    ),
  ]);
  timer.mark('store');
  const body = await statusBody(env, store, hash, now, {
    accountId: account.accountId,
    app: input.app,
    region: account.region,
    planActive: true,
    appPlanActive: true,
  });
  return json(
    {
      connection_id: connectionId,
      upload_credential: credential,
      idle_expiry_days: 30,
      account: body?.account ?? null,
      status: body,
    },
    201,
    timer,
  );
}

// ---------------------------------------------------------------- ingest

/** @param {Request} request @param {Env} env @param {Timer} timer */
async function ingest(request, env, timer) {
  const contentType = request.headers.get('content-type')?.split(';')[0]?.trim();
  if (contentType !== ingestContentType)
    return apiError('unsupported_media_type', `Use ${ingestContentType}.`, 415);
  const credential = presentedCredential(request);
  if (!credential) return transport(env, 'unauthorized', 'signed_out', timer);
  const now = Date.now();
  const hash = await sha256Hex(new TextEncoder().encode(credential));
  const route = await credentialRoute(env, hash, now);
  if (!route) return transport(env, 'unauthorized', 'signed_out', timer);
  timer.mark('directory');
  let body;
  try {
    body = await readBytes(request, maxBody);
  } catch {
    return apiError('payload_too_large', 'An artifact is at most 64 MiB.', 413);
  }
  timer.mark('read');
  const framed = splitUpload(body);
  const line = framed ? new TextDecoder().decode(framed.manifestLine) : '';
  const loose = /** @type {{byte_count?:unknown,sha256?:unknown}} */ (safeJson(line) ?? {});
  const store = storeIn(env, route.accountId, route.region);
  const quotaBytes = quotaFor(env, route.planActive);
  const admission = await store.admit({
    credentialHash: hash,
    artifactApp: declaredApp(line),
    byteCount:
      typeof loose.byte_count === 'number' ? loose.byte_count : (framed?.artifact.length ?? 0),
    sha256: typeof loose.sha256 === 'string' ? loose.sha256 : null,
    quotaBytes,
    planActive: route.planActive,
    appPlanActive: route.appPlanActive,
    // The store-held gate decides when the marker is set; otherwise the directory (transitional).
    gated: route.gated,
    consentBlocked:
      !route.gated && route.childAgeKnown && (await consentBlocked(env, route.accountId, now)),
    accountId: route.accountId,
    now,
  });
  timer.mark('admit');
  if (admission.outcome !== 'admit')
    return transport(
      env,
      admission.outcome,
      /** @type {import('../../core/cloud-ingest.js').TransportReason} */ (admission.reason),
      timer,
    );
  const admitted =
    /** @type {{connectionId:string,stored:boolean,deleted:boolean,wrappedKey:string}} */ (
      /** @type {unknown} */ (admission)
    );
  if (!framed) return json(rejectedReceipt('manifest_incomplete'), 200, timer);
  const parsed = parseManifest(line);
  if (!parsed.ok) return json(rejectedReceipt(parsed.code), 200, timer);
  const { manifest } = parsed;
  const digest = await sha256Hex(framed.artifact);
  timer.mark('hash');
  const rejection = artifactRejection(manifest, framed.artifact.length, digest);
  if (rejection)
    return json(
      rejectedReceipt(
        rejection,
        await store.partition(admitted.connectionId, manifest.artifact_kind, manifest.owner_date),
      ),
      200,
      timer,
    );
  // The owner deleted these exact bytes: accept them so the app stops resending, store nothing.
  // With nothing left for that day, the receipt echoes the upload (docs/cloud/app-api.md §8).
  // History before the plan's limit (owner decision, 23 December 2026): new bytes for such a
  // day are refused; bytes already stored or deleted keep their answer. A myself.md transport
  // error (403), not a receipt: agent-data v1 receipts have exactly four rejection codes.
  if (
    !admitted.stored &&
    !admitted.deleted &&
    manifest.owner_date < historyEarliestDate(route.created, historyDays(env, includedHistoryDays))
  )
    return transport(env, 'history_limit', 'history_limit', timer);
  if (admitted.deleted)
    return json(
      acceptedReceipt(
        manifest,
        (await store.partition(
          admitted.connectionId,
          manifest.artifact_kind,
          manifest.owner_date,
        )) ?? {
          owner_date: manifest.owner_date,
          authoritative: { revision_id: manifest.sha256, completeness: manifest.completeness },
          complete_revision_present: manifest.completeness.type === 'complete',
          partial_revision_present: manifest.completeness.type === 'partial',
        },
      ),
      200,
      timer,
    );
  /** @type {string|null} */
  let r2Key = null;
  /** @type {{state:'indexed'|'unindexable',records:number}|null} */
  let index = null;
  if (!admitted.stored) {
    /** @type {Awaited<ReturnType<typeof unwrapDataKey>>} */
    let key;
    try {
      key = await unwrapDataKey(
        env.CLOUD_MASTER_KEY,
        route.accountId,
        Uint8Array.from(atob(admitted.wrappedKey), (char) => char.charCodeAt(0)),
      );
      // Small values of runs of one are sealed with the file's key (docs/cloud/series-index.md).
      index = await stageIndex(store, manifest, parsed.app, framed.artifact, (locator, bytes) =>
        sealRecordValue(key, route.accountId, manifest.sha256, locator, bytes),
      );
    } catch {
      return json(rejectedReceipt('transient'), 200, timer);
    }
    timer.mark('index');
    r2Key = `acct/${route.accountId}/${manifest.owner_date}/${manifest.sha256}`;
    try {
      const sealed = await encryptArtifact(key, route.accountId, manifest.sha256, framed.artifact);
      timer.mark('encrypt');
      await bucketFor(env, route.region).put(r2Key, sealed, {
        httpMetadata: { contentType: 'application/octet-stream' },
      });
      timer.mark('r2');
    } catch {
      return json(rejectedReceipt('transient'), 200, timer);
    }
  }
  const committed = await store.commit({
    credentialHash: hash,
    accountId: route.accountId,
    manifest,
    app: parsed.app,
    r2Key,
    index,
    quotaBytes,
    now,
  });
  timer.mark('commit');
  if (committed.outcome === 'unauthorized')
    return transport(env, 'unauthorized', 'signed_out', timer);
  if (committed.outcome === 'quota_exceeded')
    return transport(env, 'quota_exceeded', 'storage_full', timer);
  if (committed.outcome === 'retry') return json(rejectedReceipt('transient'), 200, timer);
  if (committed.changed) {
    await store.catalogChanged(route.accountId);
    timer.mark('catalog');
  }
  return json(acceptedReceipt(manifest, committed.partition), 200, timer);
}

/** Index a new blob and stage its records in the store before commit. Bytes that aren't valid
 * UTF-8 or an indexable artifact are stored with no records (still readable whole). A run of one
 * whose value is small carries it sealed (`seal`), so reads of it needn't open the file.
 * @param {ReturnType<typeof storeIn>} store @param {import('../../core/cloud-ingest.js').IngestManifest} manifest
 * @param {string} app @param {Uint8Array} bytes
 * @param {(locator: string, bytes: Uint8Array) => Promise<Uint8Array>} seal */
async function stageIndex(store, manifest, app, bytes, seal) {
  /** @type {string|null} */
  let text = null;
  try {
    // Keep a BOM: the reference reader rejects it, so such bytes stay unindexed.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    text = null;
  }
  const parsed = text === null ? null : indexArtifact(manifest, text);
  if (!parsed) return { state: /** @type {const} */ ('unindexable'), records: 0 };
  const staged = await Promise.all(
    parsed.records.map(async (record) =>
      Object.assign(record, {
        record_id: await sha256Hex(
          new TextEncoder().encode(
            recordIdentity(manifest.sha256, record.locator, record.metric_ids),
          ),
        ),
      }),
    ),
  );
  const values = recordValues(/** @type {string} */ (text));
  await Promise.all(
    staged.map(async (record) => {
      if (!runOfOne(record.locator) || record.byte_length > sealedValueLimit) return;
      const value = values(record.locator);
      if (value === undefined) return;
      Object.assign(record, {
        sealed: await seal(
          JSON.stringify(record.locator),
          new TextEncoder().encode(
            JSON.stringify({ v: value, s: record.start_time, e: record.end_time }),
          ),
        ),
      });
    }),
  );
  const unique = new Set(staged.map((record) => record.record_id)).size;
  for (let start = 0; start < staged.length; start += stageBatch)
    // Sequential: one transaction per batch keeps each RPC small.
    // oxlint-disable-next-line no-await-in-loop
    await store.stageRecords(manifest.sha256, app, staged.slice(start, start + stageBatch));
  return { state: /** @type {const} */ ('indexed'), records: unique };
}

const fixtureOperations = new Set([
  'revision',
  'recordsOfArtifact',
  'indexedRecords',
  'locateRecord',
  'existingIds',
  'readValue',
  'scanArtifacts',
  'getArtifact',
  'coverage',
  'readArtifactChunk',
  'readAs',
  'seriesCheck',
]);

/** Local fixtures only (ALLOW_HTTP_DEV=1): the owner index and the owner's own readAs for the
 * credential's account, so end-to-end checks run against the real store. Never routed in
 * production. @param {Request} request @param {Env} env */
async function ownerIndexFixture(request, env) {
  const authorized = await credentialStore(request, env);
  if (!authorized) return apiError('unauthorized', 'Unknown credential.', 401);
  const body = /** @type {{op?:unknown,args?:unknown}} */ (
    JSON.parse(new TextDecoder().decode(await readBytes(request, 1024 * 1024)))
  );
  const op = String(body.op);
  const args = Array.isArray(body.args) ? body.args : [];
  if (!fixtureOperations.has(op)) return apiError('invalid_request', 'Unknown operation.', 400);
  const store = /** @type {Record<string, (...args: unknown[]) => unknown>} */ (
    /** @type {unknown} */ (authorized.store)
  );
  const { accountId } = authorized.route;
  const result =
    op === 'readAs'
      ? refusalThrown(
          await store.readAs?.(
            {
              account: accountId,
              principal: 'person',
              client: { kind: 'web', id: 'fixture', name: 'Fixture' },
            },
            { owner: accountId, query: args[0] },
          ),
        )
      : await store[op]?.(...args);
  const value =
    result instanceof Uint8Array
      ? { base64: btoa(String.fromCharCode(...result)) }
      : result instanceof Set
        ? [...result]
        : result;
  return json({ account_id: accountId, result: value ?? null }, 200);
}

/** @param {string} text */
function safeJson(text) {
  try {
    const value = /** @type {unknown} */ (JSON.parse(text));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- known, status, disconnect

const knownSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            artifact_kind: z.string().min(1).max(64),
            owner_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            sha256: z.string().regex(/^[0-9a-f]{64}$/),
          })
          .strict(),
      )
      .max(400),
  })
  .strict();

/** @param {Request} request @param {Env} env @param {Timer} timer */
async function knownRoute(request, env, timer) {
  const authorized = await credentialStore(request, env);
  if (!authorized) return transport(env, 'unauthorized', 'signed_out', timer);
  let input;
  try {
    input = knownSchema.parse(
      JSON.parse(new TextDecoder().decode(await readBytes(request, 128 * 1024))),
    );
  } catch {
    return apiError('invalid_request', 'Send at most 400 items.', 400);
  }
  const result = await authorized.store.known(authorized.hash, input.items, authorized.now);
  if (!result) return transport(env, 'unauthorized', 'signed_out', timer);
  return json({ known: result }, 200, timer);
}

/** @param {Request} request @param {Env} env */
async function credentialStore(request, env) {
  const credential = presentedCredential(request);
  if (!credential) return null;
  const now = Date.now();
  const hash = await sha256Hex(new TextEncoder().encode(credential));
  const route = await credentialRoute(env, hash, now);
  if (!route) return null;
  return { route, hash, now, store: storeIn(env, route.accountId, route.region) };
}

/** @param {Request} request @param {Env} env @param {Timer} timer */
async function statusRoute(request, env, timer) {
  const authorized = await credentialStore(request, env);
  if (!authorized) return transport(env, 'unauthorized', 'signed_out', timer);
  const body = await statusBody(
    env,
    authorized.store,
    authorized.hash,
    authorized.now,
    authorized.route,
  );
  return body ? json(body, 200, timer) : transport(env, 'unauthorized', 'signed_out', timer);
}

/** @param {Env} env @param {ReturnType<typeof storeIn>} store @param {string} hash @param {number} now
 * @param {{accountId:string,app:CloudApp,region:Region,planActive:boolean,appPlanActive:boolean}} route */
async function statusBody(env, store, hash, now, route) {
  const connection = await store.connectionStatus(hash, now);
  if (!connection) return null;
  const [account, plan, sharing, ended] = await Promise.all([
    accountLabel(env, route.accountId),
    planOf(env, route.accountId, now),
    sharingSummary(env, route.accountId, route.app),
    accessEndedOf(env, route.accountId, now),
  ]);
  const quota = plan.quota_bytes;
  const appPlan = plan.apps.find((item) => item.app === route.app);
  return {
    connection: {
      id: connection.id,
      app: connection.app,
      device_name: connection.device_name,
      profile_name: connection.profile_name,
      last_upload_at:
        connection.last_upload_at === null
          ? null
          : new Date(connection.last_upload_at).toISOString(),
      idle_expires_at: new Date(connection.idle_expires_at).toISOString(),
    },
    account,
    plan: { tier: plan.tier, source_app: plan.source_app, active: plan.active },
    app_purchase: {
      verified: Boolean(appPlan?.active),
      expires_at: appPlan?.expires_at ?? null,
    },
    storage: {
      used_bytes: connection.used_bytes,
      quota_bytes: quota,
      available_bytes: Math.max(0, quota - connection.used_bytes),
    },
    backfill: { earliest_date: await historyFrom(env, route.accountId) },
    sharing,
    // Paid access ended: uploads are refused (plan_inactive) and the stored data is deleted on
    // delete_at unless access comes back first (storage-api.md, "When access ends").
    access_ended: ended,
    open_url: `${linkOrigin(env)}/dashboard/apps`,
  };
}

/** The oldest day the account's plan accepts (`backfill.earliest_date`). Plus, which lifts the
 * limit, isn't sold yet. @param {Env} env @param {string} accountId */
async function historyFrom(env, accountId) {
  const row = await env.DIRECTORY.withSession('first-primary')
    .prepare('SELECT created FROM cloud_accounts WHERE account_id=?')
    .bind(accountId)
    .first();
  return row
    ? historyEarliestDate(Number(row.created), historyDays(env, includedHistoryDays))
    : null;
}

/** Display name and masked email for the app's account card. @param {Env} env @param {string} accountId */
async function accountLabel(env, accountId) {
  const subject = await env.DIRECTORY.withSession('first-primary')
    .prepare('SELECT subject FROM cloud_accounts WHERE account_id=?')
    .bind(accountId)
    .first();
  const userId =
    String(subject?.subject ?? '')
      .split('|')
      .pop() ?? '';
  const user =
    env.IDENTITY_ENABLED === '1' && userId
      ? await peopleDatabase(env)
          .prepare('SELECT name,email FROM "user" WHERE id=?')
          .bind(userId)
          .first()
      : null;
  return {
    display_name: typeof user?.name === 'string' && user.name ? user.name : null,
    email: typeof user?.email === 'string' ? maskEmail(user.email) : null,
  };
}

/** s•••@example.com @param {string} email */
function maskEmail(email) {
  const at = email.lastIndexOf('@');
  return at > 0 ? `${email[0]}•••${email.slice(at)}` : '•••';
}

/** @param {Request} request @param {Env} env @param {Timer} timer */
async function disconnect(request, env, timer) {
  const authorized = await credentialStore(request, env);
  if (!authorized) return transport(env, 'unauthorized', 'signed_out', timer);
  await authorized.store.disconnectCredential(authorized.hash, authorized.now);
  await env.DIRECTORY.prepare('DELETE FROM cloud_credentials WHERE hash=?')
    .bind(authorized.hash)
    .run();
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

/** @param {Request} request @param {Env} env @param {Timer} timer */
async function refreshPurchase(request, env, timer) {
  const authorized = await credentialStore(request, env);
  if (!authorized) return transport(env, 'unauthorized', 'signed_out', timer);
  let proof;
  try {
    // `{"purchase": {...}}` as in connect; the bare proof is accepted too.
    const sent = JSON.parse(new TextDecoder().decode(await readBytes(request, 64 * 1024)));
    proof = purchaseSchema.parse(
      sent && typeof sent === 'object' && 'purchase' in sent ? sent.purchase : sent,
    );
  } catch {
    return apiError('invalid_request', 'The purchase proof is invalid.', 400);
  }
  const { route, now } = authorized;
  const checked = await checkedPurchase(env, route.app, proof, now, {
    accountId: route.accountId,
  });
  if (checked instanceof Response) return checked;
  const { evidence, decision } = settled(checked, route.accountId, route.app);
  const db = env.DIRECTORY.withSession('first-primary');
  await db
    .prepare(
      `INSERT INTO cloud_purchases(store,reference,account_id,app,product_id,kind,expires_at,revoked,verified_at) VALUES(?,?,?,?,?,?,?,0,?)
       ON CONFLICT(store,reference) DO UPDATE SET expires_at=excluded.expires_at,revoked=0,verified_at=excluded.verified_at,product_id=excluded.product_id,kind=excluded.kind
       WHERE cloud_purchases.account_id=excluded.account_id`,
    )
    .bind(
      evidence.store,
      evidence.reference,
      route.accountId,
      route.app,
      evidence.productId,
      decision.kind,
      decision.expiresAt,
      now,
    )
    .run();
  if (proof.store === 'google_play' && evidence.store === 'google_play')
    await rememberPurchaseToken(env, evidence.reference, route.accountId, proof.purchase_token);
  await accessRegained(env, route.accountId);
  const body = await statusBody(env, authorized.store, authorized.hash, now, {
    ...route,
    planActive: true,
    appPlanActive: true,
  });
  return body ? json(body, 200, timer) : transport(env, 'unauthorized', 'signed_out', timer);
}

/** Replace this connection's clinic report (docs/cloud/clinic-connections.md). Health.md only;
 * connection details, never health values. Idempotent: the same body leaves the same list.
 * @param {Request} request @param {Env} env @param {Timer} timer */
async function reportClinics(request, env, timer) {
  const authorized = await credentialStore(request, env);
  if (!authorized) return transport(env, 'unauthorized', 'signed_out', timer);
  if (authorized.route.app !== 'health_md')
    return apiError('wrong_app', 'Only Health.md reports clinic connections.', 403);
  let input;
  try {
    input = clinicReportBody.parse(
      JSON.parse(new TextDecoder().decode(await readBytes(request, clinicLimits.bytes))),
    );
  } catch (error) {
    if (/** @type {{status?:number}} */ (error)?.status === 413)
      return apiError('too_large', `Send at most ${clinicLimits.bytes} bytes.`, 413);
    return apiError(
      'invalid_request',
      `Send {"clinics": [...]}: at most ${clinicLimits.clinics} clinics, each with exactly the fields in docs/cloud/clinic-connections.md.`,
      400,
    );
  }
  const stored = await authorized.store.replaceClinics(
    authorized.hash,
    input.clinics,
    authorized.now,
  );
  if (!stored) return transport(env, 'unauthorized', 'signed_out', timer);
  return json({ ...stored, reported_at: new Date(authorized.now).toISOString() }, 200, timer);
}

/** Local fixtures only (ALLOW_HTTP_DEV=1, CLOUD_TEST_ROUTES=1, and the import secret): seed a
 * fictional pre-Cloud account (MyselfAccount importBatch) without migration mode, which closes
 * the routes the checks need, or read one hosted export as the export's legacy copy does. Never routed in production or on staging.
 * @param {Request} request @param {Env} env */
async function legacyAccountFixture(request, env) {
  const supplied = request.headers.get('authorization') ?? '';
  if (!env.IMPORT_SECRET || supplied !== `Migration ${env.IMPORT_SECRET}`)
    return apiError('not_found', 'Not found.', 404);
  const body = /** @type {{subject:string, file?:string}} */ (
    JSON.parse(new TextDecoder().decode(await readBytes(request, 1024 * 1024)))
  );
  const account = /** @type {any} */ (env.ACCOUNTS.getByName(subjectKey(body.subject)));
  // `file`: what the export's legacy copy gets for one hosted export (gone, damaged or ok).
  if (body.file) {
    const got = await account.personalExportFile(body.subject, body.file);
    return json({ status: got.status }, 200);
  }
  await account.importBatch(body);
  return json({ ok: true }, 200);
}
