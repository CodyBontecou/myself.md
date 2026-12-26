// Deploy the synthetic-data staging Worker (docs/cloud/staging.md).
//
//   node scripts/staging.js deploy   build, check isolation, set up databases, deploy, smoke test
//   node scripts/staging.js smoke    smoke test only
//   node scripts/staging.js check    isolation check only (CI)
//
// Secrets are generated on first use into .local/staging/ (ignored, mode 0600) and are new
// random values: nothing comes from production. The only sign-in is the fictional reviewer
// account, whose password is in .local/staging/reviewer.json.
import { sweepStores } from './store-sweep.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { hashPassword } from 'better-auth/crypto';
import { reviewerEmail, reviewerUserId } from '../server/reviewer.js';
import { copyPeople, scrubGlobal, wranglerD1 } from './identity-split-data.js';
import { cloudAppClientsSql } from '../server/cloud-app-clients.js';
import { hostClientsSql } from '../server/host-clients.js';
import { isProductionHostname, namesProductionHost, parseHosts } from '../server/hosts.js';
import { stagingEndToEnd, stagingTesters } from './staging-e2e.js';
import { firstPartyClientsSql } from './staging-clients.js';

// STAGING_CONFIG is for verify-cloud-staging's refused configs (`check` only).
const configPath = resolve(
  process.argv[2] === 'check' && process.env.STAGING_CONFIG
    ? process.env.STAGING_CONFIG
    : 'wrangler.staging.jsonc',
);
const directory = resolve('.local/staging');
mkdirSync(directory, { recursive: true, mode: 0o700 });

/** @param {string} path */
function jsonc(path) {
  return JSON.parse(
    readFileSync(path, 'utf8')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,\s*([}\]])/g, '$1'),
  );
}
const staging = jsonc(configPath);
const production = jsonc(resolve('wrangler.jsonc'));
const origin = staging.vars.PUBLIC_URL;

/** Refuse to run unless every resource is a staging one and none is production's. */
function checkIsolation() {
  assert.match(staging.name, /staging/);
  assert.notEqual(staging.name, production.name);
  assert.equal(staging.triggers, undefined, 'staging runs no crons');
  // No production host anywhere in its names (server/hosts.js productionHostnames). Its routes are
  // custom domains for its own second hosts only, each in HOSTS (owner, 2026-12-25).
  assert.ok(!isProductionHostname(new URL(origin).hostname), 'staging origin is not production');
  assert.ok(!namesProductionHost(staging.vars), 'staging names no production host');
  const parsed = parseHosts(staging.vars.HOSTS, new URL(staging.vars.OAUTH_ISSUER).pathname);
  assert.deepEqual(parsed.errors, [], 'staging HOSTS parse');
  const served = new Set(parsed.hosts.map((host) => new URL(host.origin).hostname));
  for (const route of staging.routes ?? []) {
    const pattern = typeof route === 'string' ? route : String(route.pattern);
    assert.ok(
      typeof route === 'object' && route.custom_domain === true,
      `${pattern}: a custom domain`,
    );
    assert.ok(!isProductionHostname(pattern), `${pattern} is not a production host`);
    assert.ok(served.has(pattern), `${pattern} is a staging host in HOSTS`);
  }
  for (const hostname of served)
    assert.ok(
      (staging.routes ?? []).some((/** @type {any} */ route) => route.pattern === hostname),
      `${hostname} has a route`,
    );
  for (const key of ['OAUTH_ISSUER', 'ACCOUNT_NAMESPACE', 'AUTH_ORIGIN'])
    assert.ok(String(staging.vars[key]).startsWith(origin), `${key} is on the staging origin`);
  const productionNames = new Set([
    ...production.d1_databases.flatMap((/** @type {any} */ d) => [d.database_name, d.database_id]),
    ...production.r2_buckets.map((/** @type {any} */ b) => b.bucket_name),
  ]);
  for (const d of staging.d1_databases) {
    assert.match(d.database_name, /staging/);
    assert.ok(!productionNames.has(d.database_name) && !productionNames.has(d.database_id));
  }
  for (const b of staging.r2_buckets) {
    assert.match(b.bucket_name, /staging/);
    assert.ok(!productionNames.has(b.bucket_name));
  }
  for (const { queue } of [...staging.queues.producers, ...staging.queues.consumers])
    assert.match(queue, /-staging-/, 'only staging queues');
  assert.equal(staging.send_email, undefined, 'staging sends no email');
}

