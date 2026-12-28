// Two hosts, one sign-in database (docs/cloud/hosts.md, "Sign-in"): the cross-host cases the B1
// spike found, now refused by the paired rule, against the real Worker and sign-in server.
//
// Part 1, in process (two sign-in servers on one SQLite database, GitHub played by a stub):
//   one GitHub identity signing in on both hosts is one person with one GitHub login; for each
//   provider, a second login with the same provider identity can't be added to another person;
//   a provider callback started on one host can't be finished on the other.
// Part 2, a local Worker (`wrangler dev`, the production entry, IDENTITY_ENABLED=1) answering as
//   127.0.0.1 and as localhost, a second host with the Health.md brand (HOSTS): per-host discovery, login page and provider redirect;
//   the same person on both hosts; every mixed case refused: the other host's resource at
//   authorize, a code or refresh token redeemed on the other host (both ways, and without being
//   spent), and tokens used on the other host. Whereday stays on the first host.
//
// Synthetic people only; nothing leaves this computer.
//
//   npm run verify:two-host-sign-in
/* oxlint-disable no-await-in-loop -- every step runs in order against one sign-in database */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request as requestHTTP } from 'node:http';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { decodeJwt, exportPKCS8, generateKeyPair } from 'jose';
import { createIdentity } from '../server/identity.js';
import { cloudAppClientsSql } from '../server/cloud-app-clients.js';
import { hostClientsSql } from '../server/host-clients.js';
import { seedSql } from './identity-fixture.js';

const started = performance.now();
/** @type {Record<string, number>} */
const timings = {};
const realm = '/auth/realms/myselfmd';
const secret = randomBytes(32).toString('hex');
/** @param {DatabaseSync} db */
function freshDatabase(db) {
  db.exec(readFileSync('worker/identity.sql', 'utf8'));
  db.exec(readFileSync('worker/migrations/account-login-ownership.sql', 'utf8'));
  return db;
}
/** @param {string} origin @param {{github?:string}} [own] */
function configOf(origin, own = {}) {
  return {
    issuer: `${origin}${realm}`,
    secret,
    resource: `${origin}/mcp`,
    resources: [`${origin}/mcp`, `${origin}/mcp/chatgpt`, `${origin}/v1`],
    googleId: 'fixture-google',
    googleSecret: 'fixture',
    githubId: own.github ?? 'fixture-github',
    githubSecret: 'fixture',
    appleId: 'fixture.apple',
    appleSecret: 'fixture',
    rateLimitMax: 60_000,
  };
}
/** Cookie header from a response's Set-Cookie lines. @param {Response} response */
function cookiesOf(response) {
  return response.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
}

