// Deploy the synthetic-data staging Worker (docs/cloud/staging.md).
//
//   node scripts/staging.js deploy   build, check isolation, set up databases, deploy, smoke test
//   node scripts/staging.js smoke    smoke test only
//   node scripts/staging.js check    isolation check only (CI)
//
// Secrets are generated on first use into .local/staging/ (ignored, mode 0600) and are new
// random values: nothing comes from production. The only sign-in is the fictional reviewer
// account, whose password is in .local/staging/reviewer.json.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hashPassword } from 'better-auth/crypto';
import { reviewerEmail, reviewerUserId } from '../server/reviewer.js';
import { cloudAppClientsSql } from '../server/cloud-app-clients.js';

const configPath = resolve('wrangler.staging.jsonc');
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
  assert.equal(staging.routes, undefined, 'staging has no routes (workers.dev only)');
  assert.equal(staging.triggers, undefined, 'staging runs no crons');
  assert.ok(!new URL(origin).hostname.endsWith('myself.md'), 'staging origin is not myself.md');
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
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const value = {
    CLOUD_MASTER_KEY: randomBytes(32).toString('hex'),
    CLOUD_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    CLOUD_READ_SECRET: randomBytes(32).toString('base64url'),
    IDENTITY_SECRET: randomBytes(32).toString('base64url'),
    IMPORT_SECRET: randomBytes(32).toString('base64url'),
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

async function setUpDatabases() {
  const identity = 'myself-md-staging-identity';
  if (!hasTable(identity, 'user')) d1(identity, readFileSync('worker/identity.sql', 'utf8'));
  d1(identity, readFileSync('worker/migrations/reviewer-access.sql', 'utf8'));
  d1(identity, cloudAppClientsSql(origin));
  // The fictional reviewer is the only account that can sign in.
  const credentialsPath = join(directory, 'reviewer.json');
  if (!existsSync(credentialsPath)) {
    const password = randomBytes(18).toString('base64url');
    const hash = await hashPassword(password);
    const now = Date.now();
    d1(
      identity,
      [
        `INSERT OR IGNORE INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (${quote(reviewerUserId)},'Synthetic tester',${quote(reviewerEmail)},1,${now},${now});`,
        `INSERT OR REPLACE INTO account (id,accountId,providerId,userId,password,createdAt,updatedAt) VALUES ('myselfmd-reviewer-credential',${quote(reviewerUserId)},'credential',${quote(reviewerUserId)},${quote(hash)},${now},${now});`,
        `INSERT OR REPLACE INTO reviewer_access VALUES (${quote(reviewerUserId)},1,${Math.floor(now / 1000)});`,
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
  if (!hasTable(directoryDb, 'cloud_accounts'))
    d1(directoryDb, readFileSync('worker/directory.sql', 'utf8'));
  wrangler(['d1', 'migrations', 'apply', 'myself-md-staging-analytics', '--remote']);
}

async function smoke() {
  const health = await fetch(`${origin}/health`);
  assert.equal(health.status, 200, `health ${health.status}`);
  const discovery = await fetch(
    `${staging.vars.OAUTH_ISSUER}/.well-known/openid-configuration`,
  ).then((r) => /** @type {Promise<{issuer?:string}>} */ (r.json()));
  assert.equal(discovery.issuer, staging.vars.OAUTH_ISSUER);
  const unauthenticated = await fetch(`${origin}/v1/connections`, { method: 'POST' });
  assert.equal(unauthenticated.status, 401, 'connect needs a sign-in token');
  const reviewer = await fetch(`${staging.vars.OAUTH_ISSUER}/reviewer-login`);
  assert.equal(reviewer.status, 200, 'synthetic sign-in page is up');
  console.log(`staging smoke passed: ${origin}`);
}

const command = process.argv[2];
checkIsolation();
if (command === 'deploy') {
  execFileSync('npm', ['run', 'dashboard:build'], { stdio: 'inherit' });
  const secretsFile = join(directory, 'secrets.json');
  secrets();
  // Durable Objects and buckets need the Worker; databases are set up before traffic matters.
  wrangler(['deploy', '--secrets-file', secretsFile]);
  await setUpDatabases();
  await smoke();
} else if (command === 'check') {
  console.log('staging config is isolated from production');
} else if (command === 'smoke') {
  await smoke();
} else {
  console.error('usage: node scripts/staging.js deploy|smoke|check');
  process.exitCode = 2;
}