/** @param {string[]} args @param {{input?:string}} [options] */
function wrangler(args, options = {}) {
  return execFileSync(resolve('node_modules/.bin/wrangler'), [...args, '--config', configPath], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'inherit'],
    ...(options.input ? { input: options.input } : {}),
  });
}

/** @param {string} database @param {string} sql */
function d1(database, sql) {
  const file = join(directory, 'statement.sql');
  writeFileSync(file, sql, { mode: 0o600 });
  return wrangler(['d1', 'execute', database, '--remote', '--yes', '--file', file]);
}

/** @param {string} database @param {string} table */
function hasTable(database, table) {
  const out = wrangler([
    'd1',
    'execute',
    database,
    '--remote',
    '--json',
    '--command',
    `SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`,
  ]);
  return JSON.parse(out)[0].results.length > 0;
}

/** @param {string} value */
function quote(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

/** New random secrets, kept between deploys so stored data stays readable. */
function secrets() {
  const path = join(directory, 'secrets.json');
  if (existsSync(path)) {
    // Secrets added after the first deploy are generated once and kept; nothing is replaced.
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (!value.STORE_SWEEP_SECRET) {
      value.STORE_SWEEP_SECRET = randomBytes(32).toString('base64url');
      writeFileSync(path, JSON.stringify(value, null, 2), { mode: 0o600 });
    }
    return value;
  }
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const value = {
    CLOUD_MASTER_KEY: randomBytes(32).toString('hex'),
    CLOUD_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    CLOUD_READ_SECRET: randomBytes(32).toString('base64url'),
    IDENTITY_SECRET: randomBytes(32).toString('base64url'),
    IMPORT_SECRET: randomBytes(32).toString('base64url'),
    STORE_SWEEP_SECRET: randomBytes(32).toString('base64url'),
    // Throwaway key so the identity server starts; Apple sign-in is not set up on staging.
    APPLE_AUTH_PRIVATE_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    APPLE_AUTH_TEAM_ID: 'STAGINGNA0',
    APPLE_AUTH_KEY_ID: 'STAGINGNA0',
    APPLE_AUTH_CLIENT_ID: 'staging.disabled',
    GITHUB_AUTH_CLIENT_ID: 'staging-disabled',
    GITHUB_AUTH_CLIENT_SECRET: 'staging-disabled',
  };
  writeFileSync(path, JSON.stringify(value, null, 2), { mode: 0o600 });
  return value;
}

/** The deploy fails without its queues, so they come first. */
function setUpQueues() {
  const listed = wrangler(['queues', 'list']);
  for (const { queue } of staging.queues.producers)
    if (!listed.includes(queue)) wrangler(['queues', 'create', queue]);
}

/** The family and sharing D1 (docs/cloud/eu-directory-plan.md) and the names, emails and sign-in
 * accounts (docs/cloud/identity-eu-plan.md) must be in the EU jurisdiction. Returns the name.
 * @param {string} binding */
function checkInEu(binding) {
  const database = staging.d1_databases.find((/** @type {any} */ d) => d.binding === binding);
  assert.ok(database, `${binding} is bound`);
  const info = JSON.parse(wrangler(['d1', 'info', database.database_name, '--json']));
  assert.equal(info.uuid, database.database_id, `${binding} id matches`);
  assert.equal(info.jurisdiction, 'eu', `${binding} is in the EU jurisdiction`);
  return String(database.database_name);
}

const identity = 'myself-md-staging-identity';
const identityD1 = wranglerD1(configPath);
/** Before the deploy that reads people from the EU database: its tables, and every existing
 * person's rows copied there (scripts/identity-split-data.js). */
async function preparePeopleInEu() {
  const people = checkInEu('IDENTITY_EU');
  d1(people, readFileSync('worker/identity-people.sql', 'utf8'));
  if (hasTable(identity, 'user'))
    console.log(
      'people copied to EU:',
      await copyPeople(identityD1.query(identity), identityD1.execute(people)),
    );
  return people;
}

async function setUpDatabases() {
  checkInEu('SHARING_DIRECTORY');
  // Idempotent (IF NOT EXISTS): the family and sharing tables in the EU database.
  d1('myself-md-staging-sharing-eu', readFileSync('worker/sharing-directory.sql', 'utf8'));
  if (!hasTable(identity, 'user')) d1(identity, readFileSync('worker/identity.sql', 'utf8'));
  // Rows the previous version wrote during the deploy, then the global rows become stand-ins.
  const people = await preparePeopleInEu();
  await scrubGlobal(
    identityD1.query(identity),
    identityD1.query(people),
    identityD1.execute(identity),
  );
  d1(identity, readFileSync('worker/migrations/reviewer-access.sql', 'utf8'));
  d1(identity, cloudAppClientsSql(origin));
  d1(identity, firstPartyClientsSql(origin));
  // Staging's second host, if HOSTS lists one (B6: staging-cloud.healthmd.app).
  for (const host of parseHosts(staging.vars.HOSTS, new URL(staging.vars.OAUTH_ISSUER).pathname)
    .hosts)
    d1(identity, hostClientsSql(host.origin));
  // The fictional reviewer is the only account that can sign in.
  const credentialsPath = join(directory, 'reviewer.json');
  if (!existsSync(credentialsPath)) {
    const password = randomBytes(18).toString('base64url');
    const hash = await hashPassword(password);
    const now = Date.now();
    d1(
      identity,
      [
        // The id-only stand-in (server/identity-split.js); the reviewer's details go to the EU.
        `INSERT OR IGNORE INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (${quote(reviewerUserId)},'',${quote(reviewerUserId)},1,${now},${now});`,
        `INSERT OR REPLACE INTO reviewer_access VALUES (${quote(reviewerUserId)},1,${Math.floor(now / 1000)});`,
      ].join('\n'),
    );
    d1(
      people,
      [
        `INSERT OR IGNORE INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (${quote(reviewerUserId)},'Synthetic tester',${quote(reviewerEmail)},1,${now},${now});`,
        `INSERT OR REPLACE INTO account (id,accountId,providerId,userId,password,createdAt,updatedAt) VALUES ('myselfmd-reviewer-credential',${quote(reviewerUserId)},'credential',${quote(reviewerUserId)},${quote(hash)},${now},${now});`,
      ].join('\n'),
    );
    writeFileSync(
      credentialsPath,
      JSON.stringify(
        {
          email: reviewerEmail,
          password,
          loginURL: `${staging.vars.OAUTH_ISSUER}/reviewer-login`,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
  }
  const directoryDb = 'myself-md-staging-directory';
  // Every statement is IF NOT EXISTS: applied on each deploy so new tables arrive with the code
  // that reads them (scripts/verify-cloud-staging.js checks the file stays idempotent).
  d1(directoryDb, readFileSync('worker/directory.sql', 'utf8'));
  wrangler(['d1', 'migrations', 'apply', 'myself-md-staging-analytics', '--remote']);
}

/** Every host staging answers on: workers.dev, then each HOSTS entry. */
const stagingHosts = [
  { origin, issuer: String(staging.vars.OAUTH_ISSUER), brand: 'myselfmd' },
  ...parseHosts(staging.vars.HOSTS, new URL(staging.vars.OAUTH_ISSUER).pathname).hosts,
];

async function smoke() {
  for (const host of stagingHosts) {
    // oxlint-disable-next-line no-await-in-loop -- one host at a time, in order
    const health = await fetch(`${host.origin}/health`);
    assert.equal(health.status, 200, `${host.origin} health ${health.status}`);
    // oxlint-disable-next-line no-await-in-loop -- in order
    const discovery = await fetch(`${host.issuer}/.well-known/openid-configuration`).then(
      (r) => /** @type {Promise<{issuer?:string}>} */ (r.json()),
    );
    assert.equal(discovery.issuer, host.issuer);
    // oxlint-disable-next-line no-await-in-loop -- in order
    const unauthenticated = await fetch(`${host.origin}/v1/connections`, { method: 'POST' });
    assert.equal(unauthenticated.status, 401, 'connect needs a sign-in token');
    // oxlint-disable-next-line no-await-in-loop -- in order
    const reviewer = await fetch(`${host.issuer}/reviewer-login`);
    assert.equal(reviewer.status, 200, 'synthetic sign-in page is up');
    console.log(`staging smoke passed: ${host.origin}`);
  }
}

/** Synthetic testers' own password (docs/cloud/staging.md): added to the kept secrets if missing
 * (nothing else in them changes), and handed to other sessions in a private file outside any
 * worktree, ~/.config/myself-md-staging/synthetic.json (0600). */
function syntheticTesters() {
  const path = join(directory, 'secrets.json');
  const kept = secrets();
  if (typeof kept.SYNTHETIC_PASSWORD !== 'string') {
    kept.SYNTHETIC_PASSWORD = randomBytes(24).toString('base64url');
    writeFileSync(path, JSON.stringify(kept, null, 2), { mode: 0o600 });
  }
  const shared = join(homedir(), '.config', 'myself-md-staging');
  mkdirSync(shared, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(shared, 'synthetic.json'),
    JSON.stringify(
      {
        loginURL: `${staging.vars.OAUTH_ISSUER}/reviewer-login`,
        usernames: 'tester-1 … tester-12 (tester-10, 11 and 12 are in the EU)',
        usernamePattern: '^tester-(1[0-2]|[1-9])$',
        password: kept.SYNTHETIC_PASSWORD,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
}

const command = process.argv[2];
checkIsolation();
if (command === 'deploy') {
  execFileSync('npm', ['run', 'dashboard:build'], { stdio: 'inherit' });
  const secretsFile = join(directory, 'secrets.json');
  syntheticTesters();
  const stripeKey = secrets().STRIPE_SECRET_KEY;
  // Staging may only ever hold Stripe test-mode keys (added by hand for the guardian card check).
  assert.ok(
    stripeKey === undefined || String(stripeKey).startsWith('sk_test_'),
    'staging refuses a Stripe key that is not test mode (sk_test_…)',
  );
  setUpQueues();
  // People are in the EU database before the version that reads them from there goes live.
  await preparePeopleInEu();
  // Durable Objects and buckets need the Worker; databases are set up before traffic matters.
  wrangler(['deploy', '--secrets-file', secretsFile]);
  await setUpDatabases();
  await smoke();
} else if (command === 'sweep') {
  await sweepStores(origin, String(secrets().STORE_SWEEP_SECRET));
} else if (command === 'check') {
  console.log('staging config is isolated from production');
} else if (command === 'smoke') {
  await smoke();
} else if (command === 'testers') {
  const kept = secrets();
  const buckets = Object.fromEntries(
    staging.r2_buckets.map((/** @type {any} */ bucket) => [bucket.binding, bucket]),
  );
  await stagingTesters(
    { origin, issuer: staging.vars.OAUTH_ISSUER, password: String(kept.SYNTHETIC_PASSWORD) },
    (region, key) => {
      const bucket = buckets[region === 'eu' ? 'CLOUD_EU' : 'CLOUD_US'];
      try {
        execFileSync(
          resolve('node_modules/.bin/wrangler'),
          [
            'r2',
            'object',
            'get',
            `${bucket.bucket_name}/${key}`,
            '--remote',
            '--pipe',
            ...(bucket.jurisdiction ? ['--jurisdiction', bucket.jurisdiction] : []),
            '--config',
            configPath,
          ],
          { stdio: ['ignore', 'ignore', 'ignore'] },
        );
        return true;
      } catch {
        return false;
      }
    },
  );
} else if (command === 'e2e') {
  await smoke();
  const reviewer = JSON.parse(readFileSync(join(directory, 'reviewer.json'), 'utf8'));
  // The same test account on each host, one after the other (they share the reserved days).
  for (const host of stagingHosts)
    // oxlint-disable-next-line no-await-in-loop -- the hosts share the reserved days
    await stagingEndToEnd({
      origin: host.origin,
      issuer: host.issuer,
      password: reviewer.password,
      brand: host.brand,
    });
} else {
  console.error('usage: node scripts/staging.js deploy|smoke|e2e|check');
  process.exitCode = 2;
}
