// Families (docs/cloud/sharing-api.md, step 2) on the real CloudStore: create, invites, join as a
// member or as a child, guardians and consent, the age of digital consent, leaving and removal.
// Synthetic people only; birth months are relative to today so the checks never age.
import assert from 'node:assert/strict';
import {
  consentAge,
  consentAgeFrom,
  consentAgeReached,
  guardianConsentRequired,
} from '../core/consent-age.js';
import { noticeVersion } from '../core/parental-notice.js';
import { directoryDb, env, workerModule } from './cloud-world.js';

// ---------------------------------------------------------------- the age of digital consent

assert.equal(consentAge('US'), 13);
assert.equal(consentAge('de'), 16);
assert.equal(consentAge('FR'), 15);
assert.equal(consentAge('ZZ'), 16, 'unknown countries use the most protective age');
// Reached on the first day of the month after the birthday month, never before.
assert.equal(consentAgeFrom('2013-04', 'US'), Date.UTC(2026, 4, 1));
assert.equal(consentAgeReached('2013-04', 'US', Date.UTC(2026, 4, 1) - 1), false);
assert.equal(consentAgeReached('2013-04', 'US', Date.UTC(2026, 4, 1)), true);
assert.equal(consentAgeFrom('2010-12', 'DE'), Date.UTC(2027, 0, 1), 'December rolls into January');
// The legal rule is narrower: the national age in the EU/EEA, otherwise COPPA's 13.
const midMarch2026 = Date.UTC(2026, 2, 15);
assert.equal(guardianConsentRequired('2011-01', 'DE', midMarch2026), true, '15 in Germany');
assert.equal(guardianConsentRequired('2011-01', 'JP', midMarch2026), false, '15 in Japan');
assert.equal(guardianConsentRequired('2014-01', 'JP', midMarch2026), true, '12 anywhere');
assert.equal(guardianConsentRequired('2013-01', 'GB', midMarch2026), false, '13 in the UK');

// ---------------------------------------------------------------- the routes

const { cloudSharingRequest } = await workerModule('../worker/cloud/sharing-routes.js');
const year = new Date().getUTCFullYear();
const tenYearOld = `${year - 10}-01`;