// ---------------------------------------------------------------- part 1: in process
let begin = performance.now();
{
  const myself = 'https://myself.example';
  const cloud = 'https://cloud.example';
  const db = freshDatabase(new DatabaseSync(':memory:'));
  // Health.md has its own GitHub app; the GitHub user is the same person either way.
  /** @type {Record<string, ReturnType<typeof createIdentity>>} */
  const hosts = {
    [myself]: createIdentity(db, configOf(myself)),
    [cloud]: createIdentity(db, configOf(cloud, { github: 'fixture-github-healthmd' })),
  };
  // GitHub, played here: one synthetic user, whichever app the code came through.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.href === 'https://github.com/login/oauth/access_token')
      return Response.json({
        access_token: 'synthetic',
        token_type: 'bearer',
        scope: 'user:email',
      });
    if (url.href === 'https://api.github.com/user')
      return Response.json({
        id: 9_000_001,
        login: 'synthetic-two-host',
        name: 'Synthetic Two Host',
        email: 'synthetic-two-host@example.test',
        avatar_url: '',
      });
    if (url.href === 'https://api.github.com/user/emails')
      return Response.json([
        { email: 'synthetic-two-host@example.test', primary: true, verified: true },
      ]);
    return realFetch(input, init);
  };
  try {
    /** Start GitHub sign-in on `start`, finish the callback on `finish`. A browser sends the
     * state cookie only back to the host that set it, so another host gets none.
     * @param {string} start @param {string} finish */
    const github = async (start, finish = start) => {
      const begun = await /** @type {any} */ (hosts[start]).handler(
        new Request(`${start}${realm}/sign-in/social`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: start },
          body: JSON.stringify({ provider: 'github', callbackURL: `${start}/dashboard` }),
        }),
      );
      assert.equal(begun.status, 200, await begun.clone().text());
      const to = new URL(String((await begun.json()).url));
      const callback = await /** @type {any} */ (hosts[finish]).handler(
        new Request(
          `${finish}${realm}/callback/github?code=synthetic&state=${to.searchParams.get('state')}`,
          { headers: finish === start ? { Cookie: cookiesOf(begun) } : {} },
        ),
      );
      return { to, callback };
    };
    const first = await github(myself);
    // Each host sends GitHub its own app and its own callback.
    assert.equal(first.to.searchParams.get('client_id'), 'fixture-github');
    assert.equal(
      first.to.searchParams.get('redirect_uri'),
      `${myself}${realm}/broker/github/endpoint`,
    );
    assert.equal(first.callback.status, 302);
    assert.equal(first.callback.headers.get('location'), `${myself}/dashboard`);
    const second = await github(cloud);
    assert.equal(second.to.searchParams.get('client_id'), 'fixture-github-healthmd');
    assert.equal(
      second.to.searchParams.get('redirect_uri'),
      `${cloud}${realm}/broker/github/endpoint`,
    );
    assert.equal(second.callback.headers.get('location'), `${cloud}/dashboard`);
    // One person, one GitHub login, whichever host they signed in on.
    assert.deepEqual(
      { ...db.prepare('SELECT COUNT(*) users FROM user').get() },
      { users: 1 },
      'the second host made no second person',
    );
    assert.deepEqual(
      { ...db.prepare("SELECT COUNT(*) logins FROM account WHERE providerId='github'").get() },
      { logins: 1 },
      'the second host made no second GitHub login',
    );
    const sessions = db.prepare('SELECT COUNT(DISTINCT userId) people FROM session').get();
    assert.deepEqual({ ...sessions }, { people: 1 });
    // A provider callback started on one host doesn't finish on the other: the browser has no
    // state cookie for it there. (GitHub also binds its code to the app and callback that asked.)
    const crossed = await github(myself, cloud);
    assert.equal(crossed.callback.status, 302);
    assert.match(
      String(crossed.callback.headers.get('location')),
      new RegExp(`^${cloud}${realm}/error\\?error=`),
      'a callback started on the other host is refused',
    );
    // Per provider: a provider identity belongs to one person; no host can give it to another.
    db.prepare(
      "INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES ('synthetic-other','Other','other@example.test',1,0,0)",
    ).run();
    const owner = String(
      /** @type {{userId:string}} */ (
        db.prepare("SELECT userId FROM account WHERE providerId='github'").get()
      ).userId,
    );
    for (const provider of ['apple', 'github', 'google']) {
      const id = provider === 'github' ? '9000001' : `synthetic-${provider}`;
      if (provider !== 'github')
        db.prepare(
          'INSERT INTO account (id,accountId,providerId,userId,createdAt,updatedAt) VALUES (?,?,?,?,0,0)',
        ).run(`first-${provider}`, id, provider, owner);
      assert.throws(
        () =>
          db
            .prepare(
              'INSERT INTO account (id,accountId,providerId,userId,createdAt,updatedAt) VALUES (?,?,?,?,0,0)',
            )
            .run(`second-${provider}`, id, provider, 'synthetic-other'),
        /UNIQUE/,
        `${provider}: one provider identity, one person`,
      );
    }
  } finally {
    globalThis.fetch = realFetch;
  }
}
timings.providers = performance.now() - begin;

// ---------------------------------------------------------------- part 2: the Worker
begin = performance.now();
const reservation = createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const address = reservation.address();
assert.ok(address && typeof address !== 'string');
const port = String(address.port);
await new Promise((done) => reservation.close(done));
const first = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` };
// A loopback name of its own: the sign-in server writes https into any other http issuer (RFC
// 8414 issuers are https; production's are), and both names reach this one local Worker.
const cloud = { host: `localhost:${port}`, origin: `http://localhost:${port}` };
/** @typedef {typeof first} Host */
/** @param {Host} host */
const issuerOf = (host) => `${host.origin}${realm}`;

mkdirSync('.local', { recursive: true });
const directory = mkdtempSync(resolve('.local/two-host-sign-in-'));
const log = join(directory, 'runtime.log');
const output = openSync(log, 'a');
const configPath = join(directory, 'wrangler.json');
const state = join(directory, 'state');

