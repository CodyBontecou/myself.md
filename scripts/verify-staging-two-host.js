// staging:e2e on both staging hosts, rehearsed locally (docs/cloud/staging.md). The staging config
// (wrangler.staging.jsonc) runs in local workerd with its HOSTS and sign-in rows, the first host as
// 127.0.0.1 and the Health.md host as localhost (the sign-in server only allows http on loopback),
// and the same steps as `npm run staging:e2e` run on each: the fictional reviewer signs in, Health.md
// connects with a test purchase, uploads, dedupes, deletes and disconnects; screentime.md does its
// evening and morning on the first host and is refused on the Health.md host. Synthetic data only,
// nothing leaves this computer. Timings go to .perf/staging-two-host.json.
/* oxlint-disable no-await-in-loop -- one host at a time, in order */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { hashPassword } from 'better-auth/crypto';
import { cloudAppClientsSql } from '../server/cloud-app-clients.js';
import { hostClientsSql } from '../server/host-clients.js';
import { reviewerEmail, reviewerUserId } from '../server/reviewer.js';
import { firstPartyClientsSql } from './staging-clients.js';
import { stagingEndToEnd } from './staging-e2e.js';

const started = performance.now();
/** @type {Record<string, number>} */
const timings = {};
let begin = performance.now();

const port = await new Promise((done) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port: free } = /** @type {import('node:net').AddressInfo} */ (server.address());
    server.close(() => done(free));
  });
});
const realm = '/auth/realms/myselfmd';
const first = { origin: `http://127.0.0.1:${port}`, brand: 'myselfmd' };
const second = { origin: `http://localhost:${port}`, brand: 'healthmd' };
const directory = mkdtempSync(join(tmpdir(), 'staging-two-host-'));
const state = join(directory, 'state');
const configPath = join(directory, 'wrangler.json');
const log = join(directory, 'worker.log');
const output = openSync(log, 'a');

const config = JSON.parse(
  readFileSync('wrangler.staging.jsonc', 'utf8')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/,\s*([}\]])/g, '$1'),
);
// The staging second host, here on loopback; everything else as staging has it.
assert.match(config.vars.HOSTS, /^healthmd https:\/\/staging-cloud\.healthmd\.app$/);
delete config.routes;
config.main = resolve(config.main);
config.alias['node-fetch'] = resolve(config.alias['node-fetch']);
config.assets.directory = resolve(config.assets.directory);
for (const database of config.d1_databases)
  if (database.migrations_dir) database.migrations_dir = resolve(database.migrations_dir);