/** @param {string} who @param {string} method @param {string} path @param {unknown} [body] @param {string} [client] */
async function call(who, method, path, body, client = 'myselfmd-dashboard') {
  const response = await cloudSharingRequest(
    new Request(`https://cloud.test${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
    { subject: `family-test-${who}`, client, country: 'US' },
  );
  assert.ok(response, `${method} ${path} is routed`);
  const text = await response.text();
  return { status: response.status, body: /** @type {any} */ (text ? JSON.parse(text) : null) };
}
/** @param {string} link */
const tokenOf = (link) => String(link).split('#')[1];
/** @param {any} state @param {string} name */
const member = (state, name) =>
  state.family.members.find((/** @type {any} */ m) => m.name === name);

for (const [who, name] of /** @type {Array<[string, string]>} */ ([
  ['alex', 'Alex'],
  ['blair', 'Blair'],
  ['kid', 'Kit'],
  ['teen', 'Tay'],
  ['outsider', 'Oak'],
  ['jun', 'Jun'],
]))
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered setup
  await call(who, 'PUT', '/api/cloud/profile', { name });

// Create.
let state = (await call('alex', 'POST', '/api/cloud/family', { name: 'Lee' })).body;
assert.equal(state.family.name, 'Lee');
assert.equal(state.you.role, 'organizer');
assert.equal((await call('alex', 'POST', '/api/cloud/family', { name: 'Again' })).status, 409);
assert.equal(
  (await call('alex', 'POST', '/api/cloud/family', { name: 'Bot' }, 'claude-ai')).body.error,
  'handoff_required',
);
assert.equal((await call('alex', 'GET', '/api/cloud/family', undefined, 'claude-ai')).status, 200);

// A member joins.
const memberInvite = (await call('alex', 'POST', '/api/cloud/family/invites', { role: 'member' }))
  .body.invite;
assert.ok(memberInvite.link.startsWith('https://cloud.test/dashboard/invite#'));
const preview = (await call('blair', 'GET', `/api/cloud/invites/${tokenOf(memberInvite.link)}`))
  .body;
assert.deepEqual(
  [preview.kind, preview.family.name, preview.from.name, preview.role],
  ['family', 'Lee', 'Alex', 'member'],
);
assert.equal(
  (await call('blair', 'POST', `/api/cloud/invites/${tokenOf(memberInvite.link)}/accept`)).status,
  200,
);
assert.equal(
  (await call('outsider', 'POST', `/api/cloud/invites/${tokenOf(memberInvite.link)}/accept`))
    .status,
  404,
  'single use',
);
assert.equal(
  (await call('blair', 'POST', '/api/cloud/family/invites', { role: 'member' })).status,
  403,
  'only the organizer invites',
);

// A child joins: the inviter becomes their guardian, which the child confirms.
assert.equal(
  (
    await call('alex', 'POST', '/api/cloud/family/invites', {
      role: 'child',
      birth_month: `${year - 30}-01`,
      country: 'US',
    })
  ).status,
  400,
  'an adult is invited as a member',
);
const childInvite = (
  await call('alex', 'POST', '/api/cloud/family/invites', {
    role: 'child',
    birth_month: tenYearOld,
    country: 'DE',
  })
).body.invite;
const childPreview = (await call('kid', 'GET', `/api/cloud/invites/${tokenOf(childInvite.link)}`))
  .body;
assert.equal(childPreview.role, 'child');
assert.equal(childPreview.guardian.name, 'Alex');
assert.equal(
  (await call('kid', 'POST', `/api/cloud/invites/${tokenOf(childInvite.link)}/accept`, {})).status,
  400,
  'joining as a child needs explicit confirmation',
);
assert.equal(
  (
    await call('kid', 'POST', `/api/cloud/invites/${tokenOf(childInvite.link)}/accept`, {
      confirm_role: 'child',
    })
  ).status,
  200,
);
state = (await call('alex', 'GET', '/api/cloud/family')).body;
assert.deepEqual(
  state.family.members.map((/** @type {any} */ m) => [
    m.name,
    m.role,
    m.under_consent_age,
    m.guardian?.name ?? null,
  ]),
  [
    ['Alex', 'organizer', false, null],
    ['Blair', 'member', false, null],
    ['Kit', 'member', true, 'Alex'],
  ],
);
const kidState = (await call('kid', 'GET', '/api/cloud/family')).body;
assert.equal(kidState.you.under_consent_age, true);
assert.equal(kidState.you.guardian.name, 'Alex');
// Storage use: your own, and your ward's while under the consent age; never another adult's.
/** @param {any} body */
const storage = (body) =>
  body.family.members.map((/** @type {any} */ m) => [m.name, typeof m.storage_bytes]);
assert.deepEqual(storage(state), [
  ['Alex', 'number'],
  ['Blair', 'object'],
  ['Kit', 'number'],
]);
assert.deepEqual(storage((await call('blair', 'GET', '/api/cloud/family')).body), [
  ['Alex', 'object'],
  ['Blair', 'number'],
  ['Kit', 'object'],
]);
assert.deepEqual(storage(kidState), [
  ['Alex', 'object'],
  ['Blair', 'object'],
  ['Kit', 'number'],
]);
// Someone already in a family can't join another.
const other = (await call('outsider', 'POST', '/api/cloud/family', { name: 'Oak' })).body;
assert.equal(other.family.name, 'Oak');
const second = (await call('alex', 'POST', '/api/cloud/family/invites', { role: 'member' })).body
  .invite;
assert.equal(
  (await call('outsider', 'POST', `/api/cloud/invites/${tokenOf(second.link)}/accept`)).status,
  409,
);

// ---------------------------------------------------------------- guardians and consent

const kit = member(state, 'Kit').id;
const kidShare = {
  intent: {
    audience: { type: 'family' },
    what: { type: 'some', categories: ['sleep'], metric_ids: [] },
    sensitive: [],
    from: null,
    until: null,
    detail: 'summary',
    bulk_download: false,
  },
};
// Kit is 10 in Germany: the law needs a guardian's verified consent (docs/cloud/child-data-law.md).
// The child can't widen; the guardian can't either until that consent is verified.
assert.equal((await call('kid', 'PUT', '/api/cloud/shares', kidShare)).status, 403);
const beforeConsent = await call('alex', 'PUT', `/api/cloud/shares?owner=${kit}`, kidShare);
assert.equal(beforeConsent.status, 403);
assert.match(beforeConsent.body.message, /consent/);
assert.deepEqual(member(state, 'Kit').guardian_consent, {
  required: true,
  collection: false,
  disclosure: false,
  records: [],
  verification: 'unavailable',
});
const blairKit = member((await call('blair', 'GET', '/api/cloud/family')).body, 'Kit').id;
assert.equal(
  member((await call('blair', 'GET', '/api/cloud/family')).body, 'Kit').guardian_consent,
  null,
  'only the child and their guardian see consent',
);
/** @param {string} who @param {string} child @param {string} purpose */
const consent = (who, child, purpose) =>
  call(who, 'POST', '/api/cloud/family/consents', {
    child,
    purpose,
    notice_version: noticeVersion,
  });
assert.equal((await consent('blair', kit, 'disclosure')).status, 404, 'handles are per viewer');
{
  // Only the current notice: a consent always names the text that was shown.
  const stale = await call('alex', 'POST', '/api/cloud/family/consents', {
    child: kit,
    purpose: 'disclosure',
    notice_version: '1',
  });
  assert.deepEqual([stale.status, stale.body.notice_version], [400, noticeVersion]);
  // The notice itself, for the page and for agents alike.
  for (const client of ['myselfmd-dashboard', 'some-agent']) {
    // oxlint-disable-next-line no-await-in-loop -- two clients, in order
    const notice = await call('kid', 'GET', '/api/cloud/family/consent-notice', undefined, client);
    assert.equal(notice.status, 200);
    assert.deepEqual([notice.body.version, notice.body.status], [noticeVersion, 'reviewed']);
    assert.ok(notice.body.sections.some((/** @type {any} */ x) => /refund/.test(x.body)));
  }
}
assert.equal((await consent('blair', blairKit, 'disclosure')).status, 403, 'guardian only');
assert.equal(
  (
    await call('alex', 'POST', '/api/cloud/family/consents', {
      child: kit,
      purpose: 'disclosure',
      method: 'payment_transaction',
      notice_version: noticeVersion,
    })
  ).status,
  400,
  'a guardian can’t claim a verification method',
);
const started = await consent('alex', kit, 'disclosure');
assert.equal(started.status, 202);
assert.deepEqual(
  [started.body.consent.status, started.body.consent.verification],
  ['pending', 'unavailable'],
);
assert.equal(
  (await call('alex', 'PUT', `/api/cloud/shares?owner=${kit}`, kidShare)).status,
  403,
  'a pending consent is not consent',
);
// A verification provider completes it (server only; no route can do this).
{
  const { recordVerifiedConsent } = await workerModule('../worker/cloud/guardian-consent.js');
  const verify = (/** @type {string} */ method) =>
    recordVerifiedConsent(env.DIRECTORY, {
      consentId: started.body.consent.consent_id,
      method,
      evidence: 'synthetic-verification-ref',
      nowMs: Date.now(),
    });
  await assert.rejects(verify('email_plus'), /cannot verify consent to sharing/);
  await assert.rejects(verify('a_note'), /Unknown consent method/);
  await verify('payment_transaction');
  await assert.rejects(verify('payment_transaction'), /No pending consent/);
}
assert.equal((await consent('alex', kit, 'disclosure')).status, 409, 'already verified');
{
  const [record] = member((await call('alex', 'GET', '/api/cloud/family')).body, 'Kit')
    .guardian_consent.records;
  assert.deepEqual(
    [record.purpose, record.status, record.method, record.notice_version],
    ['disclosure', 'verified', 'payment_transaction', noticeVersion],
  );
  assert.ok(record.verified && record.requested);
}
assert.deepEqual(
  member((await call('kid', 'GET', '/api/cloud/family')).body, 'Kit').guardian_consent,
  { required: true, collection: false, disclosure: true },
  'the child sees it too',
);
// In the ward's contacts the guardian has the same handle as in the family (the web relies on it).
{
  const alexId = member(state, 'Alex').id;
  const wardContacts = (await call('alex', 'GET', `/api/cloud/contacts?owner=${kit}`)).body.people;
  assert.ok(wardContacts.some((/** @type {any} */ p) => p.id === alexId));
  // Assistants: not the ward's contacts for the guardian, not a child's own, but an adult's own.
  assert.equal(
    (await call('alex', 'GET', `/api/cloud/contacts?owner=${kit}`, undefined, 'claude-ai')).status,
    403,
  );
  assert.deepEqual(
    (await call('kid', 'GET', '/api/cloud/contacts', undefined, 'claude-ai')).body.people,
    [],
  );
  assert.ok(
    (await call('alex', 'GET', '/api/cloud/contacts', undefined, 'claude-ai')).body.people.length >
      0,
  );
}
const afterConsent = await call('alex', 'PUT', `/api/cloud/shares?owner=${kit}`, kidShare);
assert.equal(afterConsent.status, 200, JSON.stringify(afterConsent.body));
assert.equal(afterConsent.body.shares[0].audience.family.size, 3);
// Another adult can't act for the child; the child can narrow (stop) their own sharing.
assert.equal((await call('blair', 'GET', `/api/cloud/shares?owner=${blairKit}`)).status, 404);
assert.equal(
  (await call('kid', 'GET', '/api/cloud/shares')).body.shares.length,
  1,
  'the child sees their own sharing',
);

// ---------------------------------------------------------------- the guardian's card check

/** The newest collection consent row. */
const collectionRow = () =>
  directoryDb
    .prepare(
      "SELECT * FROM guardian_consents WHERE purpose='collection' ORDER BY requested DESC LIMIT 1",
    )
    .get();

// Owner decision: verify a guardian with a small charge on their card, refunded at once (Stripe,
// test mode only). A fake Stripe answers here: synthetic sessions, no network, no card data.
{
  const { stripeWebhook } = await workerModule('../worker/cloud/guardian-card-check.js');
  const { createHmac } = await import('node:crypto');
  /** @type {Map<string, any>} */
  const sessions = new Map();
  /** @type {Array<{payment_intent:string|null, key:string|null}>} */
  const refunds = [];
  const fake = { liveSession: false, refund: 'succeeded', gets: 0, busy: 0 };
  const realFetch = globalThis.fetch;
  globalThis.fetch = /** @type {any} */ (
    async (/** @type {string} */ url, /** @type {any} */ init) => {
      const path = new URL(url).pathname;
      assert.equal(new URL(url).origin, 'https://api.stripe.com');
      assert.equal(init.headers.Authorization, 'Bearer sk_test_synthetic');
      const form = new URLSearchParams(init.body ?? '');
      if (path === '/v1/checkout/sessions' && init.method === 'POST') {
        const id = `cs_test_${sessions.size + 1}`;
        const metadata = Object.fromEntries(
          [...form].filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v]),
        );
        const session = {
          id,
          url: `https://checkout.stripe.test/${id}`,
          livemode: false,
          status: 'open',
          payment_status: 'unpaid',
          amount_total: Number(form.get('line_items[0][price_data][unit_amount]')),
          currency: form.get('line_items[0][price_data][currency]'),
          expires_at: Number(form.get('expires_at')),
          // Older Stripe API versions set it before payment: don't rely on it being null.
          payment_intent: `pi_test_${id.slice(8)}`,
          success_url: form.get('success_url'),
          metadata,
        };
        sessions.set(id, session);
        return Response.json(session);
      }
      const read = /^\/v1\/checkout\/sessions\/(cs_test_\d+)$/.exec(path);
      if (read && init.method === 'GET') {
        fake.gets += 1;
        const session = sessions.get(String(read[1]));
        if (!session) return Response.json({ error: {} }, { status: 404 });
        return Response.json({ ...session, livemode: fake.liveSession });
      }
      if (path === '/v1/refunds' && init.method === 'POST') {
        if (fake.refund === 'error') return Response.json({ error: {} }, { status: 500 });
        if (fake.busy > 0) {
          // Stripe while another request with the same idempotency key is in flight.
          fake.busy -= 1;
          return Response.json(
            { error: { type: 'idempotency_error', code: 'idempotency_key_in_use' } },
            { status: 409 },
          );
        }
        if (fake.refund !== 'succeeded')
          return Response.json({ id: 're_test', status: fake.refund });
        refunds.push({
          payment_intent: form.get('payment_intent'),
          key: init.headers['Idempotency-Key'] ?? null,
        });
        // Like Stripe's Refund object: no `livemode` field.
        return Response.json({ id: 're_test', status: 'succeeded' });
      }
      throw new Error(`unexpected Stripe call ${init.method} ${path}`);
    }
  );
  const pay = (/** @type {string} */ id) =>
    Object.assign(/** @type {any} */ (sessions.get(id)), {
      status: 'complete',
      payment_status: 'paid',
    });
  const check = (/** @type {string} */ who, /** @type {string} */ child) =>
    call(who, 'POST', '/api/cloud/family/consents/card-check', { child });
  const complete = (/** @type {string} */ who, /** @type {string} */ id) =>
    call(who, 'POST', '/api/cloud/family/consents/card-check/complete', { session_id: id });
  const kitConsent = async () =>
    member((await call('alex', 'GET', '/api/cloud/family')).body, 'Kit').guardian_consent;

  // No key, or a live key: nothing can be charged.
  assert.equal((await check('alex', kit)).status, 503, 'no Stripe key');
  env.STRIPE_SECRET_KEY = 'sk_live_synthetic';
  assert.equal((await check('alex', kit)).status, 503, 'a live key is refused');
  assert.equal((await kitConsent()).verification, 'unavailable');
  env.STRIPE_SECRET_KEY = 'sk_test_synthetic';
  env.STRIPE_WEBHOOK_SECRET = 'whsec_synthetic';
  assert.equal((await kitConsent()).verification, 'card_check');

  assert.equal((await check('alex', kit)).status, 409, 'nothing pending to verify');
  const requested = await consent('alex', kit, 'collection');
  assert.equal(requested.status, 202);
  assert.equal(requested.body.consent.verification, 'card_check');
  assert.equal((await check('blair', blairKit)).status, 403, 'only the guardian starts it');
  const checkStarted = await check('alex', kit);
  assert.equal(checkStarted.status, 201, JSON.stringify(checkStarted.body));
  const { id, url, amount, currency } = checkStarted.body.card_check;
  assert.deepEqual([amount, currency], [50, 'eur'], 'Kit lives in Germany: 0.50 EUR');
  assert.equal(url, `https://checkout.stripe.test/${id}`);
  assert.deepEqual(
    new Set(Object.keys(sessions.get(id).metadata)),
    new Set(['child', 'consents', 'guardian', 'kind']),
  );
  assert.equal(sessions.get(id).metadata.consents, requested.body.consent.consent_id);
  assert.match(
    sessions.get(id).success_url,
    /\/dashboard\/family\?card_check=\{CHECKOUT_SESSION_ID\}/,
  );

  // Not paid, someone else's, a live session, the wrong amount, a failed refund: nothing counts.
  assert.equal((await complete('alex', id)).status, 409, 'not paid yet');
  pay(id);
  assert.equal((await complete('blair', id)).status, 409, 'another adult can’t finish it');
  assert.equal((await complete('alex', 'cs_live_1')).status, 409, 'live sessions are refused');
  fake.liveSession = true;
  assert.equal((await complete('alex', id)).status, 503, 'Stripe says it is live');
  fake.liveSession = false;
  sessions.get(id).amount_total = 5000;
  assert.equal((await complete('alex', id)).status, 409, 'only the check amount counts');
  sessions.get(id).amount_total = 50;
  fake.refund = 'error';
  assert.equal((await complete('alex', id)).status, 503, 'no refund, no record');
  fake.refund = 'failed';
  assert.equal((await complete('alex', id)).status, 503, 'a failed refund, no record');
  fake.refund = 'succeeded';
  assert.equal(refunds.length, 0);
  assert.equal(collectionRow()?.status, 'pending');
  assert.equal((await kitConsent()).collection, false);

  // A webhook signed with another secret, or too old, is refused.
  const event = JSON.stringify({
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id } },
  });
  const signed = (
    /** @type {string} */ body,
    /** @type {number} */ t,
    secret = 'whsec_synthetic',
  ) =>
    stripeWebhook(
      new Request('https://cloud.test/api/cloud/stripe/webhook', {
        method: 'POST',
        body,
        headers: {
          'stripe-signature': `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`,
        },
      }),
      env,
    );
  const nowS = Math.floor(Date.now() / 1000);
  const gets = fake.gets;
  assert.equal((await signed(event, nowS, 'whsec_other')).status, 400, 'wrong secret');
  assert.equal((await signed(event, nowS - 3600)).status, 400, 'replayed');
  assert.equal(fake.gets, gets, 'an unsigned call doesn’t reach Stripe');

  // Kit's store-held consent gate (consent-gate.js) refuses until the card check verifies.
  const kitAccount = String(
    /** @type {any} */ (
      directoryDb
        .prepare("SELECT account_id FROM cloud_accounts WHERE subject='family-test-kid'")
        .get()
    ).account_id,
  );
  const kitGate = async () => env.CLOUD_STORES.getByName(kitAccount).consentGateRefuses(Date.now());
  assert.equal(await kitGate(), true, 'no consent yet: the gate copy refuses');
  // Paid: the webhook refunds and verifies; the guardian's return finds it done. The guardian's
  // return was refunding at the same moment: Stripe answers 409 until it finishes (isolation).
  fake.busy = 2;
  assert.equal((await signed(event, nowS)).status, 200);
  assert.equal(fake.busy, 0);
  assert.deepEqual(refunds, [
    { payment_intent: `pi_test_${id.slice(8)}`, key: `guardian-check-refund-${id}` },
  ]);
  const done = await complete('alex', id);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(await kitGate(), false, 'a verified consent to storing reaches the gate copy');
  assert.deepEqual(done.body.card_check, {
    status: 'verified',
    refunded: true,
    purposes: ['collection'],
  });
  assert.equal(refunds.at(-1)?.key, `guardian-check-refund-${id}`, 'the refund is idempotent');
  const row = /** @type {any} */ (collectionRow());
  assert.deepEqual(
    [row.status, row.method, row.evidence],
    ['verified', 'payment_transaction', `stripe_test:pi_test_${id.slice(8)}`],
    'only the result and a Stripe reference are kept',
  );
  const { required, collection, disclosure } = await kitConsent();
  assert.deepEqual(
    { required, collection, disclosure },
    {
      required: true,
      collection: true,
      disclosure: true,
    },
  );
  assert.equal((await consent('alex', kit, 'collection')).status, 409, 'already verified');
  delete env.STRIPE_SECRET_KEY;
  delete env.STRIPE_WEBHOOK_SECRET;
  globalThis.fetch = realFetch;
}