// The sign-in rows, made by the sign-in server itself, then copied into the local D1.
const db = freshDatabase(new DatabaseSync(':memory:'));
db.exec('PRAGMA foreign_keys = ON');
const seedAuth = createIdentity(db, configOf(first.origin));
const context = await seedAuth.$context;
await createIdentity(db, configOf(cloud.origin)).$context;
await context.adapter.create({
  model: 'user',
  forceAllowId: true,
  data: {
    id: 'synthetic-two-host',
    name: 'Synthetic',
    email: 'synthetic-two-host@example.test',
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
});
await context.adapter.create({
  model: 'oauthClient',
  data: {
    clientId: 'myselfmd-dashboard',
    name: 'myself.md Dashboard',
    redirectUris: [`${first.origin}/dashboard/callback`],
    postLogoutRedirectUris: [`${first.origin}/`],
    tokenEndpointAuthMethod: 'none',
    applicationType: 'web',
    scopes: ['openid', 'profile', 'email', 'myselfmd', 'offline_access'],
    grantTypes: ['authorization_code', 'refresh_token'],
    responseTypes: ['code'],
    skipConsent: true,
    enableEndSession: true,
    subjectType: 'public',
    requirePKCE: true,
  },
});
await context.adapter.create({
  model: 'oauthClientResource',
  data: {
    clientId: 'myselfmd-dashboard',
    resourceId: `${first.origin}/mcp`,
    createdAt: new Date(),
  },
});
// As production will have them: the app clients for the first host, then the second host's rows.
db.exec(cloudAppClientsSql(first.origin));
db.exec(hostClientsSql(cloud.origin));
const session = await context.internalAdapter.createSession('synthetic-two-host');
assert.ok(session);
// A browser keeps a cookie per host; both hosts accept this one (same secret, same table).
const cookie = `${context.authCookies.sessionToken.name}=${encodeURIComponent(
  `${session.token}.${createHmac('sha256', secret).update(session.token).digest('base64')}`,
)}`;
const seedPath = join(directory, 'seed.sql');
writeFileSync(
  seedPath,
  seedSql(db, [
    'user',
    'session',
    'oauthResource',
    'oauthClient',
    'oauthClientResource',
    'jwks',
  ]).join('\n'),
  { mode: 0o600 },
);

const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/,\s*([}\]])/g, '$1'));
// Sign-in in-process, unless SIGN_IN_WORKER=1: then in a second local Worker behind AUTH_SERVICE,
// as in production, with no secrets of its own (docs/cloud/sign-in-worker.md).
const signInWorker = process.env.SIGN_IN_WORKER === '1';
if (signInWorker)
  config.services = [
    { binding: 'AUTH_SERVICE', service: 'two-host-sign-in', entrypoint: 'SignIn' },
  ];
else delete config.services;
// Global-only, as verify:identity runs.
config.d1_databases = config.d1_databases.filter(
  (/** @type {{binding:string}} */ d) => d.binding !== 'IDENTITY_EU',
);
config.main = resolve('worker/index.js');
config.alias['node-fetch'] = resolve('worker/node-fetch.js');
config.assets.directory = resolve('dashboard/dist');
config.routes = [];
Object.assign(config.vars, {
  PUBLIC_URL: first.origin,
  PUBLIC_URL_ALIASES: '',
  HOSTS: `healthmd ${cloud.origin}`,
  OAUTH_ISSUER: issuerOf(first),
  ACCOUNT_NAMESPACE: 'https://two-host.example/realm',
  ALLOW_HTTP_DEV: '1',
  IDENTITY_ENABLED: '1',
  REVIEWER_LOGIN_ENABLED: '0',
  // Optional secrets, not in secrets.required, so wrangler dev reads them only as vars.
  HEALTHMD_GITHUB_AUTH_CLIENT_ID: 'fixture-github-healthmd',
  HEALTHMD_GITHUB_AUTH_CLIENT_SECRET: 'fixture',
  HEALTHMD_APPLE_AUTH_CLIENT_ID: 'fixture.apple.healthmd',
});
writeFileSync(configPath, JSON.stringify(config));
/** The sign-in Worker's local config: its own folder, no .dev.vars, the three sign-in databases. */
const signInConfigPath = join(directory, 'sign-in', 'wrangler.json');
if (signInWorker) {
  const wanted = new Set(['IDENTITY', 'IDENTITY_EU', 'DIRECTORY']);
  mkdirSync(join(directory, 'sign-in'));
  writeFileSync(
    signInConfigPath,
    JSON.stringify({
      name: 'two-host-sign-in',
      main: resolve('worker/sign-in-worker.js'),
      compatibility_date: config.compatibility_date,
      compatibility_flags: config.compatibility_flags,
      alias: config.alias,
      vars: config.vars,
      d1_databases: config.d1_databases.filter((/** @type {any} */ d) => wanted.has(d.binding)),
    }),
  );
}
const appleKey = await exportPKCS8(
  (await generateKeyPair('ES256', { extractable: true })).privateKey,
);
writeFileSync(
  join(directory, '.dev.vars'),
  Object.entries({
    CLOUD_ENCRYPTION_KEY: 'a'.repeat(64),
    CLOUD_MASTER_KEY: 'b'.repeat(64),
    IMPORT_SECRET: secret,
    IDENTITY_SECRET: secret,
    GOOGLE_AUTH_CLIENT_ID: 'fixture-google',
    GOOGLE_AUTH_CLIENT_SECRET: 'fixture',
    GITHUB_AUTH_CLIENT_ID: 'fixture-github',
    GITHUB_AUTH_CLIENT_SECRET: 'fixture',
    APPLE_AUTH_CLIENT_ID: 'fixture.apple',
    APPLE_AUTH_TEAM_ID: 'FIXTURE123',
    APPLE_AUTH_KEY_ID: 'FIXTURE123',
    APPLE_AUTH_PRIVATE_KEY: appleKey,
  })
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join('\n'),
  { mode: 0o600 },
);

