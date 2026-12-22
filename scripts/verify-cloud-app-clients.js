// The app OAuth clients (docs/cloud/app-api.md §1) against Better Auth's real /oauth2/authorize
// and /oauth2/token, with worker/migrations/cloud-app-clients.sql applied as written.
// Synthetic user only.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { createIdentity } from '../server/identity.js';
import { cloudAppClients, cloudAppClientsSql } from '../server/cloud-app-clients.js';
import { appOfClient } from '../core/cloud-apps.js';

const origin = 'https://myself.md';
const issuer = `${origin}/auth/realms/myselfmd`;
const migration = readFileSync('worker/migrations/cloud-app-clients.sql', 'utf8');
assert.equal(
  migration,
  cloudAppClientsSql(origin),
  'regenerate worker/migrations/cloud-app-clients.sql from server/cloud-app-clients.js',
);

const db = new DatabaseSync(':memory:');
db.exec(readFileSync('worker/identity.sql', 'utf8'));
// As on D1: foreign keys are enforced, and the migration runs before the sign-in server has
// served a request (so before it creates its own resource rows).
db.exec('PRAGMA foreign_keys = ON');
db.exec(migration);
const secret = randomBytes(32).toString('hex');
const auth = createIdentity(db, {
  issuer,
  secret,
  resource: `${origin}/mcp`,
  resources: [`${origin}/mcp`, `${origin}/v1`],
  githubId: 'fixture-github',
  githubSecret: 'fixture',
  appleId: 'fixture.apple.web',
  appleSecret: 'fixture',
});
const context = await auth.$context;
db.exec(migration);
db.exec(migration); // idempotent
assert.equal(
  Number(db.prepare('SELECT COUNT(*) n FROM oauthClient').get()?.n),
  cloudAppClients.length,
);

await context.adapter.create({
  model: 'user',
  forceAllowId: true,
  data: {
    id: 'synthetic-user',
    name: 'Synthetic',
    email: 'synthetic@example.test',
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
});
const session = await context.internalAdapter.createSession('synthetic-user');
assert.ok(session);
const cookie = `${context.authCookies.sessionToken.name}=${encodeURIComponent(
  `${session.token}.${createHmac('sha256', secret).update(session.token).digest('base64')}`,
)}`;
const jwks = createLocalJWKSet(
  /** @type {import('jose').JSONWebKeySet} */ (
    await (await auth.handler(new Request(`${issuer}/jwks`))).json()
  ),
);

/** @param {Record<string,string>} params */
async function authorize(params) {
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state: 'synthetic-state',
    ...params,
  });
  const response = await auth.handler(
    new Request(`${issuer}/oauth2/authorize?${query}`, {
      headers: { Accept: 'application/json', Cookie: cookie },
    }),
  );
  const body = /** @type {{url?:string,redirect_uri?:string}} */ (
    await response.json().catch(() => ({}))
  );
  const location = body.url ?? body.redirect_uri ?? response.headers.get('location');
  return { status: response.status, location: location ? new URL(location) : null, verifier };
}

/** @param {Record<string,string>} body */
async function token(body) {
  const response = await auth.handler(
    new Request(`${issuer}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    }),
  );
  return {
    status: response.status,
    value: /** @type {Record<string,unknown>} */ (await response.json()),
  };
}

/** Sign in as an app and return the token response.
 * @param {import('../server/cloud-app-clients.js').CloudAppClient} client @param {string} redirect */
async function appSignIn(client, redirect) {
  const start = await authorize({
    client_id: client.clientId,
    redirect_uri: redirect,
    scope: 'myselfmd.connect',
    resource: `${origin}/v1`,
  });
  assert.ok(start.location, `${client.clientId}: ${start.status}`);
  const code = start.location.searchParams.get('code');
  assert.ok(code, `${client.clientId}: ${start.location}`);
  assert.equal(start.location.searchParams.get('state'), 'synthetic-state');
  assert.ok(start.location.href.startsWith(`${redirect}?`), `returns to ${redirect}`);
  return token({
    grant_type: 'authorization_code',
    client_id: client.clientId,
    code,
    code_verifier: start.verifier,
    redirect_uri: redirect,
    resource: `${origin}/v1`,
  });
}

// Independent sign-ins; parallel keeps the check fast.
await Promise.all(
  cloudAppClients.map(async (client) => {
    const redirect =
      client.clientId === 'screentime-desktop'
        ? 'http://127.0.0.1:53682/oauth'
        : client.redirectUri;
    const issued = await appSignIn(client, redirect);
    assert.equal(issued.status, 200, `${client.clientId}: ${JSON.stringify(issued.value)}`);
    assert.equal(issued.value.refresh_token, undefined, 'no refresh token');
    const { payload } = await jwtVerify(String(issued.value.access_token), jwks, {
      issuer,
      audience: `${origin}/v1`,
    });
    assert.equal(payload.scope, 'myselfmd.connect');
    assert.equal(payload.azp, client.clientId);
    assert.ok(appOfClient(payload.azp), 'the Worker maps the client to its app');
    assert.ok(![payload.aud].flat().includes(`${origin}/mcp`), 'not an MCP token');
    assert.ok(Number(payload.exp) - Number(payload.iat) <= 600, 'short-lived');
  }),
);

const health = /** @type {import('../server/cloud-app-clients.js').CloudAppClient} */ (
  cloudAppClients[0]
);
// A redirect that isn't registered never receives a code.
const wrongRedirect = await authorize({
  client_id: health.clientId,
  redirect_uri: 'whereday://myself-md/oauth',
  scope: 'myselfmd.connect',
  resource: `${origin}/v1`,
});
assert.ok(!wrongRedirect.location?.searchParams.get('code'), 'wrong redirect refused');
// The desktop loopback accepts any port but not another host or path.
await Promise.all(
  ['http://localhost.evil.test:53682/oauth', 'http://127.0.0.1:53682/other'].map(
    async (redirect) => {
      const refused = await authorize({
        client_id: 'screentime-desktop',
        redirect_uri: redirect,
        scope: 'myselfmd.connect',
        resource: `${origin}/v1`,
      });
      assert.ok(!refused.location?.searchParams.get('code'), `${redirect} refused`);
    },
  ),
);
// App clients can't ask for data scopes, a refresh token or the MCP resource.
await Promise.all(
  [
    ['myselfmd', `${origin}/v1`, 'invalid_scope'],
    ['myselfmd.connect offline_access', `${origin}/v1`, 'invalid_scope'],
    ['myselfmd.connect', `${origin}/mcp`, 'invalid_target'],
  ].map(async ([scope, resource, error]) => {
    const start = await authorize({
      client_id: health.clientId,
      redirect_uri: health.redirectUri,
      scope: /** @type {string} */ (scope),
      resource: /** @type {string} */ (resource),
    });
    assert.equal(start.location?.searchParams.get('code'), null, `${scope} @ ${resource}: no code`);
    assert.equal(start.location?.searchParams.get('error'), error, `${scope} @ ${resource}`);
  }),
);
console.log(`cloud app OAuth clients passed (${cloudAppClients.length} clients)`);
