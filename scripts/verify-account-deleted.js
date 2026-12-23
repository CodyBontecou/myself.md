// Account deletion, the sharing side (worker/cloud/sharing-account.js), through ingest's real
// deleteCloudAccount on the synthetic world: shares to and from the account, its family
// (organizer hand-over, then the family ending), its children and their consents. Synthetic only.
import assert from 'node:assert/strict';
import {
  connect,
  directoryDb,
  env,
  healthDay,
  manifestOf,
  storeOf,
  upload,
  workerModule,
} from './cloud-world.js';

const { cloudSharingRequest } = await workerModule('../worker/cloud/sharing-routes.js');
const { deleteCloudAccount, regionOf, storeIn } = await workerModule('../worker/cloud/accounts.js');
const { sharingAccountDeleted } = await workerModule('../worker/cloud/sharing-account.js');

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
/** @param {string} sql @param {...(string|number|null)} values */
const rows = (sql, ...values) =>
  /** @type {any[]} */ (directoryDb.prepare(sql).all(...values)).map((row) =>
    Object.assign({}, row),
  );
const intent = {
  what: { type: 'some', categories: ['sleep'], metric_ids: [] },
  sensitive: [],
  from: null,
  until: null,
  detail: 'summary',
  bulk_download: false,
};
/** @param {string} viewer @param {string} name */
const handleOf = async (viewer, name) =>
  (await call(viewer, 'GET', '/api/cloud/contacts')).body.people.find(
    (/** @type {any} */ p) => p.name === name,
  ).id;

for (const [account, name] of /** @type {Array<[string, string]>} */ ([
  ['parent_a', 'Jordan'],
  ['parent_b', 'Riley'],
  ['teen_c', 'Sam'],
  ['child_d', 'Kit'],
]))
  // oxlint-disable-next-line no-await-in-loop -- ordered setup
  assert.equal((await call(account, 'PUT', '/api/cloud/profile', { name })).status, 200);

// ---------------------------------------------------------------- before

// Something to share: one fictional day each for Jordan, Riley and Kit (Sam has none).
for (const account of ['parent_a', 'parent_b', 'child_d']) {
  // oxlint-disable-next-line no-await-in-loop -- ordered setup
  const credential = await connect(account, 'health_md');
  // oxlint-disable-next-line no-await-in-loop -- ordered setup
  await upload(
    credential,
    manifestOf(healthDay('2026-03-15'), '2026-03-15'),
    healthDay('2026-03-15'),
  );
}

// Riley shares with Jordan and with the family; Jordan shares with Riley, who hides it; Jordan
// has an open share invite. Kit (10, US) shares with the family under Jordan's verified consent.
const share = (/** @type {string} */ who, /** @type {any} */ audience, owner = '') =>
  call(who, 'PUT', `/api/cloud/shares${owner ? `?owner=${owner}` : ''}`, {
    intent: { ...intent, audience },
  });
assert.equal(
  (await share('parent_b', { type: 'person', person: await handleOf('parent_b', 'Jordan') }))
    .status,
  200,
);
assert.equal((await share('parent_b', { type: 'family' })).status, 200);
assert.equal(
  (await share('parent_a', { type: 'person', person: await handleOf('parent_a', 'Riley') })).status,
  200,
);
assert.equal(
  (
    await call(
      'parent_b',
      'PUT',
      `/api/cloud/shared-with-me/${await handleOf('parent_b', 'Jordan')}/hidden`,
      { hidden: true },
    )
  ).status,
  200,
);
assert.equal((await call('parent_a', 'POST', '/api/cloud/shares/invites', { intent })).status, 200);
directoryDb
  .prepare('INSERT INTO minor_ages VALUES(?,?,?)')
  .run('child_d', `${new Date().getUTCFullYear() - 10}-01`, 'US');
directoryDb
  .prepare(
    "INSERT INTO guardian_consents VALUES('k1','child_d','parent_a','disclosure','v','verified','payment_transaction','synthetic-ref',0,0)",
  )
  .run();
const kit = (await call('parent_a', 'GET', '/api/cloud/family')).body.family.members.find(
  (/** @type {any} */ m) => m.name === 'Kit',
).id;
assert.equal((await share('parent_a', { type: 'family' }, kit)).status, 200);
assert.ok(rows("SELECT 1 FROM share_edges WHERE owner='child_d'").length > 0);
assert.ok(rows("SELECT 1 FROM invite_routes WHERE owner='parent_a'").length > 0);
assert.ok(
  rows("SELECT 1 FROM share_edges WHERE owner='parent_b' AND audience_id='parent_a'").length > 0,
);
// Sam, with nothing stored yet, shares with Riley: a share without an edge.
assert.equal(
  (await share('teen_c', { type: 'person', person: await handleOf('teen_c', 'Riley') })).status,
  200,
);
assert.deepEqual(rows("SELECT 1 FROM share_edges WHERE owner='teen_c'"), []);

