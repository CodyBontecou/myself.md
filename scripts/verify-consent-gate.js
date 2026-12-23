// The store-held consent gate (worker/cloud/consent-gate.js; docs/cloud/eu-directory-plan.md,
// step 2): uploads judge a child's guardian consent to storing from the child's own store, with
// one directory query, and every way of getting it wrong refuses. Synthetic accounts only.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import {
  connect,
  directoryDb,
  env,
  healthDay,
  manifestOf,
  people,
  storeOf,
  workerModule,
} from './cloud-world.js';

const { cloudSharingRequest } = await workerModule('../worker/cloud/sharing-routes.js');
const { cloudAppRequest } = await workerModule('../worker/cloud/routes.js');
const { regionOf, storeIn } = await workerModule('../worker/cloud/accounts.js');
const { refreshGates } = await workerModule('../worker/cloud/consent-gate.js');
const { sharingAccountDeleted } = await workerModule('../worker/cloud/sharing-account.js');
const { sharingTablesForDelete, sharingTablesForExport } = await workerModule(
  '../worker/cloud/sharing-schema.js',
);

// Accounts of this check only, outside the shared world's families.
for (const [account, region] of /** @type {Array<[string, 'us'|'eu']>} */ ([
  ['gate_parent', 'us'],
  ['gate_kid', 'eu'],
  ['gate_kid2', 'us'],
  ['gate_adult', 'us'],
  ['gate_parent2', 'us'],
  ['gate_kid3', 'us'],
])) {
  people[/** @type {keyof typeof people} */ (account)] = [null, null, 1, region];
  directoryDb
    .prepare('INSERT INTO cloud_accounts VALUES(?,?,?,0)')
    .run(account, `subject-${account}`, region);
}

/** @param {string} account @param {string} method @param {string} path @param {unknown} [body] */
async function call(account, method, path, body) {
  const response = await cloudSharingRequest(
    new Request(`https://cloud.test${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
    }),
    env,
    { subject: `subject-${account}`, client: 'myselfmd-dashboard', country: 'US' },
  );
  assert.ok(response);
  const text = await response.text();
  return { status: response.status, body: /** @type {any} */ (text ? JSON.parse(text) : null) };
}
/** An upload through the real route; the answer, not an assertion. @param {string} credential */
async function tryUpload(credential, date = '2026-03-15') {
  const bytes = healthDay(date);
  const line = new TextEncoder().encode(`${JSON.stringify(manifestOf(bytes, date))}\n`);
  const response = await cloudAppRequest(
    new Request('http://cloud.test/v1/ingest', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credential}`,
        'Content-Type': 'application/x-healthmd-agent-data-ingest',
      },
      body: Buffer.concat([line, bytes]),
    }),
    env,
  );
  const value = /** @type {any} */ (await response?.json());
  return value.outcome === 'accepted' ? 'accepted' : String(value.reason ?? value.error);
}
/** @param {string} account */
const marked = (account) =>
  Boolean(directoryDb.prepare('SELECT 1 FROM consent_gates WHERE account_id=?').get(account));
/** @param {string} account */
const copyRefuses = (account) => storeOf(account).consentGateRefuses(Date.now());
/** Directory queries while `action` runs. @param {() => Promise<unknown>} action */
async function directoryQueries(action) {
  const prepare = env.DIRECTORY.prepare;
  let count = 0;
  env.DIRECTORY.prepare = (/** @type {string} */ query) => {
    count += 1;
    return prepare(query);
  };
  try {
    await action();
  } finally {
    env.DIRECTORY.prepare = prepare;
  }
  return count;
}
const year = new Date().getUTCFullYear();
const childInvite = async () =>
  (
    await call('gate_parent', 'POST', '/api/cloud/family/invites', {
      role: 'child',
      birth_month: `${year - 10}-01`,
      country: 'DE',
    })
  ).body.invite.link.split('#')[1];

// ---------------------------------------------------------------- markers and copies

