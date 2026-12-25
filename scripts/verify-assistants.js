// Connected assistants and the month's agent use (worker/cloud/assistants.js), on the real identity
// schema with rows written by the auth library itself. Synthetic people and clients only.
import assert from 'node:assert/strict';
import { createIdentity } from '../server/identity.js';
import { d1Of, directoryDb, env, storeOf, turnOnAgent, workerModule } from './cloud-world.js';
import { identityDatabases } from './identity-fixture.js';

const { cloudAssistantsRequest, registerCloudAssistantTools } = await workerModule(
  '../worker/cloud/assistants.js',
);
const { db: identity, people, split } = identityDatabases();
env.IDENTITY = d1Of(identity);
if (split.people) /** @type {any} */ (env).IDENTITY_EU = d1Of(people);
env.ACCOUNT_NAMESPACE = 'https://cloud.test/realm';
const subjectOf = (/** @type {string} */ account) => `${env.ACCOUNT_NAMESPACE}|user-${account}`;
const auth = createIdentity(identity, {
  ...split,
  issuer: 'http://127.0.0.1:1/auth/realms/myselfmd',
  secret: 'x'.repeat(64),
  resource: 'http://127.0.0.1:1/mcp',
  resources: ['http://127.0.0.1:1/mcp'],
  googleId: 'fixture',
  googleSecret: 'fixture',
  githubId: 'fixture',
  githubSecret: 'fixture',
  appleId: 'fixture',
  appleSecret: 'fixture',
  reviewerEnabled: false,
});
const { adapter } = await auth.$context;
/** @param {string} model @param {Record<string, unknown>} data */
const create = (model, data) => adapter.create({ model, data, forceAllowId: true });
const day = (/** @type {number} */ date) => new Date(Date.UTC(2026, 11, date));

for (const account of ['parent_a', 'parent_b', 'child_d', 'friend_e']) {
  directoryDb
    .prepare('UPDATE cloud_accounts SET subject=? WHERE account_id=?')
    .run(subjectOf(account), account);
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered setup
  await create('user', {
    id: `user-${account}`,
    name: 'Synthetic',
    email: `${account}@example.test`,
    emailVerified: true,
    createdAt: day(1),
    updatedAt: day(1),
  });
}
for (const [clientId, name] of [
  ['client-one', 'Assistant One'],
  ['client-two', `  Odd\u202e\nname ${'x'.repeat(200)}`],
  ['client-off', 'Switched off'],
  ['healthmd-phone', 'Health.md'],
])
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered setup
  await create('oauthClient', {
    clientId,
    name,
    disabled: clientId === 'client-off',
    redirectUris: ['https://client.test/callback'],
    createdAt: day(1),
    updatedAt: day(1),
  });
/** @param {string} account @param {string} clientId @param {Date} at */
const allow = (account, clientId, at) =>
  create('oauthConsent', {
    clientId,
    userId: `user-${account}`,
    scopes: ['myselfmd'],
    createdAt: at,
    updatedAt: at,
  });
await allow('parent_a', 'client-one', day(2));
await allow('parent_a', 'client-two', day(5));
await allow('parent_a', 'client-off', day(5));
await allow('parent_a', 'healthmd-phone', day(5));
await allow('parent_b', 'client-two', day(3));
await allow('child_d', 'client-one', day(4));
await allow('friend_e', 'client-one', day(4));
for (const [account, at] of /** @type {[string, Date][]} */ ([
  ['parent_a', day(8)],
  ['parent_a', day(9)],
  ['parent_b', day(20)],
]))
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered setup
  await create('oauthRefreshToken', {
    token: `token-${account}-${at.getTime()}`,
    clientId: 'client-one',
    userId: `user-${account}`,
    scopes: ['myselfmd'],
    expiresAt: day(30),
    createdAt: at,
  });

/** @param {string} account @param {string} path @param {string} [client] @param {string} [method] */
async function call(account, path, client = 'myselfmd-dashboard', method = 'GET') {
  const response = await cloudAssistantsRequest(
    new Request(`https://cloud.test/api/cloud/${path}`, { method }),
    env,
    { subject: subjectOf(account), client },
  );
  return { status: response.status, body: await response.json() };
}
/** @param {string} account @param {string} name */
async function tool(account, name) {
  /** @type {Map<string, any>} */
  const tools = new Map();
  registerCloudAssistantTools(
    env,
    {
      registerTool: (/** @type {string} */ id, /** @type {any} */ _spec, /** @type {any} */ run) =>
        tools.set(id, run),
    },
    subjectOf(account),
    'myselfmd-dashboard',
  );
  return (await tools.get(name)()).structuredContent;
}

