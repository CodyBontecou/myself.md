// The sign-in Worker path (docs/cloud/sign-in-worker.md), on this computer with synthetic data:
//   1. what the main Worker hands over, in the body of its call only: only sign-in names, a provider's client secret only on
//      its callback (this host's), Apple's as a signed JWT (never the private key), never
//      CLOUD_MASTER_KEY; a failing binding or a missing IDENTITY_SECRET answers 503 (fail closed),
//      never sign-in run here; what the sign-in Worker accepts; error text is redacted; the
//      shared gate refuses the same paths as before;
//   2. two local Workers (main + sign-in, as in production): the synthetic reviewer signs in on
//      the Health.md host, a reload signs in silently, the Me page shows its data, sign-out lands
//      on the sign-in card, and no secret value appears in any response or in either Worker's log;
//   3. AUTH_SERVICE bound to a sign-in Worker that isn't running: every sign-in path fails closed
//      (5xx, no discovery document), while the rest of the main Worker still answers.
/* oxlint-disable no-await-in-loop -- one path at a time */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { startLocalWorker } from './cloud-web-local.js';

// Loaded at run time: the Worker modules are typed against the Workers runtime (worker/jsconfig),
// not this script's Node types.
const { acceptedSecrets, openEnvelope, redacted, signInGate, signInRequest } = /** @type {any} */ (
  await import(String(new URL('../worker/sign-in-service.js', import.meta.url)))
);

const started = performance.now();
/** @type {Record<string, number>} */
const timings = {};
/** @param {string} name @param {() => Promise<void>} run */
async function step(name, run) {
  const at = performance.now();
  await run();
  timings[name] = Math.round(performance.now() - at);
}
/** A synthetic secret, easy to find if it leaks. @param {string} name */
const synthetic = (name) => `synthetic-${name}-${randomBytes(18).toString('base64url')}`;

