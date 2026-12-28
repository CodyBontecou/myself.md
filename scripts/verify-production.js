// The last step of the production runbook: is the Worker that just went live the one we meant to
// ship, with every test switch off? It only reads. It never signs in, never sends a credential,
// touches no account, and sends GET requests only, apart from two POSTs with an empty body that
// must be refused for want of a sign-in, before anything is read or stored.
//
//   node scripts/verify-production.js                       myself.md, against wrangler.jsonc
//   node scripts/verify-production.js --base <url> --config wrangler.staging.jsonc
//                                                           staging, to try the check itself
//   --apps <ids>      the app clients that must be able to sign in, separated by commas, instead of
//                     the ones that are live now; the other apps must be refused
//   --skip-settings   only the HTTPS part, on a computer without access to the Cloudflare account
//   --auth-config <path>  the sign-in Worker's config (docs/cloud/sign-in-worker.md), when the
//                     main config binds AUTH_SERVICE (beta-release.js writes it next to wrangler.json)
//
// The settings are read with `wrangler versions view`. Names are printed, never values.
// Exit 0: everything passed; 1: something didn't.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { cloudAppClientIds, cloudAppClients } from '../server/cloud-app-clients.js';
import { routes } from './isolation/routes.js';

const { values: options } = parseArgs({
  options: {
    base: { type: 'string', default: 'https://myself.md' },
    config: { type: 'string', default: 'wrangler.jsonc' },
    // Health.md went first (2026-12-24); Whereday and screentime.md joined 2026-12-25 (owner).
    apps: {
      type: 'string',
      default: 'healthmd-phone,whereday-phone,screentime-phone,screentime-desktop',
    },
    'skip-settings': { type: 'boolean', default: false },
    'auth-config': { type: 'string' },
  },
});
const origin = new URL(options.base).origin;
const liveApps = options.apps.split(',').map((id) => id.trim());
const issuer = `${origin}/auth/realms/myselfmd`;
const config = JSON.parse(
  readFileSync(resolve(options.config), 'utf8')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/,\s*([}\]])/g, '$1'),
);
/** The sign-in Worker, when the main Worker binds it (docs/cloud/sign-in-worker.md). */
const authBinding = (config.services ?? []).find(
  (/** @type {{binding:string}} */ s) => s.binding === 'AUTH_SERVICE',
);
const authConfig = options['auth-config']
  ? JSON.parse(
      readFileSync(resolve(options['auth-config']), 'utf8')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/,\s*([}\]])/g, '$1'),
    )
  : null;
/** Secrets the sign-in Worker may hold: what it requires, and Health.md's optional sign-in ones. */
const authAllowedSecrets = new Set([
  ...(authConfig?.secrets?.required ?? []),
  'HEALTHMD_APPLE_AUTH_CLIENT_ID',
  'HEALTHMD_GITHUB_AUTH_CLIENT_ID',
  'HEALTHMD_GITHUB_AUTH_CLIENT_SECRET',
]);
/** Only for staging or local tests; in production each must be missing or not "1". */
const testSwitches = [
  'ALLOW_HTTP_DEV',
  'CLOUD_TEST_PURCHASES',
  'CLOUD_TEST_ROUTES',
  'COST_TRACE',
  'IN_APP_AGENT_ENABLED',
  'MIGRATION_ENABLED',
  'MODEL_STAND_IN',
  'STORE_SWEEP_ENABLED',
  'SYNTHETIC_LOGIN_ENABLED',
];
/** Must not exist at all: test limits, and what the beta runs without (docs/cloud/staging.md). */
const absent = [
  'ANTHROPIC_API_KEY',
  'CLOUD_TEST_HISTORY_DAYS',
  'INSIGHTS_QUEUE',
  'SIGN_IN_RATE_LIMIT',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'SYNTHETIC_PASSWORD',
];

/** @type {{name:string, error:string|null}[]} */
const results = [];
/** @param {string} name @param {() => Promise<void>|void} run */
async function check(name, run) {
  /** @type {string|null} */
  let error = null;
  try {
    await run();
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message : String(thrown);
  }
  results.push({ name, error });
}

/** Anything but a GET is one of the two requests that must be refused. Nothing carries a
 * credential or a body. @param {string} path @param {'GET'|'POST'} [method] */