// Own, enabled assistants only, latest first, by their last renewal; never someone else's use.
const mine = (await call('parent_a', 'assistants')).body;
assert.deepEqual(
  mine.assistants.map((/** @type {any} */ one) => [one.client_id, one.last_used]),
  [
    ['client-one', day(9).toISOString()],
    ['client-two', day(5).toISOString()],
  ],
);
assert.equal(mine.assistants[0].name, 'Assistant One');
assert.match(mine.assistants[1].name, /^Odd name x+$/);
assert.equal(mine.assistants[1].name.length, 60);
assert.deepEqual(
  (await call('parent_b', 'assistants')).body.assistants.map((/** @type {any} */ o) => o.client_id),
  ['client-one', 'client-two'],
  'one that can still renew is listed too, without a consent',
);
assert.deepEqual((await call('nobody', 'assistants')).body, { assistants: [] });
assert.equal((await call('parent_a', 'assistants', undefined, 'DELETE')).status, 405);
assert.deepEqual(await tool('parent_a', 'myselfmd_list_assistants'), mine, 'same over MCP');
// A child sees their list on the web; their assistant reads nothing.
assert.equal((await call('child_d', 'assistants')).body.assistants.length, 1);
assert.deepEqual(await tool('child_d', 'myselfmd_list_assistants'), { assistants: [] });

const month = new Date().toISOString().slice(0, 7);
storeOf('parent_a').takeAsk('parent_a', month, 100);
storeOf('parent_a').takeAsk('parent_a', '2020-01', 100);
const hidden = (await call('parent_a', 'agent/use')).body;
assert.deepEqual(
  [hidden.ask_enabled, hidden.insights_enabled, hidden.questions_included],
  [false, false, 0],
  'not offered yet',
);
await assert.rejects(tool('parent_a', 'myselfmd_agent_use'), 'no tool for it either');
/** @type {any} */ (env).IN_APP_AGENT_ENABLED = '1';
const use = (await call('parent_a', 'agent/use')).body;
assert.deepEqual(use, {
  month,
  status: 'not_available',
  ask_enabled: true,
  insights_enabled: true,
  questions_used: 1,
  questions_included: 100,
  provider: null,
});
assert.deepEqual(await tool('parent_a', 'myselfmd_agent_use'), use);
assert.equal((await call('parent_b', 'agent/use')).body.questions_used, 0);
assert.equal((await call('child_d', 'agent/use')).body.questions_included, 0);
assert.equal((await call('nobody', 'agent/use')).body.questions_included, 0);
env.MODEL_STAND_IN = '1';
assert.equal((await call('parent_a', 'agent/use')).body.status, 'needs_permission');
turnOnAgent('parent_a');
assert.equal((await call('parent_a', 'agent/use')).body.status, 'ready');
assert.equal((await call('child_d', 'agent/use')).body.status, 'not_available');
// Not offered to an EU account yet, but its own assistants are no model of ours: still listed.
assert.deepEqual((await call('friend_e', 'agent/use')).body, {
  month,
  status: 'not_in_region',
  ask_enabled: true,
  insights_enabled: true,
  questions_used: 0,
  questions_included: 0,
  provider: null,
});
assert.deepEqual(
  (await tool('friend_e', 'myselfmd_list_assistants')).assistants.map(
    (/** @type {any} */ one) => one.client_id,
  ),
  ['client-one'],
);

// Disconnecting: the person only, on the web, and only what their list shows.
/** @param {string} account @param {string} id @param {string} [client] */
const drop = (account, id, client) =>
  call(account, `assistants/${encodeURIComponent(id)}`, client, 'DELETE');
/** @param {string} table @param {string} account */
const left = (table, account) =>
  identity
    .prepare(`SELECT clientId FROM ${table} WHERE userId=? ORDER BY clientId`)
    .all(`user-${account}`)
    .map((row) => String(row.clientId));
const [refresh] = identity
  .prepare("SELECT id FROM oauthRefreshToken WHERE userId='user-parent_a'")
  .all();
await create('oauthAccessToken', {
  token: 'access-parent_a',
  clientId: 'client-one',
  userId: 'user-parent_a',
  refreshId: refresh?.id,
  scopes: ['myselfmd'],
  expiresAt: day(30),
  createdAt: day(9),
});
// Sign-in codes not used yet, as the auth library stores them, and values that aren't codes.
const codeOf = (/** @type {string} */ account, /** @type {string} */ client) =>
  JSON.stringify({
    type: 'authorization_code',
    userId: `user-${account}`,
    query: { client_id: client },
  });
