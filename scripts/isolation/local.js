// A local Worker for the isolation suite: `wrangler dev` with the production entry point, fixture
// OAuth keys and test purchases. For writing cases; the gate runs against staging
// (docs/cloud/isolation-report.md), because a local run signs its own tokens.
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
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { fakeStripe } from './fake-stripe.js';

/** @typedef {'health_md'|'whereday'|'screentime_md'|'web'|'assistant'|'chatgpt'} ClientKind */
/** @typedef {{client:string, redirect:string, scope:string, resource?:string}} OAuthClient */
/**
 * The real sign-in server, step by step.
 * @typedef {{
 *   clients: Record<ClientKind, OAuthClient>,
 *   code(person: string, client: OAuthClient): Promise<{code:string|null, verifier:string, why:string, consented:boolean}>,
 *   register(name: string): Promise<OAuthClient>,
 *   redeem(form: Record<string, string>): Promise<{status:number, value:any}>,
 * }} OAuth
 */
/**
 * Where the suite runs. `token` signs a person in for one client and returns an access token
 * (locally, `on` signs it as another host's sign-in server would: its issuer, its resource),
 * `enroll` assigns them an account, `forget` drops a deleted account's sign-in,
 * and `pay` tries to pay a guardian's card check with a test card. `hold` (local only) stops the
 * deletes of the store with this device name after that many more steps; 'fail' makes the delete
 * that is next fail at every step, and no other; 'after' stops a step once its work is saved; null lets them go on.
 * `list` puts an account on the family beta allowlist, or takes it off.
 * `accessEnded` (local only) runs the daily access-ended step (worker/cloud/access-ended.js) at
 * `now` for the given accounts and returns its counts.
 * `outside` (local only) lists the hosts the Worker tried to reach beyond this computer.
 * `readLog` and `stored` (local only, for measure-delete.js) read the Worker's log so far, and
 * whether a stored file is still there.
 * `secondHost` (local only) is the Worker's second hostname (docs/cloud/hosts.md): sign a token
 * `on` it, and send `headers` with a request to have the Worker see it arrive there.
 * @typedef {{
 *   origin: string,
 *   local: boolean,
 *   token(person: string, client: ClientKind, on?: {origin:string, issuer:string}, clientId?: string): Promise<string>,
 *   headers(country: string): Record<string, string>,
 *   enroll(person: string, country: string): void,
 *   forget(person: string): void,
 *   oauth: OAuth | null,
 *   pay(checkout: string, card: 'good' | 'declined'): Promise<void>,
 *   hold: ((device: string, steps: number | 'fail' | 'after' | null) => Promise<void>) | null,
 *   list(accountId: string, on: boolean): Promise<void>,
 *   accessEnded?: (now: number, accounts: string[]) => Promise<Record<string, number>>,
 *   outside: (() => Promise<string[]>) | null,
 *   readLog?: () => string,
 *   stored?: (region: 'us' | 'eu', key: string) => Promise<boolean>,
 *   secondHost: {origin:string, issuer:string, headers:Record<string,string>} | null,
 *   close(): Promise<void>,
 * }} Target
 */

/** @type {Record<ClientKind, string>} */
const clients = {
  health_md: 'healthmd-phone',
  whereday: 'whereday-phone',
  screentime_md: 'screentime-phone',
  web: 'myselfmd-dashboard',
  assistant: 'isolation-assistant',
  chatgpt: 'isolation-chatgpt',
};

/** @param {import('node:http').Server} server */
async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

/** @param {string} path */
const jsonc = (path) =>
  JSON.parse(
    readFileSync(path, 'utf8')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,\s*([}\]])/g, '$1'),
  );
const secret = () => randomBytes(32).toString('hex');

/** A free port can be taken before the Worker binds it (parallel runs); then start on another.
 * @param {boolean} models whether "Ask your data" and weekly insights are on
 * @param {Record<string, string>} [vars] extra Worker variables @param {number} [tries] @returns {Promise<Target>} */
export async function localTarget(models, vars = {}, tries = 3) {
  try {
    return await start(models, vars);
  } catch (error) {
    if (tries > 1 && String(error).includes('Address already in use'))
      return localTarget(models, vars, tries - 1);
    throw error;
  }
}

