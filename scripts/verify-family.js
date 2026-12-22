// Families (docs/cloud/sharing-api.md, step 2) on the real CloudStore: create, invites, join as a
// member or as a child, guardians and consent, the age of digital consent, leaving and removal.
// Synthetic people only; birth months are relative to today so the checks never age.
import assert from 'node:assert/strict';
import { consentAge, consentAgeFrom, consentAgeReached } from '../core/consent-age.js';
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
// The child can't widen; the guardian can't either until consent is recorded.
assert.equal((await call('kid', 'PUT', '/api/cloud/shares', kidShare)).status, 403);
const beforeConsent = await call('alex', 'PUT', `/api/cloud/shares?owner=${kit}`, kidShare);
assert.equal(beforeConsent.status, 403);
assert.match(beforeConsent.body.message, /consent/);
assert.equal(
  (
    await call('blair', 'POST', '/api/cloud/family/consents', {
      child: kit,
      method: 'x',
      notice_version: 'v1',
    })
  ).status,
  404,
  'handles are per viewer: Blair has another handle for Kit',
);
const blairKit = member((await call('blair', 'GET', '/api/cloud/family')).body, 'Kit').id;
assert.equal(
  (
    await call('blair', 'POST', '/api/cloud/family/consents', {
      child: blairKit,
      method: 'x',
      notice_version: 'v1',
    })
  ).status,
  403,
  'only the guardian records consent',
);
assert.equal(
  (
    await call('alex', 'POST', '/api/cloud/family/consents', {
      child: kit,
      method: 'synthetic-test',
      notice_version: 'v1',
    })
  ).status,
  200,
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
assert.equal(
  directoryDb.prepare('SELECT COUNT(*) AS n FROM minor_ages').get()?.n,
  0,
  'a removed child’s birth month goes with them',
);
// Agents read the family and are handed off for every change.
for (const [method, path, body] of /** @type {Array<[string, string, unknown]>} */ ([
  ['POST', '/api/cloud/family/invites', { role: 'member' }],
  ['POST', '/api/cloud/family/leave', { confirm: 'leave' }],
  ['DELETE', `/api/cloud/family/members/${kit}`, undefined],
  ['POST', '/api/cloud/family/consents', { child: kit, method: 'x', notice_version: 'v1' }],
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
