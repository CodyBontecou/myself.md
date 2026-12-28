// The web app with its Worker on this computer, for timing it (scripts/measure-cloud-web.mjs) and
// for the Argent e2e tests (.argent/scripts/cloud-web-local-start.mjs). Synthetic reviewer only;
// nothing leaves this computer.
//
//   node scripts/cloud-web-local.js --port 4319 [--delay-series 2500] --ready <file>
//     Serves until SIGTERM: Health.md on http://localhost:<port>, myself.md on 127.0.0.1, through a
//     proxy that holds /api/cloud/series and /api/cloud/daily back by the given milliseconds (production takes seconds
//     there, so the tests can see the page while it loads). Writes {origin, password} to <file>
//     (0600) once it answers.
//   --sign-in-worker  sign-in runs in its own local Worker (worker/sign-in-worker.js) behind the
//     main Worker's AUTH_SERVICE binding, as in production (docs/cloud/sign-in-worker.md).
/* oxlint-disable no-await-in-loop -- polls until the Worker answers */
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
import { request, createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { hashPassword } from 'better-auth/crypto';
import { cloudAppClientsSql } from '../server/cloud-app-clients.js';
import { hostClientsSql } from '../server/host-clients.js';
import { reviewerEmail, reviewerUserId } from '../server/reviewer.js';
import { firstPartyClientsSql } from './staging-clients.js';

/** A .dev.vars file (0600). @param {string} path @param {Record<string, string>} values */
const writeVars = (path, values) =>
  writeFileSync(
    path,
    Object.entries(values)
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join('\n'),
    { mode: 0o600 },
  );

const secret = () => randomBytes(32).toString('base64url');
const quote = (/** @type {string} */ value) => `'${value.replaceAll("'", "''")}'`;

/** A free loopback port. @returns {Promise<number>} */
const freePort = () =>
  new Promise((done) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = /** @type {import('node:net').AddressInfo} */ (server.address());
      server.close(() => done(free));
    });
  });

/**
 * The staging config in local workerd (as verify-staging-two-host.js runs it): myself.md on
 * 127.0.0.1, Health.md on localhost, the synthetic reviewer as the only person, with a password
 * generated for this run. `publicPort`: the port the browser uses, when a proxy stands in front
 * (serve below); the Worker then listens on another. `signInWorker`: sign-in runs in a second
 * local Worker reached through AUTH_SERVICE, with only the sign-in databases and secrets; `'down'`
 * binds AUTH_SERVICE to a Worker that isn't running, to check that sign-in then fails closed.
 * @param {{publicPort?:number, signInWorker?:boolean|'down'}} [options]
 */