/** @param {boolean} models @param {Record<string, string>} vars @returns {Promise<Target>} */
async function start(models, vars) {
  mkdirSync('.local', { recursive: true });
  const directory = mkdtempSync(resolve('.local/isolation-'));
  const state = join(directory, 'state');
  const configPath = join(directory, 'wrangler.json');
  const logPath = join(directory, 'runtime.log');
  const output = openSync(logPath, 'a');
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = Object.assign(await exportJWK(publicKey), { kid: 'fixture' });
  const identity = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ keys: [jwk] }));
  });
  const issuer = `http://127.0.0.1:${await listen(identity)}/auth/realms/myselfmd`;
  const stripe = fakeStripe();
  const stripeOrigin = `http://127.0.0.1:${await listen(stripe.server)}`;
  const probe = createServer();
  const port = await listen(probe);
  await new Promise((closed) => probe.close(closed));
  const origin = `http://127.0.0.1:${port}`;

  const config = jsonc('wrangler.jsonc');
  // Production has no insights queue yet; staging's runs here in local workerd.
  config.queues = jsonc('wrangler.staging.jsonc').queues;
  // The production entry point, with calls to Stripe sent to the fake one, and deletes that a case
  // can stop between steps (`hold`). Only this generated file can do that, never the product.
  const entry = join(directory, 'entry.js');
  const production = JSON.stringify(resolve('worker/index.js'));
  writeFileSync(
    entry,
    `import worker, { CloudStore as Store } from ${production};
import { sweepAccessEnded } from ${JSON.stringify(resolve('worker/cloud/access-ended.js'))};
export * from ${production};
const held = new Map();
export class CloudStore extends Store {
  async deleteJobStep(...input) {
    const devices = this.sql.exec('SELECT device_name FROM connections').toArray();
    const name = devices.map((row) => String(row.device_name)).find((device) => held.has(device));
    if (name === undefined) return super.deleteJobStep(...input);
    const left = held.get(name);
    if (left === 'after') {
      const done = await super.deleteJobStep(...input);
      while (held.get(name) === 'after') await new Promise((next) => setTimeout(next, 50));
      return done;
    }
    if (left === 'fail') held.set(name, 'fail ' + input[0]);
    if (held.get(name) === 'fail ' + input[0]) throw new Error('A step that always fails.');
    if (typeof held.get(name) === 'string') return super.deleteJobStep(...input);
    if (left > 0) {
      held.set(name, left - 1);
      return super.deleteJobStep(...input);
    }
    await new Promise((done) => setTimeout(done, 100));
  }
}
const real = globalThis.fetch;
const outside = [];
globalThis.fetch = async (input, init) => {
  const to =
    typeof input === 'string'
      ? input.replace(/^https:\\/\\/api\\.stripe\\.com/, ${JSON.stringify(stripeOrigin)})
      : input;
  const { hostname } = new URL(to instanceof Request ? to.url : to);
  if (hostname === '127.0.0.1') return real(to, init);
  // Nothing leaves this computer; a case reads where it wanted to go.
  outside.push(hostname);
  return new Response('{}', { status: 400, headers: { 'Content-Type': 'application/json' } });
};
export default {
  ...worker,
  async fetch(request, ...rest) {
    // A request for the second host (fetch can't set Host): the Worker sees it arrive there.
    const routed = request.headers.get('x-isolation-host');
    if (routed) {
      const url = new URL(request.url);
      url.hostname = routed;
      url.port = '';
      request = new Request(url, request);
    }
    const { pathname } = new URL(request.url);
    if (pathname === '/isolation/outside') return Response.json(outside);
    if (pathname === '/isolation/stored') {
      const { region, key } = await request.json();
      const bucket = region === 'eu' ? rest[0].CLOUD_EU : rest[0].CLOUD_US;
      return Response.json((await bucket.head(key)) !== null);
    }
    if (pathname === '/isolation/access-ended') {
      // The daily run at a chosen time, switched on, for the case's own accounts only.
      const { now, accounts } = await request.json();
      const env = { ...rest[0], CLOUD_ACCESS_ENDED: 'on' };
      return Response.json(await sweepAccessEnded(env, now, accounts));
    }
    if (pathname === '/isolation/list') {
      const { accountId, on } = await request.json();
      await rest[0].DIRECTORY.prepare(
        on
          ? 'INSERT INTO beta_accounts(account_id,added) VALUES(?,0)'
          : 'DELETE FROM beta_accounts WHERE account_id=?',
      ).bind(accountId).run();
      return new Response(null, { status: 204 });
    }
    if (pathname !== '/isolation/hold') return worker.fetch(request, ...rest);
    const { device, steps } = await request.json();
    if (steps === null) held.delete(device);
    else held.set(device, steps);
    return new Response(null, { status: 204 });
  },
};
`,
  );
  config.main = entry;
  config.alias['node-fetch'] = resolve('worker/node-fetch.js');
  config.assets.directory = resolve('dashboard/dist');
  delete config.routes;
  Object.assign(config.vars, {
    PUBLIC_URL: origin,
    PUBLIC_URL_ALIASES: '',
    OAUTH_ISSUER: issuer,
    ACCOUNT_NAMESPACE: 'https://myself.example/auth/realms/test',
    AUTH_ORIGIN: origin,
    ALLOW_HTTP_DEV: '1',
    IDENTITY_ENABLED: '0',
    // What opens the synthetic-only insight run; vars, as only listed secrets are loaded.
    SYNTHETIC_LOGIN_ENABLED: '1',
    SYNTHETIC_PASSWORD: secret(),
    // Off, as people get it: with a key in place, so that only the switch keeps a model from
    // being asked. The key is no real one, and the request wouldn't leave this computer.
    ...(models
      ? { MODEL_STAND_IN: '1', IN_APP_AGENT_ENABLED: '1' }
      : { ANTHROPIC_API_KEY: 'not-a-key' }),
    // A second hostname, as production will have cloud.healthmd.app (docs/cloud/hosts.md).
    HOSTS: 'healthmd http://cloud.test',
    STRIPE_SECRET_KEY: 'sk_test_fake',
    STRIPE_WEBHOOK_SECRET: 'whsec_fake',
    ...vars,
  });
  writeFileSync(configPath, JSON.stringify(config));
  writeFileSync(
    join(directory, '.dev.vars'),
    `IDENTITY_SECRET=${secret()}\nCLOUD_ENCRYPTION_KEY=${secret()}\nCLOUD_MASTER_KEY=${secret()}\nIMPORT_SECRET=${secret()}\n`,
    { mode: 0o600 },
  );
  const binary = resolve('node_modules/.bin/wrangler');
  const common = ['--config', configPath, '--persist-to', state];
  for (const [database, file] of [
    ['myself-md-directory', 'worker/directory.sql'],
    ['myself-md-analytics', 'worker/analytics-migrations/0001_events.sql'],
    ['myself-md-identity', 'worker/identity.sql'],
    // As in production. Empty: the suite signs its own tokens, so nobody has sign-in details here.
    ['myself-md-identity-eu', 'worker/identity-people.sql'],
  ]) {
    const child = spawn(
      binary,
      ['d1', 'execute', String(database), '--local', '--file', resolve(String(file)), ...common],
      { stdio: ['ignore', output, output] },
    );
    // oxlint-disable-next-line no-await-in-loop -- one writer at a time for local D1
    const [code] = await once(child, 'exit');
    assert.equal(code, 0, readFileSync(logPath, 'utf8').slice(-2000));
  }
  const worker = spawn(binary, ['dev', '--port', String(port), ...common], {
    stdio: ['ignore', output, output],
  });
  const close = async () => {
    if (worker.exitCode === null) {
      worker.kill('SIGTERM');
      await once(worker, 'exit');
    }
    await new Promise((closed) => identity.close(closed));
    await new Promise((closed) => stripe.server.close(closed));
    closeSync(output);
    writeFileSync('.local/isolation-worker.log', readFileSync(logPath));
    rmSync(directory, { recursive: true, force: true });
  };
  /** @param {number} attempts @returns {Promise<void>} */
  const ready = async (attempts) => {
    if (
      await fetch(`${origin}/health`).then(
        (response) => response.ok,
        () => false,
      )
    )
      return;
    if (!attempts || worker.exitCode !== null)
      throw new Error(readFileSync(logPath, 'utf8').slice(-4000));
    await new Promise((done) => setTimeout(done, 100));
    await ready(attempts - 1);
  };
  try {
    await ready(600);
  } catch (error) {
    await close();
    throw error;
  }
  return {
    origin,
    local: true,
    secondHost: {
      origin: 'http://cloud.test',
      issuer: 'http://cloud.test/auth/realms/myselfmd',
      headers: { 'x-isolation-host': 'cloud.test' },
    },
    close,
    enroll: () => {},
    forget: () => {},
    oauth: null,
    pay: stripe.pay,
    hold: async (device, steps) => {
      const answer = await fetch(`${origin}/isolation/hold`, {
        method: 'POST',
        body: JSON.stringify({ device, steps }),
      });
      assert.equal(answer.status, 204);
    },
    accessEnded: async (now, accounts) => {
      const answer = await fetch(`${origin}/isolation/access-ended`, {
        method: 'POST',
        body: JSON.stringify({ now, accounts }),
      });
      assert.equal(answer.status, 200, await answer.clone().text());
      return /** @type {Promise<Record<string, number>>} */ (answer.json());
    },
    list: async (accountId, on) => {
      const answer = await fetch(`${origin}/isolation/list`, {
        method: 'POST',
        body: JSON.stringify({ accountId, on }),
      });
      assert.equal(answer.status, 204);
    },
    outside: async () =>
      /** @type {Promise<string[]>} */ ((await fetch(`${origin}/isolation/outside`)).json()),
    readLog: () => readFileSync(logPath, 'utf8'),
    stored: async (region, key) =>
      /** @type {Promise<boolean>} */ (
        (
          await fetch(`${origin}/isolation/stored`, {
            method: 'POST',
            body: JSON.stringify({ region, key }),
          })
        ).json()
      ),
    headers: (country) => ({ 'x-myselfmd-test-country': country }),
    // `clientId` (local only) signs as another first-party client with `client`'s scope and
    // audience, e.g. the myself.md phone app (myselfmd-phone) for a phone pairing.
    token: (person, client, on = { origin, issuer }, clientId = clients[client]) => {
      const reads = client === 'web' || client === 'assistant' || client === 'chatgpt';
      const opens = client === 'chatgpt' ? 'mcp/chatgpt' : reads ? 'mcp' : 'v1';
      return new SignJWT({
        scope: reads ? 'myselfmd' : 'myselfmd.connect',
        azp: clientId,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
        .setIssuer(on.issuer)
        .setAudience(`${on.origin}/${opens}`)
        .setSubject(person)
        .setIssuedAt()
        .setExpirationTime('30m')
        .sign(privateKey);
    },
  };
}