/** @param {string[]} args */
async function wrangler(args) {
  const command = spawn(resolve('node_modules/.bin/wrangler'), args, {
    stdio: ['ignore', output, output],
  });
  const [code] = await once(command, 'exit');
  assert.equal(code, 0, readFileSync(log, 'utf8').slice(-3000));
}
/** Rows from a local D1 database. @param {string} database @param {string} sql
 * @returns {Promise<Array<Record<string, unknown>>>} */
async function rowsOf(database, sql) {
  const command = spawn(
    resolve('node_modules/.bin/wrangler'),
    [
      'd1',
      'execute',
      database,
      '--local',
      '--config',
      configPath,
      '--persist-to',
      state,
      '--json',
      '--command',
      sql,
    ],
    { stdio: ['ignore', 'pipe', output] },
  );
  let text = '';
  command.stdout?.on('data', (chunk) => {
    text += chunk;
  });
  const [code] = await once(command, 'exit');
  assert.equal(code, 0, readFileSync(log, 'utf8').slice(-3000));
  return JSON.parse(text)[0].results;
}
/** @param {string} database @param {string} file */
const execute = (database, file) =>
  wrangler([
    'd1',
    'execute',
    database,
    '--local',
    '--config',
    configPath,
    '--persist-to',
    state,
    '--file',
    file,
  ]);

/**
 * A request to the local Worker as `host`.
 * @param {Host} host @param {string} path
 * @param {{method?:string, form?:Record<string,string>, json?:unknown, token?:string, headers?:Record<string,string>}} [options]
 * @returns {Promise<{status:number, location:string, value:any, text:string}>}
 */
function ask(host, path, options = {}) {
  const body = options.form
    ? new URLSearchParams(options.form).toString()
    : options.json === undefined
      ? undefined
      : JSON.stringify(options.json);
  return new Promise((done, fail) => {
    const outgoing = requestHTTP(
      {
        host: '127.0.0.1',
        port,
        path,
        method: options.method ?? (body === undefined ? 'GET' : 'POST'),
        headers: {
          Host: host.host,
          ...(options.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
          ...(options.json === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
          ...options.headers,
        },
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          text += chunk;
        });
        response.on('end', () => {
          let value = null;
          try {
            value = JSON.parse(text);
          } catch {
            value = null;
          }
          done({
            status: response.statusCode ?? 0,
            location: String(response.headers.location ?? ''),
            value,
            text,
          });
        });
      },
    );
    outgoing.on('error', fail);
    outgoing.end(body);
  });
}

/** Start a sign-in on `host` as the signed-in person; the code comes back to the client.
 * @param {Host} host @param {Record<string,string>} params */
async function authorize(host, params) {
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state: 'synthetic-state',
    ...params,
  });
  const answer = await ask(host, `${realm}/protocol/openid-connect/auth?${query}`, {
    headers: { Cookie: cookie, Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' },
  });
  const to = answer.location ? new URL(answer.location) : null;
  return {
    status: answer.status,
    error: answer.value?.error ?? to?.searchParams.get('error') ?? null,
    code: to?.searchParams.get('code') ?? null,
    verifier,
    answer,
  };
}
/** @param {Host} host @param {Record<string,string>} form */
const token = (host, form) => ask(host, `${realm}/protocol/openid-connect/token`, { form });