await step('handover', async () => {
  const privateKey = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    .privateKey.export({ format: 'pem', type: 'pkcs8' })
    .toString();
  const env = {
    PUBLIC_URL: 'https://myself.test',
    OAUTH_ISSUER: 'https://myself.test/auth/realms/myselfmd',
    ACCOUNT_NAMESPACE: 'https://myself.test/auth/realms/myselfmd',
    HOSTS: 'healthmd https://cloud.test',
    IDENTITY_SECRET: synthetic('identity'),
    GOOGLE_AUTH_CLIENT_ID: 'google-client',
    GOOGLE_AUTH_CLIENT_SECRET: synthetic('google'),
    GITHUB_AUTH_CLIENT_ID: 'github-client',
    GITHUB_AUTH_CLIENT_SECRET: synthetic('github'),
    HEALTHMD_GITHUB_AUTH_CLIENT_ID: 'healthmd-github-client',
    HEALTHMD_GITHUB_AUTH_CLIENT_SECRET: synthetic('healthmd-github'),
    APPLE_AUTH_CLIENT_ID: 'apple.services.id',
    APPLE_AUTH_TEAM_ID: 'TEAMSYNTH1',
    APPLE_AUTH_KEY_ID: 'KEYSYNTH01',
    APPLE_AUTH_PRIVATE_KEY: privateKey,
    APPLE_IAP_BUNDLE_ID: 'md.synthetic.app',
    CLOUD_MASTER_KEY: synthetic('master'),
    CLOUD_ENCRYPTION_KEY: synthetic('encryption'),
    IMPORT_SECRET: synthetic('import'),
  };
  /** What the binding is handed for one request. @param {string} url @param {object} [over] */
  const handed = async (url, over = {}) => {
    /** @type {Record<string, string>|null} */
    let got = null;
    const response = await signInRequest(new Request(url), {
      ...env,
      ...over,
      AUTH_SERVICE: {
        fetch: async (/** @type {string} */ address, /** @type {RequestInit} */ init) => {
          // The request and secrets travel in the body only: never the address or a header.
          assert.equal(address, 'https://sign-in.internal/');
          assert.deepEqual(Object.keys(/** @type {object} */ (init.headers)), ['Content-Type']);
          assert.equal(init.redirect, 'manual', 'redirects go back to the browser');
          const opened = await openEnvelope(new Request(address, init));
          got = opened.secrets;
          return new Response('from the sign-in Worker');
        },
      },
    });
    return { got: /** @type {Record<string, string>} */ (/** @type {unknown} */ (got)), response };
  };
  const never = [
    env.CLOUD_MASTER_KEY,
    env.CLOUD_ENCRYPTION_KEY,
    env.IMPORT_SECRET,
    env.APPLE_AUTH_PRIVATE_KEY,
  ];
  /** @param {Record<string, string>} got */
  const clean = (got) => {
    const text = JSON.stringify(got);
    for (const value of never) assert.ok(!text.includes(value), 'nothing else is handed over');
    assert.ok(!('APPLE_AUTH_PRIVATE_KEY' in got) && !('CLOUD_MASTER_KEY' in got));
    assert.ok(acceptedSecrets(got), 'the sign-in Worker accepts what it is handed');
  };
  const session = await handed('https://myself.test/auth/realms/myselfmd/get-session');
  assert.equal(await session.response.text(), 'from the sign-in Worker');
  clean(session.got);
  assert.equal(session.got.IDENTITY_SECRET, env.IDENTITY_SECRET);
  for (const name of [
    'GOOGLE_AUTH_CLIENT_SECRET',
    'GITHUB_AUTH_CLIENT_SECRET',
    'HEALTHMD_GITHUB_AUTH_CLIENT_SECRET',
    'APPLE_WEB_CLIENT_SECRET',
  ])
    assert.equal(session.got[name], 'withheld-by-the-main-worker', `${name} withheld`);
  const google = await handed('https://myself.test/auth/realms/myselfmd/broker/google/endpoint');
  clean(google.got);
  assert.equal(google.got.GOOGLE_AUTH_CLIENT_SECRET, env.GOOGLE_AUTH_CLIENT_SECRET);
  assert.equal(google.got.GITHUB_AUTH_CLIENT_SECRET, 'withheld-by-the-main-worker');
  const github = await handed('https://myself.test/auth/realms/myselfmd/broker/github/endpoint');
  clean(github.got);
  assert.equal(github.got.GITHUB_AUTH_CLIENT_SECRET, env.GITHUB_AUTH_CLIENT_SECRET);
  assert.equal(github.got.HEALTHMD_GITHUB_AUTH_CLIENT_SECRET, 'withheld-by-the-main-worker');
  const health = await handed('https://cloud.test/auth/realms/myselfmd/broker/github/endpoint');
  clean(health.got);
  assert.equal(
    health.got.HEALTHMD_GITHUB_AUTH_CLIENT_SECRET,
    env.HEALTHMD_GITHUB_AUTH_CLIENT_SECRET,
  );
  assert.equal(
    health.got.GITHUB_AUTH_CLIENT_SECRET,
    'withheld-by-the-main-worker',
    'this host only',
  );
  const apple = await handed('https://myself.test/auth/realms/myselfmd/broker/apple/endpoint');
  clean(apple.got);
  assert.equal(String(apple.got.APPLE_WEB_CLIENT_SECRET).split('.').length, 3, 'a signed JWT');
  assert.equal(apple.got.APPLE_NATIVE_CLIENT_SECRET, undefined);
  const native = await handed('https://myself.test/auth/realms/myselfmd/native/sign-in');
  clean(native.got);
  assert.equal(String(native.got.APPLE_NATIVE_CLIENT_SECRET).split('.').length, 3);
  // Fail closed: no IDENTITY_SECRET, or a binding that throws.
  const missing = await handed('https://myself.test/auth/realms/myselfmd/get-session', {
    IDENTITY_SECRET: '',
  });
  assert.equal(missing.response.status, 503);
  assert.equal(missing.got, null, 'nothing is sent without IDENTITY_SECRET');
  const down = await signInRequest(
    new Request('https://myself.test/auth/realms/myselfmd/.well-known/openid-configuration'),
    {
      ...env,
      AUTH_SERVICE: {
        fetch: async () => {
          throw new Error('unreachable');
        },
      },
    },
  );
  assert.equal(down.status, 503, 'a failing binding fails closed');
  assert.equal(down.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await down.json(), { error: 'Sign-in is unavailable. Retry shortly.' });
  // What the sign-in Worker accepts.
  assert.equal(acceptedSecrets(null), null);
  assert.equal(acceptedSecrets({ GOOGLE_AUTH_CLIENT_ID: 'x' }), null, 'IDENTITY_SECRET required');
  assert.equal(acceptedSecrets({ IDENTITY_SECRET: 'x', CLOUD_MASTER_KEY: 'y' }), null);
  assert.equal(acceptedSecrets({ IDENTITY_SECRET: 'x', SOMETHING_ELSE: 'y' }), null);
  assert.equal(acceptedSecrets({ IDENTITY_SECRET: 1 }), null);
  assert.ok(acceptedSecrets({ IDENTITY_SECRET: 'x' }));
  assert.equal(
    redacted(new Error(`bad ${env.IDENTITY_SECRET} here`), {
      IDENTITY_SECRET: env.IDENTITY_SECRET,
    }),
    'Error: bad [redacted] here',
  );
  // The shared gate.
  for (const path of ['/auth/realms/other/x', '/auth/realms/myselfmd/%2e%2e/x', '/auth/x;y'])
    assert.equal(signInGate(new URL(path, 'https://cloud.test'), {})?.status, 404, path);
  assert.equal(
    signInGate(
      new URL('/auth/realms/myselfmd/protocol/openid-connect/token', 'https://cloud.test'),
      {
        IDENTITY_ENABLED: 'freeze',
      },
    )?.status,
    503,
    'frozen',
  );
});