async function send(path, method = 'GET') {
  assert.ok(method === 'GET' || ['/v1/connections', '/mcp'].includes(path), 'this only reads');
  const url = new URL(path, origin);
  assert.equal(url.origin, origin, 'only the Worker being checked');
  const response = await fetch(url, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  /** @type {any} */
  let value = null;
  try {
    value = JSON.parse(text);
  } catch {
    // A page, not JSON.
  }
  const headers = [...response.headers.values()].join('\n');
  for (const [, other] of `${text}\n${headers}`.matchAll(/https?:\/\/([a-z0-9.-]*workers\.dev)/gi))
    assert.equal(other, url.host, `${path} names another Worker`);
  return { status: response.status, headers: response.headers, text, value };
}

const wrangler = promisify(execFile);
/** What Cloudflare says about this Worker. Two commands exist here, and both only read.
 * @param {['deployments', 'status']|['versions', 'view', string]} command @returns {Promise<any>} */
async function settings(command, configPath = options.config) {
  const { stdout } = await wrangler(resolve('node_modules/.bin/wrangler'), [
    ...command,
    '--config',
    resolve(configPath),
    '--json',
  ]);
  return JSON.parse(stdout);
}

/** One read from the Cloudflare API with wrangler's own sign-in (placement and workers.dev
 * aren't in `versions view`). @param {string} path @returns {Promise<any>} */
async function cloudflare(path) {
  const { stdout } = await wrangler(resolve('node_modules/.bin/wrangler'), ['auth', 'token']);
  const token = stdout.trim().split('\n').pop() ?? '';
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${config.account_id}/workers/scripts/${path}`,
    { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) },
  );
  const body = /** @type {any} */ (await response.json());
  assert.ok(body.success, `${path}: ${JSON.stringify(body.errors ?? []).slice(0, 200)}`);
  return body.result;
}

/** The sign-in Worker: bound by the main Worker, placed next to its databases, unreachable
 * otherwise, and holding only what sign-in needs. @param {Map<string, any>} mainBindings */
async function signInWorkerChecks(mainBindings) {
  await check('sign-in runs in its own Worker, through the service binding only', async () => {
    assert.ok(authConfig, '--auth-config names the sign-in Worker config');
    const bound = mainBindings.get('AUTH_SERVICE');
    assert.equal(bound?.type, 'service', 'AUTH_SERVICE is a service binding');
    assert.equal(bound.service, authConfig.name, 'it names the sign-in Worker');
    const subdomain = await cloudflare(`${authConfig.name}/subdomain`);
    assert.equal(subdomain.enabled, false, 'no workers.dev address');
    const placed = await cloudflare(`${authConfig.name}/settings`);
    assert.deepEqual(placed.placement, authConfig.placement, 'placed next to its databases');
  });
  if (!authConfig) return;
  await check('the sign-in Worker holds only the sign-in databases and secrets', async () => {
    const { versions } = await settings(['deployments', 'status'], options['auth-config']);
    assert.deepEqual(
      versions.map((/** @type {any} */ version) => version.percentage),
      [100],
    );
    const live = await settings(
      ['versions', 'view', versions[0].version_id],
      options['auth-config'],
    );
    notes.push(`sign-in Worker ${authConfig.name} version ${versions[0].version_id}`);
    const bindings = /** @type {any[]} */ (live.resources.bindings);
    const databases = new Set(
      bindings.filter((b) => b.type === 'd1').map((b) => `${b.name} ${b.database_id}`),
    );
    assert.deepEqual(
      databases,
      new Set(
        authConfig.d1_databases.map((/** @type {any} */ d) => `${d.binding} ${d.database_id}`),
      ),
      'IDENTITY, IDENTITY_EU and DIRECTORY only',
    );
    const other = bindings.filter(
      (b) => !['d1', 'plain_text', 'secret_text', 'json'].includes(b.type),
    );
    assert.deepEqual(
      other.map((b) => `${b.name} ${b.type}`),
      [],
      'no stores, buckets, queues or services',
    );
    const secrets = bindings.filter((b) => b.type === 'secret_text').map((b) => b.name);
    assert.ok(!secrets.includes('CLOUD_MASTER_KEY'), 'never CLOUD_MASTER_KEY');
    assert.deepEqual(
      secrets.filter((name) => !authAllowedSecrets.has(name)),
      [],
      'only sign-in secrets',
    );
    assert.deepEqual(
      (authConfig.secrets?.required ?? []).filter(
        (/** @type {string} */ n) => !secrets.includes(n),
      ),
      [],
      'every sign-in secret is set',
    );
    const variables = new Map(
      bindings.filter((b) => b.type === 'plain_text').map((b) => [b.name, b.text]),
    );
    const wrong = Object.keys(config.vars).filter(
      (name) => variables.get(name) !== config.vars[name],
    );
    assert.deepEqual(wrong, [], 'the same variables as the main Worker');
  });
}

async function httpChecks() {
  await Promise.all([
    check('health answers, from Cloudflare', async () => {
      const { status, value } = await send('/health');
      assert.deepEqual([status, value], [200, { ok: true, platform: 'cloudflare' }]);
    }),
    check('sign-in discovery names this origin only', async () => {
      const paths = [
        '/.well-known/oauth-authorization-server',
        '/auth/realms/myselfmd/.well-known/openid-configuration',
      ];
      for (const { status, value } of await Promise.all(paths.map((path) => send(path)))) {
        assert.equal(status, 200);
        assert.equal(value.issuer, issuer);
        for (const key of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'])
          assert.ok(String(value[key]).startsWith(`${issuer}/`), key);
      }
      const keys = await send('/auth/realms/myselfmd/jwks');
      assert.ok(keys.value?.keys?.length > 0, 'signing keys are published');
      assert.ok(!/"(?:d|p|q)"\s*:/.test(keys.text), 'public halves only');
    }),
    check('MCP discovery names this origin only, on both connections', async () => {
      for (const path of ['/mcp', '/mcp/chatgpt']) {
        // oxlint-disable-next-line no-await-in-loop -- two requests
        const { status, value } = await send(`/.well-known/oauth-protected-resource${path}`);
        assert.equal(status, 200, path);
        assert.equal(value.resource, `${origin}${path}`);
        assert.deepEqual(value.authorization_servers, [issuer]);
      }
    }),
    check('MCP without a sign-in is refused, and says where to sign in', async () => {
      const { status, headers } = await send('/mcp', 'POST');
      assert.equal(status, 401);
      assert.match(headers.get('www-authenticate') ?? '', /resource_metadata=/);
    }),
    check('an app cannot connect without a sign-in', async () => {
      const { status, value } = await send('/v1/connections', 'POST');
      assert.deepEqual([status, value?.error], [401, 'unauthorized']);
    }),
    check('the web app pages are served', async () => {
      for (const path of ['/dashboard', '/dashboard/apps', '/login']) {
        // oxlint-disable-next-line no-await-in-loop -- three requests
        const { status, headers } = await send(path);
        assert.equal(status, 200, path);
        assert.match(headers.get('content-type') ?? '', /^text\/html/, path);
      }
    }),
    check('the old /cloud links the apps open move to /dashboard', async () => {
      for (const [from, to] of /** @type {const} */ ([
        ['/cloud', '/dashboard'],
        ['/cloud/apps', '/dashboard/apps'],
        ['/cloud/invite', '/dashboard/invite'],
      ])) {
        // oxlint-disable-next-line no-await-in-loop -- three requests
        const { status, headers } = await send(from);
        assert.deepEqual([status, headers.get('location')], [301, to], from);
      }
    }),
    check('only the apps that are live can start a sign-in', async () => {
      for (const id of liveApps)
        assert.ok(cloudAppClientIds.has(id), `${id} is not one of our apps`);
      const clients = cloudAppClients.map(({ clientId, redirectUri }) => ({
        client: clientId,
        redirect: redirectUri,
        scope: 'myselfmd.connect',
        resource: `${origin}/v1`,
      }));
      for (const { client, redirect, scope, resource } of clients) {
        const query = new URLSearchParams({
          client_id: client,
          redirect_uri: redirect,
          response_type: 'code',
          scope,
          resource,
          state: 'production-check',
          // The published example challenge (RFC 7636); no code is ever asked for.
          code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
          code_challenge_method: 'S256',
        });
        // oxlint-disable-next-line no-await-in-loop -- one app at a time
        const answer = await send(
          `${new URL(issuer).pathname}/protocol/openid-connect/auth?${query}`,
        );
        const to = new URL(answer.headers.get('location') ?? '', origin);
        if (!liveApps.includes(client)) {
          const refused = answer.status === 400 || to.searchParams.has('error');
          assert.ok(refused, `${client} is not live yet, but can start a sign-in`);
          continue;
        }
        assert.ok(answer.status >= 300 && answer.status < 400, `${client}: ${answer.status}`);
        assert.equal(to.origin, origin, `${client} goes to our own sign-in page`);
        assert.equal(to.searchParams.get('error'), null, `${client}: refused`);
      }
    }),
    check(
      'every read route refuses a caller who is not signed in, in the Cloud error shape',
      async () => {
        const reads = routes().filter(({ method }) => method === 'GET');
        assert.ok(reads.length > 20, `the table has ${reads.length} of them`);
        /** @type {string[]} */
        const wrong = [];
        while (reads.length)
          // oxlint-disable-next-line no-await-in-loop -- a few at a time
          await Promise.all(
            reads.splice(0, 6).map(async ({ path, caller }) => {
              const { status, value } = await send(path);
              const refused = (caller === 'link' ? [401, 403, 404] : [401, 403]).includes(status);
              // The shape is for /api/cloud/; a made-up download link isn't one of its paths.
              const shaped =
                !path.startsWith('/api/cloud/') ||
                ['before Cloud', 'link'].includes(caller) ||
                (/^[a-z][a-z0-9_]*$/.test(value?.error) && typeof value?.message === 'string');
              if (!refused || !shaped) wrong.push(`${path} (${caller}): ${status}`);
            }),
          );
        assert.deepEqual(wrong, []);
      },
    ),
  ]);
}

/** @type {string[]} */
const notes = [];
async function settingChecks() {
  /** @type {any} */
  let live = null;
  await check('one version serves everyone, and its settings can be read', async () => {
    const { versions } = await settings(['deployments', 'status']);
    assert.deepEqual(
      versions.map((/** @type {any} */ version) => version.percentage),
      [100],
    );
    live = await settings(['versions', 'view', versions[0].version_id]);
    notes.push(`version ${versions[0].version_id}, uploaded ${live.metadata.created_on}`);
  });
  if (!live) return;
  const { bindings, script_runtime: runtime } = live.resources;
  /** @type {Map<string, any>} */
  const byName = new Map(bindings.map((/** @type {any} */ binding) => [binding.name, binding]));
  await check('every test switch is off', () => {
    const on = testSwitches.filter((name) => byName.get(name)?.text === '1');
    // A secret can't be read, so a switch kept as one counts as on.
    const hidden = testSwitches.filter((name) => byName.get(name)?.type === 'secret_text');
    assert.deepEqual([...on, ...hidden], [], 'switched on');
  });
  await check('nothing is there that production must not have', () => {
    assert.deepEqual(
      absent.filter((name) => byName.has(name)),
      [],
    );
  });
  await check('the variables are those in the config', () => {
    const variables = [...byName.values()].filter(({ type }) => type === 'plain_text');
    const wrong = new Set([
      ...Object.keys(config.vars).filter((name) => byName.get(name)?.text !== config.vars[name]),
      ...variables.map(({ name }) => name).filter((name) => !(name in config.vars)),
    ]);
    assert.deepEqual([...wrong], [], 'missing, changed or extra');
  });
  await check('its databases, buckets and stores are those in the config', () => {
    const expected = [
      ...config.d1_databases.map((/** @type {any} */ d) => `${d.binding} d1 ${d.database_id}`),
      ...config.r2_buckets.map(
        (/** @type {any} */ b) =>
          `${b.binding} r2_bucket ${b.bucket_name} ${b.jurisdiction ?? 'default'}`,
      ),
      ...config.durable_objects.bindings.map(
        (/** @type {any} */ o) => `${o.name} durable_object_namespace ${o.class_name}`,
      ),
    ];
    const found = [...byName.values()].flatMap((b) => {
      if (b.type === 'd1') return [`${b.name} d1 ${b.database_id}`];
      if (b.type === 'r2_bucket')
        return [`${b.name} r2_bucket ${b.bucket_name} ${b.jurisdiction ?? 'default'}`];
      if (b.type === 'durable_object_namespace')
        return [`${b.name} durable_object_namespace ${b.class_name}`];
      return [];
    });
    assert.deepEqual(new Set(found), new Set(expected));
    assert.equal(runtime.migration_tag, config.migrations.at(-1).tag, 'the store migration');
  });
  await check('every required secret is set', () => {
    const missing = (config.secrets?.required ?? []).filter(
      (/** @type {string} */ name) => byName.get(name)?.type !== 'secret_text',
    );
    assert.deepEqual(missing, []);
  });
  if (authBinding) await signInWorkerChecks(byName);
  await check('people sign in with the EU database', () => {
    // Without it the Worker quietly uses the global one, whose names and emails were removed at the
    // beta release: returning people would look new, and new details would be stored outside the EU.
    assert.equal(
      byName.get('IDENTITY_EU')?.type,
      'd1',
      'IDENTITY_EU is not bound: bind it and deploy again',
    );
  });
}

const started = performance.now();
await Promise.all([httpChecks(), ...(options['skip-settings'] ? [] : [settingChecks()])]);
for (const { name, error } of results) {
  console.log(`${error === null ? 'PASS' : 'FAIL'} ${name}`);
  if (error !== null) console.log(`     ${error.slice(0, 900).replaceAll('\n', '\n     ')}`);
}
for (const note of notes) console.log(`note: ${note}`);
if (options['skip-settings'])
  console.log('note: settings not read, so nothing here shows that the test switches are off');
const failed = results.filter(({ error }) => error !== null).length;
console.log(
  `${results.length - failed} passed, ${failed} failed in ${((performance.now() - started) / 1000).toFixed(1)} s, at ${origin}`,
);
process.exitCode = failed ? 1 : 0;
