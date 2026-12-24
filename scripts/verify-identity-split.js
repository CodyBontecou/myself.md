// Sign-in data split by region (server/identity-split.js): the global database never holds a name,
// email, IP address, browser, sign-in account or sign-in state; cascades still remove or detach
// tokens; cross-database joins are refused; rate limits store only keyed hashes. Also prints how many
// statements each sign-in step runs on each database (MEASURE=1 lists them). Fixture data only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createIdentity } from '../server/identity.js';
import { hashedRateLimitStorage } from '../server/identity-split.js';
import { copyPeople, scrubGlobal } from './identity-split-data.js';
import { authorizedApps, signInFile } from '../worker/cloud/sign-in-export.js';

const origin = 'https://fixture.example';
const issuer = `${origin}/auth/realms/myselfmd`;
const secret = randomBytes(32).toString('hex');
const ip = '203.0.113.7';
const email = 'person@example.test';

/** @type {Record<string, number>} */
let counts = {};
/** @type {string[]} */
let seen = [];
/** A database that counts the statements it runs. @param {string} name @param {string[]} files */
function counted(name, files) {
  const raw = new DatabaseSync(':memory:');
  for (const file of files) raw.exec(readFileSync(file, 'utf8'));
  const db = new Proxy(raw, {
    get(target, prop) {
      if (prop === 'prepare')
        return (/** @type {string} */ sql) => {
          const statement = target.prepare(sql);
          return new Proxy(statement, {
            get(s, p) {
              const value = Reflect.get(s, p, s);
              if (['run', 'all', 'get', 'iterate'].includes(String(p)))
                return (/** @type {any[]} */ ...args) => {
                  counts[name] = (counts[name] ?? 0) + 1;
                  seen.push(`${name}: ${sql.replace(/\s+/g, ' ').slice(0, 90)}`);
                  return value.apply(s, args);
                };
              return typeof value === 'function' ? value.bind(s) : value;
            },
          });
        };
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { raw, db };
}
const global = counted('global', ['worker/identity.sql']);
const people = counted('people', ['worker/identity-people.sql']);
const auth = createIdentity(global.db, {
  people: people.db,
  issuer,
  secret,
  resource: `${origin}/mcp`,
  resources: [`${origin}/mcp`, `${origin}/v1`],
  googleId: 'g',
  googleSecret: 'g',
  githubId: 'h',
  githubSecret: 'h',
  appleId: 'a',
  appleSecret: 'a',
});
const context = await auth.$context;
await /** @type {any} */ (context.internalAdapter).createUser({
  id: 'u1',
  email,
  name: 'Fixture Person',
  image: 'https://example.test/face.png',
  emailVerified: true,
});
await context.internalAdapter.linkAccount({
  userId: 'u1',
  providerId: 'github',
  accountId: 'github-subject-1',
  accessToken: 'provider-token',
});
await context.adapter.create({
  model: 'oauthClient',
  data: {
    clientId: 'myselfmd-dashboard',
    name: 'Fixture',
    redirectUris: [`${origin}/dashboard/callback`],
    tokenEndpointAuthMethod: 'none',
    scopes: ['openid', 'profile', 'email', 'myselfmd', 'offline_access'],
    grantTypes: ['authorization_code', 'refresh_token'],
    responseTypes: ['code'],
    skipConsent: true,
    requirePKCE: true,
  },
});
await context.adapter.create({
  model: 'oauthClientResource',
  data: { clientId: 'myselfmd-dashboard', resourceId: `${origin}/mcp`, createdAt: new Date() },
});
const session = await context.internalAdapter.createSession('u1', false, {
  ipAddress: ip,
  userAgent: 'Fixture Browser',
});
/** @param {string} value a session token */
const cookieFor = (value) =>
  `${context.authCookies.sessionToken.name}=${encodeURIComponent(`${value}.${createHmac('sha256', secret).update(value).digest('base64')}`)}`;
const cookie = cookieFor(session.token);

/** @type {Record<string, Record<string, number>>} */
const measured = {};
/** @param {string} name @param {() => Promise<Response>} step */
async function measure(name, step) {
  counts = {};
  seen = [];
  const response = await step();
  assert.equal(response.status < 400, true, `${name}: ${response.status}`);
  measured[name] = { ...counts };
  if (process.env.MEASURE) for (const line of seen) console.log(`  ${line}`);
  return response;
}
const verifier = randomBytes(32).toString('base64url');
const redirect = `${origin}/dashboard/callback`;
const headers = { 'cf-connecting-ip': ip };
const authorize = await measure('authorize', () =>
  auth.handler(
    new Request(
      `${issuer}/oauth2/authorize?${new URLSearchParams({
        client_id: 'myselfmd-dashboard',
        response_type: 'code',
        redirect_uri: redirect,
        scope: 'openid profile email myselfmd offline_access',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        state: 'fixture-state',
        resource: `${origin}/mcp`,
        prompt: 'none',
      })}`,
      { headers: { ...headers, Cookie: cookie, Accept: 'application/json' } },
    ),
  ),
);
const location =
  authorize.headers.get('location') ??
  /** @type {{url?:string}} */ (await authorize.clone().json()).url ??
  '';
const code = new URL(location, origin).searchParams.get('code');
assert.ok(code, 'authorize issues a code');
/** @param {Record<string,string>} body */
const token = (body) =>
  auth.handler(
    new Request(`${issuer}/oauth2/token`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    }),
  );
const exchanged = await measure('token for a code', () =>
  token({
    grant_type: 'authorization_code',
    client_id: 'myselfmd-dashboard',
    code,
    redirect_uri: redirect,
    code_verifier: verifier,
    resource: `${origin}/mcp`,
  }),
);
const first = /** @type {{refresh_token:string}} */ (await exchanged.json());
const refreshed = await measure('token refresh', () =>
  token({
    grant_type: 'refresh_token',
    client_id: 'myselfmd-dashboard',
    refresh_token: first.refresh_token,
    resource: `${origin}/mcp`,
  }),
);
assert.ok(/** @type {{refresh_token:string}} */ (await refreshed.json()).refresh_token);

// Nothing that names a person reached the global database.
const g = global.raw;
for (const row of g.prepare('SELECT id,name,email,image FROM "user"').all())
  assert.deepEqual(
    { name: row.name, email: row.email, image: row.image },
    { name: '', email: row.id, image: null },
  );
for (const row of g.prepare('SELECT ipAddress,userAgent FROM session').all())
  assert.deepEqual({ ...row }, { ipAddress: null, userAgent: null });
for (const table of ['account', 'verification'])
  assert.equal(g.prepare(`SELECT COUNT(*) n FROM ${table}`).get()?.n, 0, `${table} stays EU-only`);
const everything = g
  .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
  .all()
  .flatMap(({ name }) => g.prepare(`SELECT * FROM "${name}"`).all())
  .map((row) => JSON.stringify(row))
  .join('\n');
for (const secretText of [email, 'Fixture Person', ip, 'Fixture Browser', 'github-subject-1'])
  assert.equal(everything.includes(secretText), false, `global holds ${secretText}`);
assert.ok(Number(g.prepare('SELECT COUNT(*) n FROM rateLimit').get()?.n) > 0, 'limits are stored');
// …and the people database has the real rows.
const p = people.raw;
assert.equal(p.prepare('SELECT email FROM "user" WHERE id=?').get('u1')?.email, email);
assert.equal(p.prepare('SELECT ipAddress FROM session WHERE id=?').get(session.id)?.ipAddress, ip);
assert.equal(p.prepare('SELECT COUNT(*) n FROM account').get()?.n, 1);

// "Download all my data" (account-export.js): sign-in data from the people database, the apps the
// person allowed from the global one, and no token, token hash or password hash in either.
/** D1's statement API over node:sqlite, for the export's readers. @param {DatabaseSync} raw */
const d1 = (raw) => {
  /** @param {string} query @param {any[]} [values] */
  const statement = (query, values = []) => ({
    /** @param {any[]} next */
    bind: (...next) => statement(query, next),
    all: async () => ({ results: raw.prepare(query).all(...values) }),
    first: async () => raw.prepare(query).get(...values) ?? null,
    run: () => ({ results: raw.prepare(query).all(...values) }),
  });
  return {
    prepare: statement,
    /** @param {{run:() => unknown}[]} statements */
    batch: async (statements) => statements.map((one) => one.run()),
  };
};
const exportEnv = { IDENTITY: d1(g), IDENTITY_EU: d1(p) };
const signIn = /** @type {any} */ (await signInFile(exportEnv.IDENTITY_EU, 'u1'));
assert.deepEqual(
  { name: signIn.user.name, email: signIn.user.email },
  { name: 'Fixture Person', email },
  'name and email come from the people database',
);
assert.deepEqual(
  signIn.sign_in_accounts.map((/** @type {any} */ row) => row.provider),
  ['github'],
);
assert.ok(signIn.sessions.some((/** @type {any} */ row) => row.ip_address === ip));
await context.adapter.create({
  model: 'oauthConsent',
  data: {
    clientId: 'myselfmd-dashboard',
    userId: 'u1',
    scopes: ['openid', 'myselfmd'],
    createdAt: new Date(),
    updatedAt: new Date(),
  },
});
const allowed = /** @type {any} */ (await authorizedApps(exportEnv.IDENTITY, 'u1'));
assert.deepEqual(
  allowed.consents.map((/** @type {any} */ row) => [row.client_name, row.active_sign_ins > 0]),
  [['Fixture', true]],
  'allowed apps with their active sign-ins',
);
const exportedText = JSON.stringify({ signIn, allowed });
for (const secretText of [
  session.token,
  first.refresh_token,
  'provider-token',
  '"token',
  'password',
])
  assert.equal(exportedText.includes(secretText), false, `export holds ${secretText}`);

// Ending a session detaches its tokens, as the foreign key's ON DELETE SET NULL did.
const bound = () =>
  Number(
    g.prepare('SELECT COUNT(*) n FROM oauthRefreshToken WHERE sessionId=?').get(session.id)?.n,
  );
assert.ok(bound() > 0);
await context.internalAdapter.deleteSession(session.token);
assert.equal(bound(), 0);
assert.equal(g.prepare('SELECT COUNT(*) n FROM session WHERE id=?').get(session.id)?.n, 0);
assert.equal(p.prepare('SELECT COUNT(*) n FROM session WHERE id=?').get(session.id)?.n, 0);
// Updating a session keeps its stand-in's expiry in step.
const later = await context.internalAdapter.createSession('u1');
const expiresAt = new Date(Date.now() + 86400000);
await context.internalAdapter.updateSession(later.token, { expiresAt });
assert.equal(
  g.prepare('SELECT expiresAt FROM session WHERE id=?').get(later.id)?.expiresAt,
  p.prepare('SELECT expiresAt FROM session WHERE id=?').get(later.id)?.expiresAt,
);

// The other sign-in endpoints the Worker exposes read and end split sessions too.
const laterCookie = cookieFor(later.token);
const current = await auth.handler(
  new Request(`${issuer}/get-session`, { headers: { ...headers, Cookie: laterCookie } }),
);
assert.equal(current.status, 200);
const currentBody = /** @type {{user:{email:string,name:string}}} */ (await current.json());
assert.deepEqual(
  { email: currentBody.user.email, name: currentBody.user.name },
  { email, name: 'Fixture Person' },
  'get-session answers from the people database',
);
// select_account goes to /login, which continues with the signed query (/oauth2/continue).
const selecting = await auth.handler(
  new Request(
    `${issuer}/oauth2/authorize?${new URLSearchParams({
      client_id: 'myselfmd-dashboard',
      response_type: 'code',
      redirect_uri: redirect,
      scope: 'openid profile email myselfmd offline_access',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      state: 'fixture-select',
      resource: `${origin}/mcp`,
      prompt: 'select_account',
    })}`,
    { headers: { ...headers, Cookie: laterCookie, Accept: 'application/json' } },
  ),
);
const selectURL = new URL(
  selecting.headers.get('location') ??
    /** @type {{url?:string}} */ (await selecting.clone().json()).url ??
    '',
  origin,
);
assert.equal(selectURL.pathname, '/login', 'select_account asks on the login page');
const continued = await auth.handler(
  new Request(`${issuer}/oauth2/continue`, {
    method: 'POST',
    headers: {
      ...headers,
      Cookie: laterCookie,
      'Content-Type': 'application/json',
      Origin: origin,
    },
    body: JSON.stringify({ selected: true, oauth_query: selectURL.search.slice(1) }),
  }),
);
assert.equal(continued.status, 200, await continued.clone().text());
const continuedTo = new URL(/** @type {{url:string}} */ (await continued.json()).url, origin);
assert.ok(continuedTo.searchParams.get('code'), 'continue issues a code');
const signedOut = await auth.handler(
  new Request(`${issuer}/sign-out`, {
    method: 'POST',
    headers: { ...headers, Cookie: laterCookie, Origin: origin },
  }),
);
assert.equal(signedOut.status, 200, await signedOut.clone().text());
for (const db of [g, p])
  assert.equal(db.prepare('SELECT COUNT(*) n FROM session WHERE id=?').get(later.id)?.n, 0);

// A join across the two databases is refused, not answered from the wrong one.
await assert.rejects(
  context.adapter.findOne({
    model: 'oauthClient',
    where: [{ field: 'clientId', value: 'myselfmd-dashboard' }],
    join: { user: true },
  }),
  /across databases/,
);

// Deleting the person removes their tokens and consents everywhere.
assert.ok(Number(g.prepare("SELECT COUNT(*) n FROM oauthRefreshToken WHERE userId='u1'").get()?.n));
await context.internalAdapter.deleteUser('u1');
for (const table of ['oauthRefreshToken', 'oauthAccessToken', 'oauthConsent', 'user', 'session'])
  assert.equal(
    g
      .prepare(`SELECT COUNT(*) n FROM "${table}" WHERE ${table === 'user' ? 'id' : 'userId'}='u1'`)
      .get()?.n,
    0,
    `${table} rows of a deleted person`,
  );
for (const table of ['user', 'account', 'session'])
  assert.equal(p.prepare(`SELECT COUNT(*) n FROM "${table}"`).get()?.n, 0);

// Hashed rate limits: counted, refused past the limit, reset after the window.
const limits = new DatabaseSync(':memory:');
limits.exec(readFileSync('worker/identity.sql', 'utf8'));
const storage = hashedRateLimitStorage(limits, (key) => `hash:${key.length}`);
const rule = { window: 1, max: 2 };
assert.equal((await storage.consume(`${ip}|/token`, rule)).allowed, true);
assert.equal((await storage.consume(`${ip}|/token`, rule)).allowed, true);
const refused = await storage.consume(`${ip}|/token`, rule);
assert.deepEqual(refused, { allowed: false, retryAfter: 1 });
await new Promise((done) => setTimeout(done, 1100));
assert.equal((await storage.consume(`${ip}|/token`, rule)).allowed, true);
assert.deepEqual(
  limits
    .prepare('SELECT key FROM rateLimit')
    .all()
    .map((row) => row.key),
  [`hash:${`${ip}|/token`.length}`],
);

// Moving existing data: copy, scrub only once everyone is copied, new rows win, nothing is lost.
const before = new DatabaseSync(':memory:');
before.exec(readFileSync('worker/identity.sql', 'utf8'));
const after = new DatabaseSync(':memory:');
after.exec(readFileSync('worker/identity-people.sql', 'utf8'));
const now = Date.now();
before.exec(`INSERT INTO "user" VALUES ('old','Old Person','old@example.test',1,NULL,${now},${now});
  INSERT INTO account (id,accountId,providerId,userId,createdAt,updatedAt) VALUES ('a1','gh-old','github','old',${now},${now});
  INSERT INTO session VALUES ('s1',${now + 86400000},'token-1',${now},${now},'${ip}','Old Browser','old');
  INSERT INTO oauthClient (id,clientId,userId,redirectUris) VALUES ('c1','client-1','old','[]');
  INSERT INTO verification VALUES ('v1','auth-state:x','{}',${now + 60000},${now},${now});
  INSERT INTO rateLimit VALUES ('r1','${ip}|/token',1,${now}), ('r2','hashed-key',1,${now});`);
/** @param {DatabaseSync} db */
const reader = (db) => async (/** @type {string} */ sql) =>
  /** @type {Record<string, unknown>[]} */ (db.prepare(sql).all());
/** @param {DatabaseSync} db */
const writer = (db) => async (/** @type {string} */ sql) => void db.exec(sql);
await assert.rejects(scrubGlobal(reader(before), reader(after), writer(before)), /copy first/);
assert.deepEqual(await copyPeople(reader(before), writer(after)), {
  user: 1,
  account: 1,
  session: 1,
  verification: 1,
});
// The new version renamed the person meanwhile; a second copy must not undo it.
after.exec(`UPDATE "user" SET name='Renamed' WHERE id='old'`);
await copyPeople(reader(before), writer(after));
assert.equal(after.prepare(`SELECT name FROM "user" WHERE id='old'`).get()?.name, 'Renamed');
await scrubGlobal(reader(before), reader(after), writer(before));
assert.deepEqual(
  { ...before.prepare(`SELECT name,email,image FROM "user" WHERE id='old'`).get() },
  { name: '', email: 'old', image: null },
);
assert.deepEqual(
  { ...before.prepare(`SELECT ipAddress,userAgent FROM session WHERE id='s1'`).get() },
  { ipAddress: null, userAgent: null },
);
assert.equal(before.prepare('SELECT COUNT(*) n FROM account').get()?.n, 0);
assert.equal(before.prepare('SELECT COUNT(*) n FROM verification').get()?.n, 0);
assert.deepEqual(
  before
    .prepare('SELECT id FROM rateLimit')
    .all()
    .map((row) => row.id),
  ['r2'],
  'scrub drops plain-IP rate limits',
);
assert.equal(before.prepare('SELECT COUNT(*) n FROM oauthClient').get()?.n, 1, 'scrub keeps apps');
// Copying again after the scrub adds nothing (stand-ins are never copied).
assert.deepEqual(await copyPeople(reader(before), writer(after)), {
  user: 0,
  account: 0,
  session: 0,
  verification: 0,
});
assert.equal(
  after.prepare(`SELECT email FROM "user" WHERE id='old'`).get()?.email,
  'old@example.test',
);

for (const [step, byDatabase] of Object.entries(measured))
  console.log(
    `${step}: ${byDatabase.global ?? 0} global + ${byDatabase.people ?? 0} people statements`,
  );
console.log(
  'PASS identity split: no name, email, IP address, browser, sign-in account or sign-in state in the global database; session and account cascades; cross-database joins refused; hashed rate limits; copy and scrub of existing data.',
);
