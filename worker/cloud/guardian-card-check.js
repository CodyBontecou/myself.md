// Verifying a guardian with a small confirmation charge on their card (16 CFR 312.5(b)(2)(ii):
// a monetary transaction that notifies the account holder). Owner decision, 2026-12-22. Stripe
// Checkout takes the card, so no card detail ever reaches us; we charge `checkAmount`, refund it
// at once and record only the result: method `payment_transaction` and a Stripe reference.
//
// Test mode only until launch: a key that isn't `sk_test_…`, or a session Stripe reports as live,
// is refused, so the flow can't charge a real card. Not legal advice: docs/cloud/child-data-law.md.
import { linkOrigin } from '../../server/hosts.js';
import { gdprCountry } from '../../core/consent-age.js';
import { recordVerifiedConsent } from './guardian-consent.js';
import { refreshGates } from './consent-gate.js';
import { regionOf, storeIn } from './accounts.js';

/** @typedef {import('./guardian-consent.js').Db} Db */
/** @typedef {{STRIPE_SECRET_KEY?:string, STRIPE_WEBHOOK_SECRET?:string, PUBLIC_URL:string}} StripeEnv */

/** The charge, in minor units: Stripe's smallest card charge in USD and EUR. */
const checkAmount = 50;
const stripeApi = 'https://api.stripe.com/v1';
const evidencePrefix = 'stripe_test:';
const webhookTolerance = 300;
const encoder = new TextEncoder();

/** Nothing to start: no pending consent, or not this guardian's. */
export class CardCheckRefused extends Error {}
/** Stripe isn't configured with a test key, or it failed: nothing was recorded; retry is safe. */
export class CardCheckUnavailable extends Error {}
/** Stripe is still handling the same request (same idempotency key) or a lock on the charge. */
class StripeBusy extends CardCheckUnavailable {}

/** @param {StripeEnv} env @returns {string|null} the test-mode secret key, or null */
function testKey(env) {
  const key = env.STRIPE_SECRET_KEY ?? '';
  return key.startsWith('sk_test_') ? key : null;
}

/** @param {StripeEnv} env */
export function cardCheckAvailable(env) {
  return testKey(env) !== null;
}

/** @param {string} country */
function checkCurrency(country) {
  return gdprCountry(country) ? 'eur' : 'usd';
}

/**
 * @param {StripeEnv} env @param {'GET'|'POST'} method @param {string} path
 * @param {Record<string,string|number>} [form] @param {string} [idempotencyKey]
 * @returns {Promise<any>}
 */
async function stripe(env, method, path, form, idempotencyKey) {
  const key = testKey(env);
  if (!key) throw new CardCheckUnavailable('Card checks are not available yet.');
  /** @type {Record<string,string>} */
  const headers = { Authorization: `Bearer ${key}` };
  if (form) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  let response;
  try {
    response = await fetch(
      `${stripeApi}${path}`,
      form
        ? {
            method,
            headers,
            body: new URLSearchParams(
              Object.entries(form).map(([k, v]) => [k, String(v)]),
            ).toString(),
          }
        : { method, headers },
    );
  } catch {
    throw new CardCheckUnavailable('The card check service didn’t answer. Try again.');
  }
  const body = await response.json().catch(() => null);
  if (response.status === 404) throw new CardCheckRefused('Unknown card check.');
  // The webhook and the guardian's return can refund at the same moment with one idempotency key:
  // Stripe answers the second 409 (its only use of 409) until the first finishes, or 429
  // lock_timeout on the charge.
  if (response.status === 409 || (response.status === 429 && body?.error?.code === 'lock_timeout'))
    throw new StripeBusy('The card check is still being processed. Try again.');
  if (!response.ok || body === null)
    throw new CardCheckUnavailable('The card check service failed. Try again.');
  // Stripe marks live objects `livemode: true` (a Refund carries no such field at all).
  if (body.livemode === true) throw new CardCheckUnavailable('Only test-mode card checks run.');
  return body;
}

/**
 * Refund the check, once. A concurrent call with the same key waits for the first and gets its
 * answer (Stripe replays the stored response), so retry briefly instead of failing.
 * @param {StripeEnv} env @param {string} sessionId @param {string} paymentIntent
 */