// ---------------------------------------------------------------- Jordan deletes their account

const deleteAccount = (/** @type {string} */ account) =>
  deleteCloudAccount(env, `subject-${account}`, Date.now());
assert.equal(await deleteAccount('parent_a'), true);
assert.deepEqual(
  rows("SELECT owner FROM share_edges WHERE owner='parent_a' OR audience_id='parent_a'"),
  [],
);
assert.deepEqual(rows("SELECT 1 FROM invite_routes WHERE owner='parent_a'"), []);
assert.deepEqual(
  rows("SELECT 1 FROM shared_hidden WHERE owner='parent_a' OR viewer='parent_a'"),
  [],
);
assert.deepEqual(rows("SELECT 1 FROM family_members WHERE account_id='parent_a'"), []);
assert.deepEqual(rows("SELECT 1 FROM cloud_accounts WHERE account_id='parent_a'"), []);
{
  // Riley's share to Jordan ends in Riley's own store at once (not only when next read).
  assert.deepEqual(
    /** @type {any} */ (storeOf('parent_b')).sql
      .exec('SELECT audience_key FROM sharing_shares')
      .toArray()
      .map((/** @type {any} */ r) => String(r.audience_key).split(':')[0]),
    ['family'],
  );
  // Riley's share to Jordan ends in Riley's own store; the family share stays.
  const left = (await call('parent_b', 'GET', '/api/cloud/shares')).body.shares;
  assert.deepEqual(
    left.map((/** @type {any} */ s) => s.audience.type),
    ['family'],
  );
}
// The family passes to the earliest-joined member past the age of digital consent.
assert.deepEqual(rows("SELECT organizer FROM families WHERE family_id='fam1'"), [
  { organizer: 'parent_b' },
]);
assert.deepEqual(rows("SELECT role FROM family_members WHERE account_id='parent_b'"), [
  { role: 'organizer' },
]);
// Jordan's children: no guardian, no consent; Kit's sharing stops; Kit's age stays.
assert.deepEqual(
  rows(
    "SELECT account_id, guardian FROM family_members WHERE account_id IN ('teen_c','child_d') ORDER BY account_id",
  ),
  [
    { account_id: 'child_d', guardian: null },
    { account_id: 'teen_c', guardian: null },
  ],
);
assert.deepEqual(rows("SELECT 1 FROM guardian_consents WHERE child='child_d'"), []);
assert.deepEqual(rows("SELECT 1 FROM share_edges WHERE owner='child_d'"), []);
assert.equal(rows("SELECT 1 FROM minor_ages WHERE account_id='child_d'").length, 1);
// Safe to repeat: the hook again, and the deletion again (now nothing to find).
await sharingAccountDeleted(env, 'parent_a', Date.now(), { regionOf, storeIn });
assert.equal(await deleteAccount('parent_a'), false);

// ---------------------------------------------------------------- the family ends with its last adult

assert.equal(await deleteAccount('parent_b'), true);
assert.deepEqual(rows("SELECT organizer FROM families WHERE family_id='fam1'"), [
  { organizer: 'teen_c' },
]);
// Sam's share to Riley had no edge to find; it is dropped when Sam's sharing is next read.
assert.deepEqual((await call('teen_c', 'GET', '/api/cloud/shares')).body.shares, []);
assert.deepEqual(
  rows("SELECT 1 FROM share_edges WHERE owner='parent_b' OR audience_id='parent_b'"),
  [],
);
// Kit's own deletion starts at the same moment (isolation #72): Kit's store is already wiped when
// Sam's deletion reaches it, and Sam's deletion still completes.
await /** @type {any} */ (storeOf('child_d')).destroyAccount('child_d', 'us', Date.now());
assert.equal(await deleteAccount('teen_c'), true);
// Only Kit, a child, is left: the family ends and Kit leaves it.
assert.deepEqual(rows("SELECT 1 FROM families WHERE family_id='fam1'"), []);
assert.deepEqual(rows("SELECT 1 FROM family_names WHERE family_id='fam1'"), []);
assert.deepEqual(rows("SELECT 1 FROM family_members WHERE family_id='fam1'"), []);
assert.equal(rows("SELECT 1 FROM minor_ages WHERE account_id='child_d'").length, 1);
// A child's own deletion removes their age and consents too.
assert.equal(await deleteAccount('child_d'), true);
assert.deepEqual(rows("SELECT 1 FROM minor_ages WHERE account_id='child_d'"), []);
// A store the deletion reached for another owner still answers normally.
assert.ok(storeOf('friend_e'));

console.log(
  'account deletion: shares to and from, hidden views, invites, organizer hand-over, children and consents, the family ending, retries passed',
);