await step('two Workers', async () => {
  const local = await startLocalWorker({ signInWorker: true });
  const browser = await chromium.launch({
    channel: 'chrome',
    chromiumSandbox: true,
    headless: true,
  });
  /** Every response this run saw: headers and bodies. */
  const seen = /** @type {string[]} */ ([]);
  try {
    const discovery = await fetch(
      `${local.origin}/auth/realms/myselfmd/.well-known/openid-configuration`,
    );
    const document = await discovery.text();
    seen.push(document, JSON.stringify([...discovery.headers]));
    assert.equal(discovery.status, 200);
    assert.equal(
      /** @type {any} */ (JSON.parse(document)).issuer,
      `${local.origin}/auth/realms/myselfmd`,
      'the sign-in Worker names the host the request came to',
    );
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('response', async (response) => {
      seen.push(response.url(), JSON.stringify(response.headers()));
      if (response.request().redirectedTo()) return;
      try {
        seen.push(await response.text());
      } catch {
        // A redirect or a navigation that has moved on: no body to read.
      }
    });
    await page.goto(`${local.origin}/dashboard`);
    await page.getByRole('button', { name: 'Reviewer sign-in' }).click();
    await page.locator('#password').fill(local.password);
    await page.getByRole('button', { name: 'Sign in as reviewer' }).click();
    await page.getByRole('heading', { name: 'Who can see this' }).waitFor({ timeout: 30000 });
    // A reload: the silent sign-in (authorize, callback, token) through the sign-in Worker.
    await page.reload();
    await page.waitForURL(/\/dashboard/, { timeout: 30000 });
    await page.getByRole('heading', { name: 'Who can see this' }).waitFor({ timeout: 30000 });
    const token = await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .some((entry) => entry.name.includes('/openid-connect/token')),
    );
    assert.ok(token, 'the reload exchanged a code for a token');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page
      .getByRole('heading', { name: 'Sign in to Health.md Cloud' })
      .waitFor({ timeout: 30000 });
    seen.push(...(await context.cookies()).map((cookie) => cookie.value));
    await page.waitForTimeout(500);
    const log = readFileSync(local.log, 'utf8');
    assert.ok(seen.length > 20, 'responses were collected');
    for (const value of local.secretValues) {
      assert.ok(!seen.some((text) => text.includes(value)), 'no secret in any response');
      assert.ok(!log.includes(value), 'no secret in either Worker log');
    }
  } finally {
    await browser.close();
    await local.stop();
  }
});

await step('binding down', async () => {
  const local = await startLocalWorker({ signInWorker: 'down' });
  try {
    for (const path of [
      '/auth/realms/myselfmd/.well-known/openid-configuration',
      '/auth/realms/myselfmd/protocol/openid-connect/certs',
      '/auth/realms/myselfmd/get-session',
    ]) {
      const response = await fetch(`${local.origin}${path}`, { redirect: 'manual' });
      assert.ok(response.status >= 500, `${path}: ${response.status}`);
      assert.doesNotMatch(await response.text(), /"issuer"|"keys"|"session"/, path);
    }
    assert.equal((await fetch(`${local.origin}/health`)).status, 200, 'the rest still answers');
  } finally {
    await local.stop();
  }
});

console.log(
  `sign-in Worker passed: secrets handed per request, none leaked, fails closed without it (${Math.round(performance.now() - started)} ms; ${Object.entries(
    timings,
  )
    .map(([name, ms]) => `${name} ${ms} ms`)
    .join(', ')})`,
);