export async function startLocalWorker({ publicPort, signInWorker = false } = {}) {
  const port = await freePort();
  const shown = publicPort ?? port;
  const realm = '/auth/realms/myselfmd';
  const first = `http://127.0.0.1:${shown}`;
  const second = `http://localhost:${shown}`;
  const directory = mkdtempSync(join(tmpdir(), 'cloud-web-local-'));
  const state = join(directory, 'state');
  const configPath = join(directory, 'wrangler.json');
  const log = join(directory, 'worker.log');
  const output = openSync(log, 'a');
  const config = JSON.parse(
    readFileSync('wrangler.staging.jsonc', 'utf8')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,\s*([}\]])/g, '$1'),
  );
  delete config.routes;
  config.main = resolve(config.main);
  config.alias['node-fetch'] = resolve(config.alias['node-fetch']);
  config.assets.directory = resolve(config.assets.directory);
  for (const database of config.d1_databases)
    if (database.migrations_dir) database.migrations_dir = resolve(database.migrations_dir);
  Object.assign(config.vars, {
    PUBLIC_URL: first,
    AUTH_ORIGIN: first,
    OAUTH_ISSUER: `${first}${realm}`,
    ACCOUNT_NAMESPACE: `${first}${realm}`,
    HOSTS: `healthmd ${second}`,
    ALLOW_HTTP_DEV: '1',
  });
  /** @type {string[]} */
  const extraConfigs = [];
  if (signInWorker) {
    config.services = [{ binding: 'AUTH_SERVICE', service: 'local-sign-in' }];
    if (signInWorker === true) {
      // Its own folder, so it reads only its own .dev.vars (written below).
      const auth = JSON.parse(
        readFileSync('wrangler.auth.jsonc', 'utf8')
          .replace(/^\s*\/\/.*$/gm, '')
          .replace(/,\s*([}\]])/g, '$1'),
      );
      const wanted = new Set(auth.d1_databases.map((/** @type {any} */ d) => d.binding));
      const signInConfig = {
        name: 'local-sign-in',
        main: resolve(auth.main),
        compatibility_date: config.compatibility_date,
        compatibility_flags: config.compatibility_flags,
        alias: config.alias,
        vars: config.vars,
        d1_databases: config.d1_databases.filter((/** @type {any} */ d) => wanted.has(d.binding)),
      };
      mkdirSync(join(directory, 'sign-in'));
      const signInPath = join(directory, 'sign-in', 'wrangler.json');
      writeFileSync(signInPath, JSON.stringify(signInConfig));
      extraConfigs.push(signInPath);
    }
  }
  writeFileSync(configPath, JSON.stringify(config));
  const { privateKey } = await import('node:crypto').then((crypto) =>
    crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }),
  );
  const devVars = /** @type {Record<string, string>} */ ({
    CLOUD_MASTER_KEY: randomBytes(32).toString('hex'),
    CLOUD_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    CLOUD_READ_SECRET: secret(),
    IDENTITY_SECRET: secret(),
    IMPORT_SECRET: secret(),
    STORE_SWEEP_SECRET: secret(),
    SYNTHETIC_PASSWORD: secret(),
    APPLE_AUTH_PRIVATE_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    APPLE_AUTH_TEAM_ID: 'MEASURENA0',
    APPLE_AUTH_KEY_ID: 'MEASURENA0',
    APPLE_AUTH_CLIENT_ID: 'measure.disabled',
    GITHUB_AUTH_CLIENT_ID: 'measure-disabled',
    GITHUB_AUTH_CLIENT_SECRET: 'measure-disabled',
  });
  writeVars(join(directory, '.dev.vars'), devVars);
  // The sign-in Worker gets only the sign-in secrets, with the same values (the main Worker checks
  // the signed login query the sign-in Worker makes, with the same IDENTITY_SECRET).
  for (const path of extraConfigs)
    writeVars(
      join(path, '..', '.dev.vars'),
      Object.fromEntries(
        Object.entries(devVars).filter(([key]) =>
          /^(IDENTITY_SECRET|(APPLE|GITHUB|GOOGLE)_AUTH_|SYNTHETIC_PASSWORD$)/.test(key),
        ),
      ),
    );
  /** @param {string[]} args */
  const wrangler = async (args) => {
    const command = spawn(resolve('node_modules/.bin/wrangler'), args, {
      stdio: ['ignore', output, output],
    });
    const [code] = await once(command, 'exit');
    assert.equal(code, 0, readFileSync(log, 'utf8').slice(-3000));
  };
  /** @param {string} binding */
  const named = (binding) =>
    String(
      config.d1_databases.find((/** @type {{binding:string}} */ d) => d.binding === binding)
        .database_name,
    );
  /** @param {string} database @param {string} sql */
  const execute = async (database, sql) => {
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
  };
  const password = secret();
  const now = Date.now();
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
      cloudAppClientsSql(first),
      firstPartyClientsSql(first),
      hostClientsSql(second),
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
      ...extraConfigs.flatMap((path) => ['--config', path]),
      '--persist-to',
      state,
    ],
    { stdio: ['ignore', output, output] },
  );
  for (let attempt = 0; ; attempt += 1) {
    const up = await fetch(`http://127.0.0.1:${port}/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (up) break;
    assert.ok(attempt < 1200 && worker.exitCode === null, readFileSync(log, 'utf8').slice(-4000));
    await new Promise((done) => setTimeout(done, 100));
  }
  // A fresh identity database: one first signing key (docs/cloud/hosts.md). Not with the
  // sign-in Worker down: there, sign-in is meant to fail.
  if (signInWorker !== 'down')
    assert.equal(
      (await fetch(`http://127.0.0.1:${port}${realm}/protocol/openid-connect/certs`)).status,
      200,
    );
  return {
    origin: second,
    port,
    password,
    async stop() {
      if (worker.exitCode === null) {
        worker.kill('SIGTERM');
        await once(worker, 'exit');
      }
      closeSync(output);
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

/** Serve on `port` through a proxy that keeps the Host header (the Worker tells its hosts apart
 * by it) and holds /api/cloud/series and /api/cloud/daily back by `delay` ms. @param {number} port @param {number} delay
 * @param {string} ready @param {boolean} [signInWorker] */
async function serve(port, delay, ready, signInWorker = false) {
  const worker = await startLocalWorker({ publicPort: port, signInWorker });
  const proxy = createHttpServer((incoming, outgoing) => {
    const forward = () => {
      const upstream = request(
        {
          host: '127.0.0.1',
          port: worker.port,
          path: incoming.url,
          method: incoming.method,
          headers: incoming.headers,
        },
        (answer) => {
          outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(outgoing);
        },
      );
      upstream.on('error', () => outgoing.destroy());
      incoming.pipe(upstream);
    };
    if (/^\/api\/cloud\/(?:series|daily)\?/.test(incoming.url ?? '')) setTimeout(forward, delay);
    else forward();
  });
  await new Promise((done) => {
    proxy.listen(port, '127.0.0.1', () => done(undefined));
  });
  writeFileSync(ready, JSON.stringify({ origin: worker.origin, password: worker.password }), {
    mode: 0o600,
  });
  const stop = async () => {
    proxy.close();
    await worker.stop();
    rmSync(ready, { force: true });
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop());
  process.on('SIGINT', () => void stop());
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      port: { type: 'string', default: '4319' },
      'delay-series': { type: 'string', default: '0' },
      ready: { type: 'string' },
      'sign-in-worker': { type: 'boolean', default: false },
    },
  });
  assert.ok(values.ready, '--ready <file>');
  await serve(
    Number(values.port),
    Number(values['delay-series']),
    values.ready,
    values['sign-in-worker'],
  );
}
