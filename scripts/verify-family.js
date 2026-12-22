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
assert.ok(memberInvite.link.startsWith('https://cloud.test/cloud/invite#'));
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
});
const blairKit = member((await call('blair', 'GET', '/api/cloud/family')).body, 'Kit').id;
assert.equal(
  member((await call('blair', 'GET', '/api/cloud/family')).body, 'Kit').guardian_consent,
  null,
  'only the child and their guardian see consent',
);
/** @param {string} who @param {string} child @param {string} purpose */
const consent = (who, child, purpose) =>
  call(who, 'POST', '/api/cloud/family/consents', { child, purpose, notice_version: 'v1' });
assert.equal((await consent('blair', kit, 'disclosure')).status, 404, 'handles are per viewer');
assert.equal((await consent('blair', blairKit, 'disclosure')).status, 403, 'guardian only');
assert.equal(
  (
    await call('alex', 'POST', '/api/cloud/family/consents', {
      child: kit,
      purpose: 'disclosure',
      method: 'payment_transaction',
      notice_version: 'v1',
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
    ['disclosure', 'verified', 'payment_transaction', 'v1'],
  );
  assert.ok(record.verified && record.requested);
}
assert.deepEqual(
  member((await call('kid', 'GET', '/api/cloud/family')).body, 'Kit').guardian_consent,
  { required: true, collection: false, disclosure: true },
  'the child sees it too',
);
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

// ---------------------------------------------------------------- the age of digital consent arrives

// Time passes: Kit's birth month now puts them past the German age of 16.
directoryDb
  .prepare('UPDATE minor_ages SET birth_month=? WHERE country=?')
  .run(`${year - 17}-01`, 'DE');
state = (await call('alex', 'GET', '/api/cloud/family')).body;
assert.equal(member(state, 'Kit').under_consent_age, false);
assert.equal(
  directoryDb.prepare('SELECT COUNT(*) AS n FROM minor_ages').get()?.n,
  0,
  'the birth month is dropped once it is no longer needed',
);
// Now the teen manages alone; the former guardian can't.
assert.equal((await call('alex', 'PUT', `/api/cloud/shares?owner=${kit}`, kidShare)).status, 403);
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
        notice_version: 'v1',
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
}
// Agents read the family and are handed off for every change.
for (const [method, path, body] of /** @type {Array<[string, string, unknown]>} */ ([
  ['POST', '/api/cloud/family/invites', { role: 'member' }],
  ['POST', '/api/cloud/family/leave', { confirm: 'leave' }],
  ['DELETE', `/api/cloud/family/members/${kit}`, undefined],
  [
    'POST',
    '/api/cloud/family/consents',
    { child: kit, purpose: 'collection', notice_version: 'v1' },
  ],
])) {
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered checks
  const refused = await call('alex', method, path, body, 'claude-ai');
  assert.equal(refused.body.manage_url, 'https://cloud.test/cloud/family');
}
// Organizer removes the last member, then leaves: the family is gone.
await call('alex', 'DELETE', `/api/cloud/family/members/${kit}`);
assert.equal(
  (await call('alex', 'POST', '/api/cloud/family/leave', { confirm: 'leave' })).status,
  200,
);
assert.equal((await call('alex', 'GET', '/api/cloud/family')).body.family, null);

console.log(
  'family: consent ages, create, invites, children, guardians, consent, coming of age, leaving and removal passed',
);