// ---------------------------------------------------------------- withdrawing consent

{
  /** @param {string} who @param {string} child @param {string} purpose @param {string} [client] */
  const withdraw = (who, child, purpose, client) =>
    call(who, 'POST', '/api/cloud/family/consents/withdraw', { child, purpose }, client);
  const kitSharing = async () =>
    (await call('alex', 'GET', `/api/cloud/shares?owner=${kit}`)).body.shares.length;
  assert.equal(await kitSharing(), 1, 'Kit shares with the family');
  assert.equal((await withdraw('blair', blairKit, 'disclosure')).status, 403, 'guardian only');
  assert.equal((await withdraw('blair', blairKit, 'collection')).status, 403, 'guardian only');
  assert.equal(
    (await withdraw('alex', kit, 'disclosure', 'some-agent')).status,
    403,
    'an agent hands off',
  );
  assert.equal((await withdraw('alex', kit, 'everything')).status, 400);
  assert.equal(await kitSharing(), 1, 'a refused withdrawal changes nothing');
  const out = await withdraw('alex', kit, 'disclosure');
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.deepEqual(out.body.withdrawn, { purpose: 'disclosure', consents: 1 });
  assert.equal(await kitSharing(), 0, 'withdrawing sharing stops every share at once');
  assert.deepEqual(
    [
      member(out.body, 'Kit').guardian_consent.collection,
      member(out.body, 'Kit').guardian_consent.disclosure,
    ],
    [true, false],
  );
  assert.equal(
    (await call('alex', 'PUT', `/api/cloud/shares?owner=${kit}`, kidShare)).status,
    403,
    'no new share without consent',
  );
  assert.equal((await withdraw('alex', kit, 'collection')).body.withdrawn.consents, 1);
  assert.equal(
    member((await call('kid', 'GET', '/api/cloud/family')).body, 'Kit').guardian_consent.collection,
    false,
    'uploads stop (ingest checks guardianConsentState)',
  );
  assert.deepEqual(
    member((await call('alex', 'GET', '/api/cloud/family')).body, 'Kit')
      .guardian_consent.records.filter((/** @type {any} */ r) => r.status === 'withdrawn')
      .map((/** @type {any} */ r) => r.purpose),
    ['collection', 'disclosure'],
    'newest first: collection was withdrawn last',
  );
  // Consent can be given again with the current notice.
  assert.equal((await consent('alex', kit, 'disclosure')).status, 202);
}