for (const [account, name] of /** @type {Array<[string, string]>} */ ([
  ['gate_parent', 'Robin'],
  ['gate_kid', 'Ari'],
  ['gate_kid2', 'Noa'],
  ['gate_adult', 'Pat'],
  ['gate_parent2', 'Lou'],
  ['gate_kid3', 'Mo'],
]))
  // oxlint-disable-next-line no-await-in-loop -- ordered setup
  assert.equal((await call(account, 'PUT', '/api/cloud/profile', { name })).status, 200);

assert.equal(
  (await call('gate_parent', 'POST', '/api/cloud/family', { name: 'Gate' })).status,
  200,
);
assert.ok(marked('gate_parent'), 'every family member gets a marker, the organizer too');
assert.equal(copyRefuses('gate_parent'), false, 'an adult’s copy never refuses');

const adultInvite = (
  await call('gate_parent', 'POST', '/api/cloud/family/invites', { role: 'member' })
).body.invite.link.split('#')[1];
assert.equal(
  (await call('gate_adult', 'POST', `/api/cloud/invites/${adultInvite}/accept`)).status,
  200,
);
assert.ok(marked('gate_adult'), 'an adult member is marked as well: a marker reveals no child');
assert.equal(copyRefuses('gate_adult'), false);

const kidInvite = await childInvite();
assert.equal(
  (
    await call('gate_kid', 'POST', `/api/cloud/invites/${kidInvite}/accept`, {
      confirm_role: 'child',
    })
  ).status,
  200,
);
assert.ok(marked('gate_kid'));
assert.equal(copyRefuses('gate_kid'), true, 'a 10-year-old in Germany needs consent');
const kidCopy = storeOf('gate_kid').sql.exec('SELECT * FROM sharing_consent_gate').toArray()[0];
assert.deepEqual(
  new Set(Object.keys(kidCopy)),
  new Set(['collection', 'id', 'required_until', 'updated']),
  'the copy holds no birth month or country',
);
assert.ok(!sharingTablesForExport.includes('sharing_consent_gate'), 'not exported');
assert.ok(!sharingTablesForDelete.includes('sharing_consent_gate'), 'kept when data is deleted');

// ---------------------------------------------------------------- uploads, and what they cost

const kidCredential = await connect('gate_kid', 'health_md');
const adultCredential = await connect('gate_adult', 'health_md');
let outcome = '';
const gatedQueries = await directoryQueries(async () => {
  outcome = await tryUpload(kidCredential);
});
assert.equal(outcome, 'guardian_consent_required');
assert.equal(gatedQueries, 1, 'a gated upload asks the directory once (routing only)');
assert.equal(await tryUpload(adultCredential), 'accepted');

// The old path (a recorded age, no marker) still refuses, and costs more queries.
directoryDb.prepare('DELETE FROM consent_gates WHERE account_id=?').run('gate_kid');
const legacyQueries = await directoryQueries(async () => {
  outcome = await tryUpload(kidCredential);
});
assert.equal(outcome, 'guardian_consent_required');
assert.ok(legacyQueries > gatedQueries, `${legacyQueries} > ${gatedQueries}`);
console.log(
  `consent gate: directory queries per refused child upload ${legacyQueries} → ${gatedQueries}`,
);
directoryDb.prepare('INSERT INTO consent_gates VALUES(?)').run('gate_kid');

// ---------------------------------------------------------------- fail closed

// A verified consent in the directory, but a marker without a copy: refused.
directoryDb
  .prepare(
    "INSERT INTO guardian_consents VALUES('gate-c1',?,?,'collection','v','verified','signed_form','fixture',0,0)",
  )
  .run('gate_kid', 'gate_parent');
storeOf('gate_kid').sql.exec('DELETE FROM sharing_consent_gate');
assert.equal(copyRefuses('gate_kid'), true);
assert.equal(await tryUpload(kidCredential), 'guardian_consent_required', 'no copy refuses');
// The copy loosens only from the directory, after its commit.
await refreshGates(env, { regionOf, storeIn }, ['gate_kid'], Date.now());
assert.equal(await tryUpload(kidCredential), 'accepted', 'a verified consent counts');

