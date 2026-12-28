// The sign-in Worker path (docs/cloud/sign-in-worker.md), on this computer with synthetic data:
//   1. the AUTH_SERVICE helper: a binding that throws answers 503 (fail closed), never sign-in
//      run here; the shared gate refuses the same paths as before;
//   2. two local Workers (main + sign-in, as in production): the synthetic reviewer signs in on
//      the Health.md host, then a reload signs in silently and the Me page shows its data;
//   3. AUTH_SERVICE bound to a sign-in Worker that isn't running: every sign-in path fails closed
//      (5xx, no discovery document), while the rest of the main Worker still answers.
/* oxlint-disable no-await-in-loop -- one path at a time */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startLocalWorker } from './cloud-web-local.js';

// Loaded at run time: the Worker modules are typed against the Workers runtime (worker/jsconfig),
// not this script's Node types.
const { signInGate, signInRequest } = /** @type {any} */ (
  await import(String(new URL('../worker/sign-in-worker.js', import.meta.url)))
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

await step('helper', async () => {
  const discovery = new Request(
    'https://cloud.test/auth/realms/myselfmd/.well-known/openid-configuration',
  );
  const down = await signInRequest(discovery, {
    AUTH_SERVICE: {
      fetch: async () => {
        throw new Error('unreachable');
      },
    },
  });
  assert.equal(down.status, 503, 'a failing binding fails closed');
  assert.equal(down.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await down.json(), { error: 'Sign-in is unavailable. Retry shortly.' });
  /** @type {Request[]} */
  const seen = [];
  const forwarded = await signInRequest(discovery, {
    AUTH_SERVICE: {
      fetch: async (/** @type {Request} */ request) => {
        seen.push(request);
        return new Response('from the sign-in Worker');
      },
    },
  });
  assert.equal(await forwarded.text(), 'from the sign-in Worker');
  assert.equal(seen[0], discovery, 'the request goes on unchanged (headers, body, URL)');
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
  assert.equal(
    signInGate(
      new URL('/auth/realms/myselfmd/protocol/openid-connect/certs', 'https://cloud.test'),
      {
        IDENTITY_ENABLED: 'freeze',
      },
    ),
    null,
    'keys stay readable while frozen',
  );
});

await step('two Workers', async () => {
  const local = await startLocalWorker({ signInWorker: true });
  const browser = await chromium.launch({
    channel: 'chrome',
    chromiumSandbox: true,
    headless: true,
  });
  try {
    const discovery = await fetch(
      `${local.origin}/auth/realms/myselfmd/.well-known/openid-configuration`,
    );
    assert.equal(discovery.status, 200);
    assert.equal(
      /** @type {any} */ (await discovery.json()).issuer,
      `${local.origin}/auth/realms/myselfmd`,
      'the sign-in Worker names the host the request came to',
    );
    const page = await (await browser.newContext()).newPage();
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
  `sign-in Worker passed: fails closed without it, one sign-in server per deployment (${Math.round(performance.now() - started)} ms; ${Object.entries(
    timings,
  )
    .map(([name, ms]) => `${name} ${ms} ms`)
    .join(', ')})`,
);