// ---------------------------------------------------------------- the age of digital consent arrives

// Time passes: Kit's birth month now puts them past the German age of 16.
directoryDb
  .prepare('UPDATE minor_ages SET birth_month=? WHERE country=?')
  .run(`${year - 17}-01`, 'DE');
state = (await call('alex', 'GET', '/api/cloud/family')).body;
assert.equal(member(state, 'Kit').under_consent_age, false);
assert.equal(member(state, 'Kit').storage_bytes, null, 'past the consent age, Kit’s use is Kit’s');
assert.equal(
  directoryDb.prepare('SELECT COUNT(*) AS n FROM minor_ages').get()?.n,
  0,
  'the birth month is dropped once it is no longer needed',
);
// Now the teen manages alone; the former guardian can't.
assert.equal((await call('alex', 'PUT', `/api/cloud/shares?owner=${kit}`, kidShare)).status, 403);
assert.equal((await call('alex', 'GET', `/api/cloud/contacts?owner=${kit}`)).status, 403);
assert.equal(
  (
    await call('kid', 'PUT', '/api/cloud/shares', {
      intent: {
        ...kidShare.intent,
        what: { type: 'some', categories: ['sleep', 'activity'], metric_ids: [] },
      },
    })
  ).status,
  200,
);

// ---------------------------------------------------------------- managed, but no consent needed