// Withdrawing consent to storing reaches the copy first.
const kidHandle = (await call('gate_parent', 'GET', '/api/cloud/contacts')).body.people.find(
  (/** @type {any} */ p) => p.name === 'Ari',
).id;
const kidStore = storeOf('gate_kid');
const realSet = kidStore.setConsentGate;
kidStore.setConsentGate = () => {
  throw new Error('copy write failed');
};
await assert.rejects(
  call('gate_parent', 'POST', '/api/cloud/family/consents/withdraw', {
    child: kidHandle,
    purpose: 'collection',
  }),
  /copy write failed/,
);
kidStore.setConsentGate = realSet;
assert.equal(
  directoryDb.prepare("SELECT status FROM guardian_consents WHERE consent_id='gate-c1'").get()
    ?.status,
  'verified',
  'a failed copy write stops the withdrawal before the directory changes',
);
const withdrawn = await call('gate_parent', 'POST', '/api/cloud/family/consents/withdraw', {
  child: kidHandle,
  purpose: 'collection',
});
assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body));
assert.equal(await tryUpload(kidCredential, '2026-03-16'), 'guardian_consent_required');

// A child whose copy can't be written doesn't join: the directory never says "child" without it.
const kid2Invite = await childInvite();
const kid2Store = storeOf('gate_kid2');
kid2Store.setConsentGate = () => {
  throw new Error('copy write failed');
};
await assert.rejects(
  call('gate_kid2', 'POST', `/api/cloud/invites/${kid2Invite}/accept`, { confirm_role: 'child' }),
  /copy write failed/,
);
delete kid2Store.setConsentGate;
assert.equal(
  directoryDb.prepare('SELECT 1 FROM family_members WHERE account_id=?').get('gate_kid2'),
  undefined,
);
assert.equal(
  directoryDb.prepare('SELECT 1 FROM minor_ages WHERE account_id=?').get('gate_kid2'),
  undefined,
);

// ---------------------------------------------------------------- the guardian's account goes

directoryDb
  .prepare(
    "INSERT INTO guardian_consents VALUES('gate-c2',?,?,'collection','v','verified','signed_form','fixture',0,0)",
  )
  .run('gate_kid', 'gate_parent');
await refreshGates(env, { regionOf, storeIn }, ['gate_kid'], Date.now());
assert.equal(copyRefuses('gate_kid'), false);
await sharingAccountDeleted(env, 'gate_parent', Date.now(), { regionOf, storeIn });
assert.equal(copyRefuses('gate_kid'), true, 'no guardian, no consent');
assert.equal(marked('gate_parent'), false, 'the deleted account’s marker goes');
assert.equal(await tryUpload(kidCredential, '2026-03-17'), 'guardian_consent_required');

// ---------------------------------------------------------------- a child removed from the family

assert.equal(
  (await call('gate_parent2', 'POST', '/api/cloud/family', { name: 'Gate 2' })).status,
  200,
);
const kid3Invite = (
  await call('gate_parent2', 'POST', '/api/cloud/family/invites', {
    role: 'child',
    birth_month: `${year - 10}-01`,
    country: 'US',
  })
).body.invite.link.split('#')[1];
assert.equal(
  (
    await call('gate_kid3', 'POST', `/api/cloud/invites/${kid3Invite}/accept`, {
      confirm_role: 'child',
    })
  ).status,
  200,
);
directoryDb
  .prepare(
    "INSERT INTO guardian_consents VALUES('gate-c3',?,?,'collection','v','verified','signed_form','fixture',0,0)",
  )
  .run('gate_kid3', 'gate_parent2');
await refreshGates(env, { regionOf, storeIn }, ['gate_kid3'], Date.now());
assert.equal(copyRefuses('gate_kid3'), false);
const kid3Handle = (await call('gate_parent2', 'GET', '/api/cloud/contacts')).body.people.find(
  (/** @type {any} */ p) => p.name === 'Mo',
).id;
assert.equal(
  (await call('gate_parent2', 'DELETE', `/api/cloud/family/members/${kid3Handle}`)).status,
  200,
);
assert.equal(copyRefuses('gate_kid3'), true, 'removed from the family: no guardian, no consent');

console.log(
  'consent gate: markers, copies without birth month, uploads, fail closed, withdrawal, joining, removal and guardian deletion passed',
);