async function refundOnce(env, sessionId, paymentIntent) {
  const call = () =>
    stripe(
      env,
      'POST',
      '/refunds',
      { payment_intent: paymentIntent, reason: 'requested_by_customer' },
      `guardian-check-refund-${sessionId}`,
    );
  for (const wait of [300, 700, 1500])
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof StripeBusy)) throw error;
      await new Promise((done) => setTimeout(done, wait));
    }
  return call();
}

/** The newest pending consent per purpose. @param {Db} db @param {string} child @param {string} guardian */
async function pendingConsents(db, child, guardian) {
  const rows = (
    await db
      .prepare(
        `SELECT consent_id, purpose FROM guardian_consents
         WHERE child=? AND guardian=? AND status='pending' ORDER BY requested DESC`,
      )
      .bind(child, guardian)
      .all()
  ).results;
  /** @type {Map<string,string>} */
  const latest = new Map();
  for (const row of rows)
    if (!latest.has(String(row.purpose))) latest.set(String(row.purpose), String(row.consent_id));
  return [...latest.values()];
}

/**
 * The guardian starts a card check covering their pending consents for `child`. Returns Stripe's
 * hosted page; the card never passes through us.
 * @param {StripeEnv} env @param {Db} db
 * @param {{child:string, childHandle:string, guardian:string, country:string, nowMs:number}} input
 */
export async function startCardCheck(env, db, input) {
  const consents = await pendingConsents(db, input.child, input.guardian);
  if (consents.length === 0)
    throw new CardCheckRefused('Start the consent first: there is nothing pending to verify.');
  const currency = checkCurrency(input.country);
  const back = `${linkOrigin(env)}/dashboard/family`;
  const session = await stripe(env, 'POST', '/checkout/sessions', {
    mode: 'payment',
    'payment_method_types[0]': 'card',
    'line_items[0][quantity]': 1,
    'line_items[0][price_data][currency]': currency,
    'line_items[0][price_data][unit_amount]': checkAmount,
    'line_items[0][price_data][product_data][name]': 'Guardian check (refunded right away)',
    'payment_intent_data[description]': 'myself.md guardian check, refunded',
    success_url: `${back}?card_check={CHECKOUT_SESSION_ID}&child=${input.childHandle}`,
    cancel_url: `${back}?card_check=cancelled&child=${input.childHandle}`,
    expires_at: Math.floor(input.nowMs / 1000) + 30 * 60,
    'metadata[kind]': 'guardian_consent',
    'metadata[child]': input.child,
    'metadata[guardian]': input.guardian,
    'metadata[consents]': consents.join(','),
  });
  return {
    id: String(session.id),
    url: String(session.url),
    amount: checkAmount,
    currency,
    expires: new Date(Number(session.expires_at) * 1000).toISOString(),
  };
}

/**
 * Finish a card check: re-read the session from Stripe (never trust the caller or the webhook
 * body), require it paid for exactly `checkAmount`, refund it, then verify the consents it covers.
 * Safe to repeat: the refund is idempotent and consents already verified by it are kept.
 * @param {StripeEnv & Env} env @param {Db} db @param {string} sessionId
 * @param {{guardian?:string, nowMs:number}} options `guardian` set when the guardian finishes it
 * @returns {Promise<{child:string, verified:string[]}>}
 */