const dashboard = (/** @type {Host} */ host) => ({
  client_id: 'myselfmd-dashboard',
  redirect_uri: `${host.origin}/dashboard/callback`,
  scope: 'openid myselfmd offline_access',
});
const phone = {
  client_id: 'healthmd-phone',
  redirect_uri: 'healthmd://myself-md/oauth',
  scope: 'myselfmd.connect',
};
/** A code for the web dashboard on `host`. @param {Host} host */
async function dashboardCode(host) {
  const start = await authorize(host, dashboard(host));
  assert.ok(start.code, `dashboard code on ${host.host}: ${start.status} ${start.answer.text}`);
  return { ...start, code: String(start.code) };
}
/** @param {Host} host @param {{code:string, verifier:string}} start @param {Host} at @param {string} [resource] */
const redeem = (host, start, at, resource) =>
  token(at, {
    grant_type: 'authorization_code',
    client_id: 'myselfmd-dashboard',
    code: start.code,
    code_verifier: start.verifier,
    redirect_uri: `${host.origin}/dashboard/callback`,
    ...(resource ? { resource } : {}),
  });
/** @param {string} refresh @param {Host} at @param {string} [resource] */
const renew = (refresh, at, resource) =>
  token(at, {
    grant_type: 'refresh_token',
    client_id: 'myselfmd-dashboard',
    refresh_token: refresh,
    ...(resource ? { resource } : {}),
  });
/** @param {{status:number, value:any, text:string}} answer @param {string} why */
function refusedTarget(answer, why) {
  assert.equal(answer.status, 400, `${why}: ${answer.status} ${answer.text.slice(0, 300)}`);
  assert.equal(answer.value?.error, 'invalid_target', `${why}: ${answer.text.slice(0, 300)}`);
}
/** @param {Host} host @param {string} accessToken */
const mcp = (host, accessToken) =>
  ask(host, '/mcp', {
    json: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    token: accessToken,
    headers: { Accept: 'application/json, text/event-stream' },
  });