// Jun is 14 in Japan: under the product's age of digital consent there (16), so the guardian
// manages Jun's sharing, but no law requires a guardian's verified consent.
{
  const junInvite = (
    await call('alex', 'POST', '/api/cloud/family/invites', {
      role: 'child',
      birth_month: `${year - 14}-${String(new Date().getUTCMonth() + 1).padStart(2, '0')}`,
      country: 'JP',
    })
  ).body.invite;
  await call('jun', 'POST', `/api/cloud/invites/${tokenOf(junInvite.link)}/accept`, {
    confirm_role: 'child',
  });
  const jun = member((await call('alex', 'GET', '/api/cloud/family')).body, 'Jun');
  assert.equal(jun.under_consent_age, true);
  assert.deepEqual(jun.guardian_consent, {
    required: false,
    collection: true,
    disclosure: true,
    records: [],
    verification: 'unavailable',
  });
  assert.equal(
    (await call('alex', 'PUT', `/api/cloud/shares?owner=${jun.id}`, kidShare)).status,
    200,
  );
  assert.equal(
    (
      await call('jun', 'PUT', '/api/cloud/shares', {
        intent: {
          ...kidShare.intent,
          what: { type: 'some', categories: ['sleep', 'activity'], metric_ids: [] },
        },
      })
    ).status,
    403,
    'managed',
  );
  assert.equal(
    (
      await call('alex', 'POST', '/api/cloud/family/consents', {
        child: jun.id,
        purpose: 'collection',
        notice_version: noticeVersion,
      })
    ).status,
    409,
  );
  await call('alex', 'DELETE', `/api/cloud/family/members/${jun.id}`);
}