export async function completeCardCheck(env, db, sessionId, options) {
  if (!/^cs_test_[A-Za-z0-9_]{1,200}$/.test(sessionId))
    throw new CardCheckRefused('Unknown card check.');
  const session = await stripe(env, 'GET', `/checkout/sessions/${sessionId}`);
  if (session.livemode !== false) throw new CardCheckUnavailable('Only test-mode card checks run.');
  const meta = session.metadata ?? {};
  if (meta.kind !== 'guardian_consent') throw new CardCheckRefused('Unknown card check.');
  const child = String(meta.child);
  const guardian = String(meta.guardian);
  if (options.guardian !== undefined && options.guardian !== guardian)
    throw new CardCheckRefused('Unknown card check.');
  if (session.status !== 'complete' || session.payment_status !== 'paid')
    throw new CardCheckRefused('The card check wasn’t completed.');
  if (session.amount_total !== checkAmount || typeof session.payment_intent !== 'string')
    throw new CardCheckRefused('Unknown card check.');
  const refund = await refundOnce(env, sessionId, session.payment_intent);
  if (refund.status === 'failed' || refund.status === 'canceled')
    throw new CardCheckUnavailable('The refund didn’t go through. Try again.');
  const evidence = `${evidencePrefix}${session.payment_intent}`;
  /** @type {string[]} */
  const verified = [];
  for (const consentId of String(meta.consents ?? '')
    .split(',')
    .filter(Boolean)) {
    // oxlint-disable-next-line no-await-in-loop -- at most two consents, each checked in order
    const row = await db
      .prepare(
        'SELECT purpose, status, evidence FROM guardian_consents WHERE consent_id=? AND child=? AND guardian=?',
      )
      .bind(consentId, child, guardian)
      .first();
    if (!row) continue;
    if (row.status === 'pending')
      // oxlint-disable-next-line no-await-in-loop -- see above
      await recordVerifiedConsent(db, {
        consentId,
        method: 'payment_transaction',
        evidence,
        nowMs: options.nowMs,
      }).catch(() => {}); // The webhook and the guardian's return can race: re-read below.
    // oxlint-disable-next-line no-await-in-loop -- see above
    const after = await db
      .prepare('SELECT status, evidence FROM guardian_consents WHERE consent_id=?')
      .bind(consentId)
      .first();
    if (after?.status === 'verified' && after.evidence === evidence)
      verified.push(String(row.purpose));
  }
  // A verified consent loosens the store-held gate only now, after its commit (consent-gate.js).
  await refreshGates(env, { regionOf, storeIn }, [child], options.nowMs);
  return { child, verified };
}

/** @param {Uint8Array} a @param {Uint8Array} b */
function sameBytes(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) diff |= Number(a[i]) ^ Number(b[i]);
  return diff === 0;
}

/** @param {string} hex */
function hexBytes(hex) {
  return Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
}

/**
 * Check a Stripe webhook's signature (Stripe-Signature: t=…,v1=…) and return its event, or null.
 * @param {StripeEnv} env @param {string} body @param {string|null} header @param {number} nowMs
 * @returns {Promise<any|null>}
 */
async function webhookEvent(env, body, header, nowMs) {
  const secret = env.STRIPE_WEBHOOK_SECRET ?? '';
  if (!secret.startsWith('whsec_') || !header) return null;
  const parts = header.split(',').map((part) => part.split('='));
  const time = Number(parts.find(([k]) => k === 't')?.[1]);
  if (!Number.isInteger(time) || Math.abs(nowMs / 1000 - time) > webhookTolerance) return null;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const expected = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(`${time}.${body}`)),
  );
  const signed = parts
    .filter(([k, v]) => k === 'v1' && /^[0-9a-f]{64}$/.test(v ?? ''))
    .some(([, v]) => sameBytes(hexBytes(String(v)), expected));
  if (!signed) return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/**
 * Stripe calls this when a checkout completes, so a guardian who closes the tab after paying is
 * still refunded and verified. Answers 400 to an unsigned call; 500 asks Stripe to retry.
 * @param {Request} request @param {StripeEnv & Env} env
 */
export async function stripeWebhook(request, env) {
  const body = await request.text();
  if (body.length > 100000) return Response.json({ error: 'Too large.' }, { status: 413 });
  const event = await webhookEvent(env, body, request.headers.get('stripe-signature'), Date.now());
  if (!event) return Response.json({ error: 'Bad signature.' }, { status: 400 });
  if (event.type !== 'checkout.session.completed' || event.livemode !== false)
    return Response.json({ received: true });
  const id = String(event.data?.object?.id ?? '');
  try {
    await completeCardCheck(env, env.DIRECTORY, id, { nowMs: Date.now() });
  } catch (error) {
    if (error instanceof CardCheckRefused) return Response.json({ received: true });
    return Response.json({ error: 'Retry.' }, { status: 500 });
  }
  return Response.json({ received: true });
}