/** @type {import('node:child_process').ChildProcess|null} */
let child = null;
let refusals = 0;
try {
  await execute('myself-md-identity', resolve('worker/identity.sql'));
  await execute('myself-md-identity', resolve('worker/migrations/account-login-ownership.sql'));
  await execute('myself-md-identity', seedPath);
  await execute('myself-md-directory', resolve('worker/directory.sql'));
  await execute('myself-md-analytics', resolve('worker/analytics-migrations/0001_events.sql'));
  child = spawn(
    resolve('node_modules/.bin/wrangler'),
    [
      'dev',
      '--config',
      configPath,
      ...(signInWorker ? ['--config', signInConfigPath] : []),
      '--port',
      port,
      '--persist-to',
      state,
    ],
    { stdio: ['ignore', output, output] },
  );
  for (let tries = 0; ; tries += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- waiting for the Worker, one try at a time
      if ((await ask(first, '/health')).status === 200) break;
    } catch {
      assert.ok(tries < 300, readFileSync(log, 'utf8').slice(-3000));
    }
    // oxlint-disable-next-line no-await-in-loop -- waiting for the Worker
    await new Promise((done) => setTimeout(done, 100));
  }
  timings.start = performance.now() - begin;

  begin = performance.now();
  // The key was copied in; still, one key-set request first, as on any fresh database.
  const keys = await ask(first, `${realm}/protocol/openid-connect/certs`);
  assert.equal(keys.status, 200);
  for (const host of [first, cloud]) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    const discovery = await ask(host, `${realm}/.well-known/openid-configuration`);
    assert.equal(discovery.value.issuer, issuerOf(host));
    assert.equal(
      discovery.value.authorization_endpoint,
      `${issuerOf(host)}/oauth2/authorize`,
      host.host,
    );
    // oxlint-disable-next-line no-await-in-loop -- in order
    const sameKeys = await ask(host, `${realm}/protocol/openid-connect/certs`);
    assert.deepEqual(sameKeys.value, keys.value, 'one key set for both hosts');
  }

  // The login page and the provider each host sends a person to.
  for (const [host, github] of /** @type {const} */ ([
    [first, 'fixture-github'],
    [cloud, 'fixture-github-healthmd'],
  ])) {
    // Not signed in: the sign-in server sends the browser to this host's login page.
    const query = new URLSearchParams({
      ...dashboard(host),
      response_type: 'code',
      code_challenge: createHash('sha256').update('x'.repeat(43)).digest('base64url'),
      code_challenge_method: 'S256',
      state: 'synthetic-state',
    });
    // oxlint-disable-next-line no-await-in-loop -- in order
    const toLogin = await ask(host, `${realm}/protocol/openid-connect/auth?${query}`, {
      headers: { Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' },
    });
    assert.equal(toLogin.status, 302, toLogin.text);
    const login = new URL(toLogin.location);
    assert.equal(login.origin, host.origin, 'the login page is on the same host');
    // oxlint-disable-next-line no-await-in-loop -- in order
    const page = await ask(host, `${realm}/login${login.search}`);
    for (const name of ['Apple', 'GitHub', 'Google'])
      assert.match(page.text, new RegExp(`Continue with ${name}`), `${host.host}: ${name}`);
    // Each host's pages carry its own name (core/brands.js); myself.md's stay as they were.
    const words =
      host === first
        ? {
            title: '<title>Sign in to myself.md · myself.md</title>',
            note: 'Use the same account as the myself.md app to keep your exports and purchases together.',
            back: '<a href="/">Back to myself.md</a>',
          }
        : {
            title: '<title>Sign in to Health.md · Health.md</title>',
            note: 'Use the same account as in the Health.md app, so your data and purchases stay together.',
            back: '<a href="https://healthmd.app">Back to Health.md</a>',
          };
    for (const text of Object.values(words))
      assert.ok(page.text.includes(text), `${host.host}: ${text}`);
    if (host === cloud) assert.doesNotMatch(page.text, /myself\.md/, 'no myself.md on Health.md');
    // The mark: Health.md's heart (bundled) on its host, never myself.md's strands; myself.md keeps its.
    const strands = 'M3 15c3-6 6-6 8 0s5 6 8 0';
    if (host === cloud) {
      assert.ok(page.text.includes('src="/dashboard/healthmd-mark.png"'), 'Health.md mark');
      assert.ok(
        !page.text.includes(strands) && !page.text.includes('/favicon.svg'),
        'no myself.md mark',
      );
    } else assert.ok(page.text.includes(strands) && !page.text.includes('healthmd-mark'));
    // oxlint-disable-next-line no-await-in-loop -- in order
    const error = await ask(host, `${realm}/error?error=state_mismatch`);
    assert.ok(
      error.text.includes(
        host === first ? 'allow cookies for myself.md.' : 'allow cookies for Health.md.',
      ),
      `${host.host}: error page`,
    );
    if (host === cloud) assert.doesNotMatch(error.text, /myself\.md/);
    // oxlint-disable-next-line no-await-in-loop -- in order
    const chosen = await ask(host, `${realm}/login`, {
      form: { oauth_query: login.search.slice(1), provider: 'github' },
      headers: { Origin: host.origin },
    });
    assert.equal(chosen.status, 302, chosen.text);
    const provider = new URL(chosen.location);
    assert.equal(provider.origin, 'https://github.com');
    assert.equal(provider.searchParams.get('client_id'), github);
    assert.equal(
      provider.searchParams.get('redirect_uri'),
      `${issuerOf(host)}/broker/github/endpoint`,
    );
    // The other host's form can't post here, and a signed query asking for the other host's
    // resource is refused.
    const other = host === first ? cloud : first;
    // oxlint-disable-next-line no-await-in-loop -- in order
    const crossPost = await ask(host, `${realm}/login`, {
      form: { oauth_query: login.search.slice(1), provider: 'github' },
      headers: { Origin: other.origin },
    });
    assert.equal(crossPost.status, 403);
    refusals += 1;
    // The web app's sign-in (/sign-in/social) starts only a provider the host offers: on the
    // Health.md host one without its own client would fall back to myself.md's.
    // oxlint-disable-next-line no-await-in-loop -- in order
    const unknown = await ask(host, `${realm}/sign-in/social`, {
      json: { provider: 'facebook', callbackURL: `${host.origin}/dashboard` },
      headers: { Origin: host.origin },
    });
    if (host === cloud) {
      assert.equal(unknown.status, 400, unknown.text);
      assert.equal(unknown.value?.error, 'unsupported_provider');
      refusals += 1;
    } else assert.notEqual(unknown.status, 200);
    // /dashboard/config lists the Health.md host's providers; myself.md's has no list (all).
    // oxlint-disable-next-line no-await-in-loop -- in order
    const webConfig = await ask(host, '/dashboard/config');
    assert.deepEqual(
      webConfig.value?.providers,
      host === cloud ? ['apple', 'github', 'google'] : undefined,
      `${host.host}: /dashboard/config providers`,
    );
  }
  // The consent page: Health.md's says what is asked for in words, never the scope's own name.
  for (const [host, resource] of /** @type {const} */ ([
    [first, '/mcp'],
    [cloud, '/mcp'],
    [cloud, '/mcp/chatgpt'],
  ])) {
    const query = new URLSearchParams({
      scope: 'myselfmd offline_access other.scope',
      resource: `${host.origin}${resource}`,
    });
    // oxlint-disable-next-line no-await-in-loop -- in order
    const { text } = await ask(host, `${realm}/consent?${query}`);
    // The hidden form field repeats the request's own query; only the words shown count.
    const shown = text.slice(text.indexOf('Requested permissions'), text.indexOf('<form'));
    if (host === first) {
      assert.ok(shown.includes('<p class="scope">myselfmd offline_access other.scope</p>'));
      continue;
    }
    assert.doesNotMatch(shown, /myself\.?md/, 'no myself.md on the Health.md consent page');
    for (const words of ['Use your Health.md Cloud data', 'Stay connected', 'other.scope'])
      assert.ok(shown.includes(words), words);
    assert.equal(shown.includes('stop or reduce sharing'), resource === '/mcp', resource);
    // Those tools are myself.md's only (server/host-tools.js).
    assert.doesNotMatch(shown, /export|device selections/i, 'only what Health.md offers');
  }
  timings.pages = performance.now() - begin;

  // ---- the same person on both hosts
  begin = performance.now();
  /** @type {Map<Host, {access:string, refresh:string}>} */
  const web = new Map();
  for (const host of [first, cloud]) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    const issued = await redeem(host, await dashboardCode(host), host);
    assert.equal(issued.status, 200, issued.text);
    const payload = decodeJwt(issued.value.access_token);
    assert.equal(payload.iss, issuerOf(host));
    assert.ok(
      [payload.aud].flat().includes(`${host.origin}/mcp`),
      `${host.host}: ${JSON.stringify(payload.aud)}`,
    );
    for (const audience of [payload.aud].flat())
      assert.ok(String(audience).startsWith(host.origin), `${host.host} only: ${audience}`);
    web.set(host, { access: issued.value.access_token, refresh: issued.value.refresh_token });
    // The last sign-in's host is remembered for the person's emails (sign-in-hosts.js).
    // oxlint-disable-next-line no-await-in-loop -- in order
    const remembered = await rowsOf(
      'myself-md-directory',
      `SELECT brand FROM sign_in_hosts WHERE subject='https://two-host.example/realm|${String(payload.sub)}'`,
    );
    assert.deepEqual(
      remembered.map((row) => row.brand),
      [host === first ? 'myselfmd' : 'healthmd'],
      `${host.host}: the last sign-in's brand`,
    );
  }
  const firstWeb = /** @type {{access:string, refresh:string}} */ (web.get(first));
  const cloudWeb = /** @type {{access:string, refresh:string}} */ (web.get(cloud));
  assert.equal(
    decodeJwt(firstWeb.access).sub,
    decodeJwt(cloudWeb.access).sub,
    'one person, one subject',
  );
  /** @type {Map<Host, any>} */
  const logins = new Map();
  for (const host of [first, cloud]) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    const own = await mcp(host, /** @type {any} */ (web.get(host)).access);
    assert.notEqual(own.status, 401, `${host.host}: its own token`);
    // oxlint-disable-next-line no-await-in-loop -- in order
    const account = await ask(host, '/api/account-logins', {
      token: /** @type {any} */ (web.get(host)).access,
    });
    assert.equal(account.status, 200, account.text);
    logins.set(host, account.value);
  }
  // The same account behind both: the same subject and logins, each page on its own host.
  assert.equal(logins.get(first).subject, logins.get(cloud).subject);
  assert.deepEqual(
    logins.get(first).providers.map((/** @type {any} */ p) => [p.provider, p.connected]),
    logins.get(cloud).providers.map((/** @type {any} */ p) => [p.provider, p.connected]),
  );
  for (const host of [first, cloud])
    assert.ok(
      String(logins.get(host).handoff.url).startsWith(`${issuerOf(host)}/connected-accounts`),
      `${host.host}: ${logins.get(host).handoff.url}`,
    );
  timings.samePerson = performance.now() - begin;

  // ---- every mixed case the spike found, refused
  begin = performance.now();
  for (const [host, other] of /** @type {const} */ ([
    [first, cloud],
    [cloud, first],
  ])) {
    const why = `${host.host} → ${other.host}`;
    const hostWeb = /** @type {{access:string, refresh:string}} */ (web.get(host));
    // A token from one host, on the other.
    const crossed = await mcp(other, hostWeb.access);
    assert.equal(crossed.status, 401, `${why}: MCP token`);
    refusals += 1;
    // The other host's resource, asked for at authorize.
    for (const [params, resource] of /** @type {const} */ ([
      [dashboard(host), `${other.origin}/mcp`],
      [phone, `${other.origin}/v1`],
    ])) {
      const asked = await authorize(host, { ...params, resource });
      refusedTarget(asked.answer, `${why}: authorize for ${resource}`);
      assert.equal(asked.code, null);
      refusals += 1;
    }
    // A code from one host, redeemed on the other: refused without a resource, with its own
    // host's and with the other host's; it isn't spent, so its own host still redeems it.
    const start = await dashboardCode(host);
    for (const resource of [undefined, `${host.origin}/mcp`, `${other.origin}/mcp`]) {
      refusedTarget(
        await redeem(host, start, other, resource),
        `${why}: code redeemed with ${resource}`,
      );
      refusals += 1;
    }
    const kept = await redeem(host, start, host);
    assert.equal(kept.status, 200, `${why}: the code still works at home: ${kept.text}`);
    // A refresh token from one host, on the other: refused, and not rotated.
    for (const resource of [undefined, `${host.origin}/mcp`, `${other.origin}/mcp`]) {
      refusedTarget(
        await renew(hostWeb.refresh, other, resource),
        `${why}: refresh with ${resource}`,
      );
      refusals += 1;
    }
    const renewed = await renew(hostWeb.refresh, host);
    assert.equal(renewed.status, 200, `${why}: the refresh token still works at home`);
    assert.equal(decodeJwt(renewed.value.access_token).iss, issuerOf(host));
    web.set(host, { access: renewed.value.access_token, refresh: renewed.value.refresh_token });
  }
  timings.mixed = performance.now() - begin;

  // ---- the Health.md app's connect token, per host; Whereday stays on the first host
  begin = performance.now();
  for (const [host, other] of /** @type {const} */ ([
    [first, cloud],
    [cloud, first],
  ])) {
    // No resource named: the app API of this host.
    const start = await authorize(host, phone);
    assert.ok(start.code, `${host.host}: Health.md code: ${start.answer.text}`);
    const issued = await token(host, {
      grant_type: 'authorization_code',
      client_id: phone.client_id,
      code: String(start.code),
      code_verifier: start.verifier,
      redirect_uri: phone.redirect_uri,
    });
    assert.equal(issued.status, 200, issued.text);
    const payload = decodeJwt(issued.value.access_token);
    assert.deepEqual([payload.iss, payload.aud], [issuerOf(host), `${host.origin}/v1`]);
    const connectBody = { app: 'health_md' };
    const own = await ask(host, '/v1/connections', {
      json: connectBody,
      token: issued.value.access_token,
    });
    assert.notEqual(own.status, 401, `${host.host}: connect with its own token`);
    const crossed = await ask(other, '/v1/connections', {
      json: connectBody,
      token: issued.value.access_token,
    });
    assert.equal(crossed.status, 401, `${host.host} → ${other.host}: connect token`);
    refusals += 1;
  }
  const whereday = await authorize(cloud, {
    client_id: 'whereday-phone',
    redirect_uri: 'whereday://myself-md/oauth',
    scope: 'myselfmd.connect',
  });
  assert.equal(whereday.code, null, 'Whereday has no sign-in on cloud.healthmd.app');
  const wheredayHome = await authorize(first, {
    client_id: 'whereday-phone',
    redirect_uri: 'whereday://myself-md/oauth',
    scope: 'myselfmd.connect',
  });
  assert.ok(
    wheredayHome.code,
    `Whereday still signs in on the first host: ${wheredayHome.answer.text}`,
  );
  timings.apps = performance.now() - begin;
} finally {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
  closeSync(output);
  writeFileSync('.local/two-host-sign-in-worker.log', readFileSync(log));
  rmSync(directory, { recursive: true, force: true });
}
const total = Math.round(performance.now() - started);
mkdirSync('.perf', { recursive: true });
writeFileSync(
  '.perf/two-host-sign-in-verify.json',
  JSON.stringify({ total_ms: total, refusals, timings }, null, 2),
);
console.log(
  `two-host sign-in passed: ${refusals} cross-host cases refused, one person on both hosts, one login per provider identity (${total} ms; ${Object.entries(
    timings,
  )
    .map(([name, ms]) => `${name} ${Math.round(ms)} ms`)
    .join(', ')})`,
);