// ---------------------------------------------------------------- leaving and removal

// Blair shares with the family, then leaves: Blair's family share ends, person shares stay.
await call('blair', 'PUT', '/api/cloud/shares', kidShare);
assert.equal((await call('blair', 'GET', '/api/cloud/shares')).body.shares.length, 1);
assert.equal((await call('blair', 'POST', '/api/cloud/family/leave', {})).status, 400);
assert.equal(
  (await call('blair', 'POST', '/api/cloud/family/leave', { confirm: 'leave' })).status,
  200,
);
assert.equal((await call('blair', 'GET', '/api/cloud/family')).body.family, null);
assert.equal((await call('blair', 'GET', '/api/cloud/shares')).body.shares.length, 0);
// The organizer can't leave while others remain; a guardian with wards can't be removed.
assert.equal(
  (await call('alex', 'POST', '/api/cloud/family/leave', { confirm: 'leave' })).status,
  409,
);
// A new child, removed by the guardian.
const tayInvite = (
  await call('alex', 'POST', '/api/cloud/family/invites', {
    role: 'child',
    birth_month: tenYearOld,
    country: 'US',
  })
).body.invite;
await call('teen', 'POST', `/api/cloud/invites/${tokenOf(tayInvite.link)}/accept`, {
  confirm_role: 'child',
});
state = (await call('alex', 'GET', '/api/cloud/family')).body;
const tay = member(state, 'Tay');
assert.equal(tay.under_consent_age, true);
assert.equal(
  (await call('teen', 'POST', '/api/cloud/family/leave', { confirm: 'leave' })).status,
  403,
  'a child under the consent age is removed by their guardian',
);
state = (await call('alex', 'DELETE', `/api/cloud/family/members/${tay.id}`)).body;
assert.equal(member(state, 'Tay'), undefined);
// Removing a child doesn't end what we know: Tay still needs a guardian's consent, and with no
// guardian there is none (ingest refuses uploads; sharing is refused).
{
  const { guardianConsentState } = await workerModule('../worker/cloud/guardian-consent.js');
  const tayAccount = String(
    directoryDb.prepare("SELECT account_id FROM cloud_profiles WHERE name='Tay'").get()?.account_id,
  );
  assert.deepEqual(await guardianConsentState(env.DIRECTORY, tayAccount, Date.now()), {
    required: true,
    collection: false,
    disclosure: false,
  });
  // Out of the family, Tay is still a child for sharing (isolation #72): not an adult on their own.
  const { readDirectory } = await workerModule('../worker/cloud/sharing-store.js');
  assert.equal(
    (await readDirectory(env.DIRECTORY, tayAccount, [])).get(tayAccount)?.consentAgeReached,
    false,
  );
  const personShare = {
    intent: { ...kidShare.intent, audience: { type: 'person', person: 'x'.repeat(22) } },
  };
  for (const [method, path, body] of /** @type {Array<[string, string, unknown]>} */ ([
    ['POST', '/api/cloud/shares/invites', { intent: personShare.intent }],
  ]))
    assert.equal(
      // oxlint-disable-next-line eslint/no-await-in-loop -- ordered checks
      (await call('teen', method, path, body)).status,
      403,
      `a removed child can't widen alone: ${method} ${path}`,
    );
  // Nor does anyone outside a family reach them: no family is not the same family.
  const strangers = await call('loner', 'POST', '/api/cloud/shares/invites', {
    intent: kidShare.intent,
  });
  const strangerLink = String(strangers.body.invite.link).split('#')[1];
  assert.equal(
    (await call('teen', 'POST', `/api/cloud/invites/${strangerLink}/accept`)).status,
    403,
    'a stranger can’t share with a child outside any family',
  );
}
// Agents read the family and are handed off for every change.
for (const [method, path, body] of /** @type {Array<[string, string, unknown]>} */ ([
  ['POST', '/api/cloud/family/invites', { role: 'member' }],
  ['POST', '/api/cloud/family/leave', { confirm: 'leave' }],
  ['DELETE', `/api/cloud/family/members/${kit}`, undefined],
  [
    'POST',
    '/api/cloud/family/consents',
    { child: kit, purpose: 'collection', notice_version: noticeVersion },
  ],
])) {
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered checks
  const refused = await call('alex', method, path, body, 'claude-ai');
  assert.equal(refused.body.manage_url, 'https://cloud.test/dashboard/family');
}
// Organizer removes the last member, then leaves: the family is gone.
await call('alex', 'DELETE', `/api/cloud/family/members/${kit}`);
assert.equal(
  (await call('alex', 'POST', '/api/cloud/family/leave', { confirm: 'leave' })).status,
  200,
);
assert.equal((await call('alex', 'GET', '/api/cloud/family')).body.family, null);

// Two people accept one family invite at the same moment: only one joins (isolation #72).
await call('alex', 'POST', '/api/cloud/family', { name: 'Race' });
{
  const raced = (await call('alex', 'POST', '/api/cloud/family/invites', { role: 'member' })).body
    .invite;
  const answers = await Promise.all(
    ['outsider', 'jun'].map((who) =>
      call(who, 'POST', `/api/cloud/invites/${tokenOf(raced.link)}/accept`),
    ),
  );
  assert.equal(answers.filter((a) => a.status === 200).length, 1, JSON.stringify(answers));
  assert.equal((await call('alex', 'GET', '/api/cloud/family')).body.family.members.length, 2);
}

console.log(
  'family: consent ages, create, invites, children, guardians, consent, card check, coming of age, leaving and removal passed',
);