Object.assign(config.vars, {
  PUBLIC_URL: first.origin,
  AUTH_ORIGIN: first.origin,
  OAUTH_ISSUER: `${first.origin}${realm}`,
  ACCOUNT_NAMESPACE: `${first.origin}${realm}`,
  HOSTS: `healthmd ${second.origin}`,
  ALLOW_HTTP_DEV: '1',
});
writeFileSync(configPath, JSON.stringify(config));
const secret = () => randomBytes(32).toString('base64url');
const { privateKey } = await import('node:crypto').then((crypto) =>
  crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }),
);
writeFileSync(
  join(directory, '.dev.vars'),
  Object.entries({
    CLOUD_MASTER_KEY: randomBytes(32).toString('hex'),
    CLOUD_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    CLOUD_READ_SECRET: secret(),
    IDENTITY_SECRET: secret(),
    IMPORT_SECRET: secret(),
    STORE_SWEEP_SECRET: secret(),
    SYNTHETIC_PASSWORD: secret(),
    APPLE_AUTH_PRIVATE_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    APPLE_AUTH_TEAM_ID: 'STAGINGNA0',
    APPLE_AUTH_KEY_ID: 'STAGINGNA0',
    APPLE_AUTH_CLIENT_ID: 'staging.disabled',
    GITHUB_AUTH_CLIENT_ID: 'staging-disabled',
    GITHUB_AUTH_CLIENT_SECRET: 'staging-disabled',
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
/** @param {string} database @param {string} sql */
async function execute(database, sql) {
  const file = join(directory, 'statement.sql');
  writeFileSync(file, sql, { mode: 0o600 });
  await wrangler([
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
}
/** @param {string} binding */
const named = (binding) =>
  String(config.d1_databases.find((/** @type {any} */ d) => d.binding === binding).database_name);

// As staging.js deploy sets the databases up, with the reviewer as the only person.
const password = secret();
const now = Date.now();
const quote = (/** @type {string} */ value) => `'${value.replaceAll("'", "''")}'`;
await execute(named('IDENTITY'), readFileSync('worker/identity.sql', 'utf8'));
await execute(named('IDENTITY_EU'), readFileSync('worker/identity-people.sql', 'utf8'));
await execute(named('DIRECTORY'), readFileSync('worker/directory.sql', 'utf8'));
await execute(named('SHARING_DIRECTORY'), readFileSync('worker/sharing-directory.sql', 'utf8'));
await execute(
  named('ANALYTICS'),
  readFileSync('worker/analytics-migrations/0001_events.sql', 'utf8'),
);
await execute(
  named('IDENTITY'),
  [
    readFileSync('worker/migrations/reviewer-access.sql', 'utf8'),
    cloudAppClientsSql(first.origin),
    firstPartyClientsSql(first.origin),
    hostClientsSql(second.origin),
    `INSERT OR IGNORE INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (${quote(reviewerUserId)},'',${quote(reviewerUserId)},1,${now},${now});`,
    `INSERT OR REPLACE INTO reviewer_access VALUES (${quote(reviewerUserId)},1,${Math.floor(now / 1000)});`,
  ].join('\n'),
);
await execute(
  named('IDENTITY_EU'),
  [
    `INSERT OR IGNORE INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (${quote(reviewerUserId)},'Synthetic tester',${quote(reviewerEmail)},1,${now},${now});`,
    `INSERT OR REPLACE INTO account (id,accountId,providerId,userId,password,createdAt,updatedAt) VALUES ('myselfmd-reviewer-credential',${quote(reviewerUserId)},'credential',${quote(reviewerUserId)},${quote(await hashPassword(password))},${now},${now});`,
  ].join('\n'),
);
timings.setup = performance.now() - begin;

begin = performance.now();
const worker = spawn(
  resolve('node_modules/.bin/wrangler'),
  [
    'dev',
    '--ip',
    '127.0.0.1',
    '--port',
    String(port),
    '--config',
    configPath,
    '--persist-to',
    state,
  ],
  { stdio: ['ignore', output, output] },
);
try {
  for (let attempt = 0; ; attempt += 1) {
    const up = await fetch(`${first.origin}/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (up) break;
    assert.ok(attempt < 1200 && worker.exitCode === null, readFileSync(log, 'utf8').slice(-4000));
    await new Promise((done) => setTimeout(done, 100));
  }
  // A fresh identity database: one first signing key (docs/cloud/hosts.md).
  assert.equal((await fetch(`${first.origin}${realm}/protocol/openid-connect/certs`)).status, 200);
  timings.start = performance.now() - begin;

  for (const host of [first, second]) {
    begin = performance.now();
    await stagingEndToEnd({
      origin: host.origin,
      issuer: `${host.origin}${realm}`,
      password,
      brand: host.brand,
    });
    timings[host.brand] = performance.now() - begin;
  }
} finally {
  if (worker.exitCode === null) {
    worker.kill('SIGTERM');
    await once(worker, 'exit');
  }
  closeSync(output);
  mkdirSync('.local', { recursive: true });
  writeFileSync('.local/staging-two-host-worker.log', readFileSync(log));
  rmSync(directory, { recursive: true, force: true });
}

const total = performance.now() - started;
mkdirSync('.perf', { recursive: true });
writeFileSync(
  '.perf/staging-two-host.json',
  JSON.stringify({ at: new Date().toISOString(), total_ms: Math.round(total), timings }, null, 2),
);
console.log(
  `staging e2e on both hosts passed locally (${Math.round(total)} ms; ${Object.entries(timings)
    .map(([name, ms]) => `${name} ${Math.round(ms)} ms`)
    .join(', ')})`,
);