for (const [identifier, value] of [
  ['code-mine', codeOf('parent_a', 'client-one')],
  ['code-other', codeOf('parent_a', 'client-two')],
  ['code-riley', codeOf('parent_b', 'client-one')],
  ['not-json', 'plain text'],
])
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered setup
  await create('verification', {
    identifier,
    value,
    expiresAt: day(30),
    createdAt: day(9),
    updatedAt: day(9),
  });
const codes = () =>
  people
    .prepare('SELECT identifier FROM verification ORDER BY identifier')
    .all()
    .map((row) => row.identifier);
assert.equal(codes().length, 4);
const refused = await drop('parent_a', 'client-one', 'client-one');
assert.deepEqual([refused.status, refused.body.error], [403, 'handoff_required']);
assert.match(refused.body.manage_url, /\/dashboard\/agents$/);
for (const [account, id] of [
  ['parent_a', 'client-unknown'],
  ['parent_b', 'client-unknown'],
  ['parent_a', 'healthmd-phone'], // an app that uploads
  ['parent_a', 'client-off'],
  ['parent_a', 'myselfmd-dashboard'],
  ['nobody', 'client-one'],
]) {
  // oxlint-disable-next-line eslint/no-await-in-loop -- in turn
  const answer = await drop(String(account), String(id));
  assert.deepEqual([answer.status, answer.body], [404, { error: 'not_found' }], id);
}
assert.equal((await call('parent_a', 'assistants/%', undefined, 'DELETE')).status, 404);
assert.equal((await call('parent_a', 'assistants/client-one')).status, 405);
assert.equal((await call('parent_a', 'assistants')).body.assistants.length, 2, 'nothing changed');

const after = await drop('parent_a', 'client-one');
assert.deepEqual(after, { status: 200, body: { assistants: [mine.assistants[1]] } });
assert.deepEqual((await call('parent_a', 'assistants')).body, after.body);
assert.deepEqual(left('oauthConsent', 'parent_a'), ['client-off', 'client-two', 'healthmd-phone']);
assert.deepEqual(left('oauthRefreshToken', 'parent_a'), []);
assert.deepEqual(left('oauthAccessToken', 'parent_a'), []);
assert.equal((await drop('parent_a', 'client-one')).status, 404, 'already gone');
assert.deepEqual(codes(), ['code-other', 'code-riley', 'not-json'], 'no way back in by a code');
// Others who allowed the same assistant keep it.
assert.deepEqual(left('oauthConsent', 'child_d'), ['client-one']);
assert.deepEqual(left('oauthRefreshToken', 'parent_b'), ['client-one']);
assert.equal((await drop('child_d', 'client-one')).status, 200, 'a child, their own');
assert.equal((await drop('parent_b', 'client-one')).status, 200, 'without a consent');
assert.deepEqual(left('oauthRefreshToken', 'parent_b'), []);

// A renewal in flight writes its new token just after the first delete: it is caught, not hidden.
const slip = (/** @type {string} */ id) =>
  create('oauthRefreshToken', {
    token: id,
    clientId: 'client-two',
    userId: 'user-parent_b',
    scopes: ['myselfmd'],
    expiresAt: day(30),
    createdAt: day(21),
  });
await slip('renewing');
identity.exec(`CREATE TABLE slipped(n INTEGER);
  CREATE TRIGGER slip AFTER DELETE ON oauthRefreshToken
  WHEN OLD.clientId='client-two' AND (SELECT COUNT(*) FROM slipped)=0 BEGIN
    INSERT INTO slipped VALUES(1);
    INSERT INTO oauthRefreshToken(id,token,clientId,userId,scopes,expiresAt,createdAt)
    VALUES('slipped','slipped','client-two','user-parent_b',OLD.scopes,OLD.expiresAt,OLD.createdAt);
  END;`);
assert.deepEqual(await drop('parent_b', 'client-two'), { status: 200, body: { assistants: [] } });
assert.equal(identity.prepare('SELECT COUNT(*) n FROM slipped').get()?.n, 1, 'it did slip through');
assert.deepEqual(left('oauthRefreshToken', 'parent_b'), []);

const { onlyWithConsent } = await workerModule('../worker/assistant-consent.js');
// The token endpoint's check when the token can't be found: ours pass, an assistant doesn't.
const issued = () => Response.json({ access_token: 'opaque', refresh_token: 'not stored' });
for (const [client, status] of /** @type {[string|null, number][]} */ ([
  ['myselfmd-phone', 200],
  ['healthmd-phone', 200],
  ['client-one', 400],
  [null, 400],
]))
  // oxlint-disable-next-line no-await-in-loop -- in turn
  assert.equal((await onlyWithConsent(env, issued(), client)).status, status, String(client));
console.log('assistants verified: own list, last use, names, children, monthly use, disconnecting');
