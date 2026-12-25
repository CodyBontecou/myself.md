/* Read-only check of the /dashboard pages against a live Worker (staging), signed in as the reviewer.
   Serves this checkout's built pages (`npm run dashboard:build`) on the Worker's origin, so the
   routes, sign-in and policy are the Worker's own and the pages are the branch's. It only reads:
   it opens each page and fails on a failed /api/cloud call, a console error or an overflow.

   CLOUD_LIVE_ORIGIN       the Worker, e.g. https://myself-md-staging.costream.workers.dev
   CLOUD_LIVE_ASK=1        also ask the in-app agent one question (counts toward the month)
   CLOUD_LIVE_REVIEWER     path to a JSON file with {"password"} for the reviewer account; read
                           here, never printed. Use synthetic-data accounts only.
   CLOUD_LIVE_EXPORT=1     also start an export from Apps and storage (it writes a zip that the
                           Worker keeps 7 days), wait for it, and check the first part's link
                           answers. Prints counts only, never the contents.
   Screenshots go to ignored .local/cloud-live/. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { assets } from '../server/dashboard-assets.js';

const origin = process.env.CLOUD_LIVE_ORIGIN;
const reviewer = process.env.CLOUD_LIVE_REVIEWER;
if (!origin || !reviewer) throw new Error('Set CLOUD_LIVE_ORIGIN and CLOUD_LIVE_REVIEWER.');
const { password } = /** @type {{password:string}} */ (JSON.parse(readFileSync(reviewer, 'utf8')));
/** @type {[string, string][]} */
const pages = [
  ['Me', '/dashboard'],
  ['Across apps', '/dashboard/across'],
  ['Agents and insights', '/dashboard/agents'],
  ['Shared with me', '/dashboard/shared'],
  ['Compare', '/dashboard/compare'],
  ['Sharing', '/dashboard/sharing'],
  ['Family', '/dashboard/family'],
  ['Who looked at my data', '/dashboard/access'],
  ['Apps and storage', '/dashboard/apps'],
];

/** Open one page from the side menu and check it. @param {import('playwright').Page} page @param {number} width @param {string} label @param {string} path */
async function visit(page, width, label, path) {
  if (width < 768) await page.getByRole('button', { name: 'Menu' }).click();
  await page
    .getByRole('navigation', { name: 'myself.md' })
    .getByRole('link', { name: label, exact: true })
    .click();
  await page.waitForURL(`${origin}${path}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  // networkidle doesn't wait again after an in-app navigation: wait for the page's own loading
  // text to go, so its calls have answered before the checks.
  await page
    .getByText(/^Loading/)
    .first()
    .waitFor({ state: 'detached', timeout: 30000 });
  assert.equal(await page.getByRole('alert').count(), 0, `${path} shows an error at ${width}px`);
  const overflow = Number(
    await page.evaluate('document.documentElement.scrollWidth - window.innerWidth'),
  );
  assert.ok(overflow <= 0, `${path} overflows at ${width}px`);
  await page.screenshot({
    path: `.local/cloud-live/${path.slice(1).replaceAll('/', '-')}-${width}.png`,
    fullPage: true,
  });
}

/** Starts an export on Apps and storage, waits for it, and checks the first link answers.
 * @param {import('playwright').Page} page */
async function exportOnce(page) {
  const started = Date.now();
  await page.getByRole('button', { name: 'Export all my data' }).click();
  await page.getByText(/^Your export is ready/).waitFor({ timeout: 300000 });
  const parts = page.getByRole('list', { name: 'Export files' }).getByRole('link');
  const count = await parts.count();
  assert.ok(count > 0, 'the export has at least one part');
  const href = (await parts.first().getAttribute('href')) ?? '';
  // GET (the link refuses HEAD), asking for the first bytes only; checks the zip signature.
  const answer = await page.request.get(href, { headers: { Range: 'bytes=0-3' } });
  assert.ok([200, 206].includes(answer.status()), `the signed link downloads (${answer.status()})`);
  assert.equal((await answer.body()).subarray(0, 2).toString('latin1'), 'PK', 'a zip file');
  console.log(
    `Export ready in ${Math.round((Date.now() - started) / 1000)} s: ${count} part(s), first link ${answer.status()} and a zip.`,
  );
}

/** Asks the in-app agent one question about sleep (staging's stand-in model matches measure
 * names) and checks an answer or a plain refusal shows. Counts toward the month's questions.
 * Returns whether the permission was off at the start.
 * @param {import('playwright').Page} page @returns {Promise<boolean>} */
async function askOnce(page) {
  // Off until the person turns it on. If it was off, turn it on for this question (the stand-in
  // sends nothing) and off again after, so the shared reviewer is left as it was.
  const consent = page.getByRole('group', { name: /^Turn on insights/ });
  const wasOff = (await consent.count()) > 0;
  // Turned off again even when a step below fails, so the next run starts from the same state.
  try {
    if (wasOff) {
      await consent.getByRole('button', { name: 'Turn on', exact: true }).click();
      await page.getByText('Insights and Ask your data are on.').waitFor();
    }
    await page.getByRole('textbox', { name: 'Message' }).fill('How did I sleep last week?');
    await page.getByRole('button', { name: 'Send' }).click();
    const log = page.getByRole('log', { name: 'Conversation' });
    await page
      .getByRole('status')
      .filter({ hasText: 'Reading your data' })
      .waitFor({ state: 'detached', timeout: 60000 });
    const refused = await log.getByRole('alert').count();
    // Your question is a div; any paragraph in the log is the answer.
    const paragraphs = await log.locator('p').count();
    await page.screenshot({ path: '.local/cloud-live/cloud-agents-ask-1440.png', fullPage: true });
    assert.ok(refused > 0 || paragraphs > 0, 'an answer or a refusal shows');
    console.log(
      refused > 0
        ? `Ask refused: ${await log.getByRole('alert').first().innerText()}`
        : 'Ask answered.',
    );
  } finally {
    const off = page.getByRole('button', { name: 'Turn off' });
    if (wasOff && (await off.count()) > 0) {
      await off.click();
      await page.getByText('Insights and Ask your data are off. Nothing is sent.').waitFor();
      console.log('Turned on for the question, then off again.');
    }
  }
  return wasOff;
}

/** A stubbed permission read. @param {string} status @param {string} title @param {string} version */
const read = (status, title, version) => ({
  allowed: false,
  insights_enabled: true,
  status,
  provider: null,
  version,
  text: { title, body: ['Synthetic words for a test.'], agree: 'Turn on', decline: 'Not now' },
  agreed_at: null,
  turned_off_at: null,
});

/** The answers staging's reviewer can't give: an account stored in the EU, and words that changed
 * between the read and "Turn on" (409). Served here, in the route's shapes; the POST never reaches
 * the server. @param {import('playwright').Page} page @param {number} width */
async function stubbedPermission(page, width) {
  const label = 'Agents and insights';
  const path = `${origin}/api/cloud/agent/permission`;
  await page.route(path, (route) =>
    route.fulfill({ json: read('not_in_region', 'Turn on insights?', 'v1') }),
  );
  await visit(page, width, 'Me', '/dashboard');
  await visit(page, width, label, '/dashboard/agents');
  await page
    .getByText('aren’t available yet for accounts whose data is stored in the EU')
    .waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Message' }).count(), 0);
  await page.screenshot({ path: `.local/cloud-live/cloud-agents-eu-${width}.png`, fullPage: true });
  await page.unroute(path);
  let changed = false;
  await page.route(path, (route) => {
    if (route.request().method() === 'POST') {
      changed = true;
      return route.fulfill({
        status: 409,
        json: {
          error: 'changed',
          message: 'This text has changed. Read it again before you turn it on.',
        },
      });
    }
    return route.fulfill({
      json: changed
        ? read('needs_permission', 'Turn on insights, version two?', 'v2')
        : read('needs_permission', 'Turn on insights?', 'v1'),
    });
  });
  // Through the menu, not a reload: one sign-in per width.
  await visit(page, width, 'Me', '/dashboard');
  await visit(page, width, label, '/dashboard/agents');
  await page
    .getByRole('group', { name: 'Turn on insights?' })
    .getByRole('button', { name: 'Turn on', exact: true })
    .click();
  const fresh = page.getByRole('group', { name: 'Turn on insights, version two?' });
  await fresh.getByRole('alert').getByText('This text has changed.', { exact: false }).waitFor();
  await page.unroute(path);
}

/**
 * Disconnect and delete (#188): the delete dialog offers the box for an app with a connected
 * device. Opens the dialog and cancels, then follows a stubbed 202 delete to its end. Every delete
 * request is answered in the browser or aborted, so nothing is deleted or disconnected on the
 * shared reviewer.
 * @param {import('playwright').Page} page @param {number} width
 */
async function deleteDialog(page, width) {
  await page.route(`${origin}/api/cloud/delete`, (route) => route.abort());
  const overview = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/cloud/apps',
  );
  await visit(page, width, 'Apps and storage', '/dashboard/apps');
  const { apps, delete_jobs: deleteJobs } =
    /** @type {{apps:{app:string,used_bytes:number,connections:{disconnected_at:string|null}[]}[],delete_jobs?:unknown}} */ (
      await (await overview).json()
    );
  assert.ok(Array.isArray(deleteJobs), 'GET /api/cloud/apps lists delete_jobs');
  await page.getByRole('button', { name: 'By app or dates' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete data' });
  const unplug = dialog.getByLabel('Also disconnect this app’s devices', { exact: false });
  assert.equal(await unplug.count(), 0, 'no disconnect box for all apps');
  const stored = apps.filter((entry) => entry.used_bytes > 0);
  /** @param {(typeof stored)[number]} entry */
  const pick = async (entry) => {
    await dialog.getByLabel('From').selectOption(entry.app);
    const connected = entry.connections.some((item) => !item.disconnected_at);
    assert.equal(await unplug.count(), connected ? 1 : 0, `box for ${entry.app}`);
    if (connected) assert.ok(await unplug.isChecked(), `box for ${entry.app} starts checked`);
  };
  // One app at a time: the dialog has one picker.
  await stored.reduce((previous, entry) => previous.then(() => pick(entry)), Promise.resolve());
  console.log(
    `Delete dialog at ${width}px: ${stored.filter((entry) => entry.connections.some((item) => !item.disconnected_at)).length} of ${stored.length} stored apps offer disconnect.`,
  );
  await page.screenshot({ path: `.local/cloud-live/apps-delete-${width}.png` });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'hidden' });

  // A background delete, answered in the browser: the delete and its job are stubbed, so the
  // server sees neither (the abort above stays underneath as a backstop). Shapes from ingest #201.
  const at = new Date().toISOString();
  const job = {
    job_id: 'job_web_stub',
    kind: 'delete',
    created_at: at,
    updated_at: at,
    selection_type: 'app',
    accepted_at: at,
    notes: [],
  };
  let stubbed = 0;
  await page.route(`${origin}/api/cloud/delete`, (route) => {
    stubbed += 1;
    return route.fulfill({ status: 202, json: { ...job, status: 'running' } });
  });
  await page.route(`${origin}/api/cloud/jobs/job_web_stub`, (route) =>
    route.fulfill({ json: { ...job, status: 'completed', removed_records: 0 } }),
  );
  await page.getByRole('button', { name: 'By app or dates' }).click();
  // A day with no data, without disconnecting, in case a stub were ever bypassed.
  await dialog.getByLabel('From').selectOption(stored[0]?.app ?? 'health_md');
  if (await unplug.count()) await unplug.uncheck();
  await dialog.getByLabel('First day').fill('1990-01-01');
  await dialog.getByLabel('Last day').fill('1990-01-01');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await page
    .getByRole('list', { name: 'Deletes in progress' })
    .getByText('Deleting… It’s already hidden everywhere.', { exact: false })
    .waitFor();
  await page.screenshot({ path: `.local/cloud-live/apps-delete-running-${width}.png` });
  await page.getByText(/^Deleted\. It no longer shows anywhere/).waitFor({ timeout: 6000 });
  assert.equal(stubbed, 1, 'the delete went to the stub');
  await page.unroute(`${origin}/api/cloud/jobs/job_web_stub`);
  await page.unroute(`${origin}/api/cloud/delete`);
}

/** An account before its first upload (the owner's first beta sign-in): no store, so /series
 * answers 404 `not_found` and /apps has no account and no active plan (quota 0). Served here in
 * the routes' shapes. Me shows empty measures, not an error, and storage without "of 0 MB".
 * @param {import('playwright').Page} page @param {number} width */
async function noAccountYet(page, width) {
  await page.route(`${origin}/api/cloud/series?*`, (route) =>
    route.fulfill({ status: 404, json: { account: null, error: 'not_found' } }),
  );
  await page.route(`${origin}/api/cloud/apps`, (route) =>
    route.fulfill({
      json: {
        account: null,
        plan: {
          tier: 'none',
          source_app: null,
          active: false,
          quota_bytes: 0,
          used_bytes: 0,
          apps: [],
        },
        apps: [],
        delete_jobs: [],
        manage_url: `${origin}/dashboard/apps`,
      },
    }),
  );
  await visit(page, width, 'Apps and storage', '/dashboard/apps');
  await visit(page, width, 'Me', '/dashboard');
  await page.getByText('Not connected').first().waitFor();
  assert.equal(await page.getByText(/of 0 MB/).count(), 0, 'no "of 0 MB" storage');
  await page.getByText('0 MB used').first().waitFor();
  await page.screenshot({
    path: `.local/cloud-live/cloud-no-account-${width}.png`,
    fullPage: true,
  });
  await page.unroute(`${origin}/api/cloud/series?*`);
  await page.unroute(`${origin}/api/cloud/apps`);
}

/** Serve this checkout's built pages on the Worker's origin; the sign-in pages stay the Worker's.
 * @param {import('playwright').Page} page */
async function serveBranch(page) {
  await page.route(`${origin}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const asset = assets.get(path);
    // The sign-in pages stay the Worker's; every dashboard file is this checkout's.
    if (!asset || path === '/login' || path === '/login/') return route.continue();
    const body = readFileSync(`dashboard/dist/${asset[0]}`);
    if (asset[1] !== 'text/html') return route.fulfill({ contentType: asset[1], body });
    const served = await route.fetch();
    const nonce = /<meta name="style-nonce" content="([^"]*)"/.exec(await served.text())?.[1] ?? '';
    return route.fulfill({
      response: served,
      contentType: asset[1],
      body: body
        .toString('utf8')
        .replaceAll('__STYLE_NONCE__', nonce)
        .replace('__PUBLIC_CONTENT__', ''),
    });
  });
}

/** Sign in from /dashboard as the reviewer and wait for the signed-in menu.
 * @param {import('playwright').Page} page */
async function signInFromDashboard(page) {
  await page.goto(`${origin}/dashboard`);
  await page.getByRole('button', { name: 'Reviewer sign-in' }).click();
  await page.locator('#username').fill('reviewer');
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign in as reviewer' }).click();
  await page.waitForURL(`${origin}/dashboard`, { timeout: 30000 });
  await page.getByRole('navigation', { name: 'myself.md' }).first().waitFor({ state: 'attached' });
}

const loginKey = 'myselfmd-dashboard-login';

/** Let redirects and the cookie restore finish, then give the pages a moment.
 * @param {import('playwright').Page} page */
async function settle(page) {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  await page.waitForLoadState('networkidle');
}

/**
 * Sign-in edge cases on /dashboard: a stale callback exchanges nothing, reopening a page starts one
 * silent restore, a restore that just came back empty isn't retried, and sign-out clears a pending
 * sign-in. Signs the reviewer out at the end. @param {import('playwright').Browser} browser
 */
async function signInChecks(browser) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    colorScheme: 'dark',
  });
  /** @type {string[]} */
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  let exchanges = 0;
  let authorizes = 0;
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.endsWith('/protocol/openid-connect/token')) exchanges += 1;
    if (pathname.endsWith('/protocol/openid-connect/auth')) authorizes += 1;
  });
  await serveBranch(page);
  await signInFromDashboard(page);
  const pending = () => page.evaluate((key) => sessionStorage.getItem(key), loginKey);
  assert.equal(await pending(), null, 'no pending sign-in after a completed sign-in');
  /** @param {string} returnTo @param {number} age @param {string} [state] */
  const plant = (returnTo, age, state = 'planted') =>
    page.evaluate(({ key, value }) => sessionStorage.setItem(key, value), {
      key: loginKey,
      value: JSON.stringify({ verifier: 'planted', state, created: Date.now() - age, returnTo }),
    });

  // The callback refuses a pending sign-in older than 10 minutes: no code exchange.
  await plant('/dashboard', 11 * 60_000, 'stale');
  exchanges = 0;
  await page.goto(`${origin}/dashboard/callback?code=planted&state=stale`);
  await settle(page);
  assert.equal(exchanges, 0, 'a stale callback exchanges no code');

  // One sign-in in flight: reopening a page starts exactly one silent restore (production loop,
  // 2026-12-25: two authorize requests a second apart overwrote each other's state).
  for (const path of ['/dashboard', '/dashboard/apps']) {
    authorizes = 0;
    // oxlint-disable-next-line no-await-in-loop -- one navigation at a time
    await page.goto(`${origin}${path}`);
    // oxlint-disable-next-line no-await-in-loop -- as above
    await settle(page);
    assert.equal(authorizes, 1, `reopening ${path} starts one silent restore`);
    assert.equal(new URL(page.url()).pathname, path, `the restore returns to ${path}`);
  }
  // A restore that just came back without a session isn't retried: signed out, no loop.
  await page.evaluate(() => sessionStorage.setItem('myselfmd-silent-restore', String(Date.now())));
  authorizes = 0;
  await page.goto(`${origin}/dashboard`);
  await page.getByRole('heading', { name: 'Sign in to myself.md Cloud' }).waitFor();
  await settle(page);
  assert.equal(authorizes, 0, 'no second silent restore within 30 s');
  assert.equal(await page.getByRole('alert').count(), 0, 'signed out, with no error');

  // Sign-out clears a pending sign-in. The skipped restore cleared its marker, so this one restores.
  await page.goto(`${origin}/dashboard`);
  await page.getByRole('navigation', { name: 'myself.md' }).first().waitFor({ state: 'attached' });
  await settle(page);
  await plant('/dashboard', 60_000);
  await page.getByRole('button', { name: 'Sign out' }).click();
  // Staging's identity server ends on its own logout page (same origin, same tab storage).
  await page.waitForURL((url) => !url.pathname.startsWith('/dashboard'), { timeout: 30000 });
  await settle(page);
  assert.equal(await pending(), null, 'no pending sign-in after sign-out');
  assert.deepEqual(pageErrors, [], 'no page errors in the sign-in checks');
  console.log('Sign-in: stale callback, one restore, no restore loop, sign-out: passed.');
  await page.close();
}

/** @param {import('playwright').Browser} browser @param {number} width */
async function check(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: 'dark' });
  /** @type {string[]} */
  const problems = [];
  let stubbing404 = false;
  page.on('console', (message) => {
    // The stubbed "words changed" answer logs its 409 as a failed load, the no-account one 404.
    if (
      message.type() === 'error' &&
      !/status of 409/.test(message.text()) &&
      !(stubbing404 && /status of 404/.test(message.text()))
    )
      problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  /** @type {Set<string>} */
  const answered = new Set();
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (response.status() < 400) answered.add(url.pathname);
    // The agent's plain refusals (no plan, no app, month used, no model) are answers, not failures.
    const refusal =
      (url.pathname === '/api/cloud/agent/ask' &&
        [403, 404, 429, 503].includes(response.status())) ||
      // The stubbed "words changed" answer.
      (url.pathname === '/api/cloud/agent/permission' && response.status() === 409) ||
      // The stubbed account before its first upload.
      (stubbing404 && url.pathname === '/api/cloud/series' && response.status() === 404);
    if (url.pathname.startsWith('/api/cloud') && response.status() >= 400 && !refusal)
      problems.push(`${response.request().method()} ${url.pathname} → ${response.status()}`);
  });
  await serveBranch(page);
  // Sign-in from /dashboard comes back to /dashboard, with no redirect hop through /cloud.
  /** @type {string[]} */
  const visited = [];
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname);
  });
  // And the /login sign-in card never renders on a web app page, not even for a moment (owner, 2026-12-25).
  // It runs in the page, so it is passed as source (these scripts are typed for Node).
  // /login is the identity server's own step of the reviewer sign-in (providers skip it).
  await page.addInitScript({
    content: `new MutationObserver(() => {
      if (!location.pathname.startsWith('/login') && document.querySelector('.dashboard-sign-in'))
        sessionStorage.setItem('verify-saw-dashboard-sign-in', location.pathname);
    }).observe(document, { childList: true, subtree: true });`,
  });
  await page.goto(`${origin}/dashboard`);
  await page.getByRole('button', { name: 'Reviewer sign-in' }).click();
  await page.locator('#username').fill('reviewer');
  await page.locator('#password').fill(password);
  // The menu and the Agents page follow the server's in-app Claude flag, read once per load.
  const firstPermission = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/cloud/agent/permission' &&
      response.request().method() === 'GET',
    { timeout: 30000 },
  );
  // Don't let it mask a failed assertion below when the page closes.
  firstPermission.catch(() => {});
  const signInStart = Date.now();
  await page.getByRole('button', { name: 'Sign in as reviewer' }).click();
  await page.waitForURL(`${origin}/dashboard`, { timeout: 30000 });
  await page.getByRole('navigation', { name: 'myself.md' }).first().waitFor({ state: 'attached' });
  console.log(`Sign-in to /dashboard signed in at ${width}px: ${Date.now() - signInStart} ms.`);
  assert.ok(
    !visited.some((path) => path.startsWith('/cloud')),
    `sign-in stays on /dashboard at ${width}px; went through ${visited.join(' → ')}`,
  );
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('verify-saw-dashboard-sign-in')),
    null,
    `the dashboard sign-in card never shows during sign-in at ${width}px`,
  );
  const flags = /** @type {{ask_enabled?:boolean,insights_enabled?:boolean}} */ (
    await (await firstPermission).json()
  );
  const insightsOn = flags.insights_enabled === true;
  const claudeOn = insightsOn || flags.ask_enabled === true;
  const agentsLabel = claudeOn ? 'Agents and insights' : 'Assistants';
  console.log(`In-app Claude on staging at ${width}px: ${claudeOn ? 'on' : 'off'}.`);
  // Reopening /dashboard restores the session from the identity cookie (prompt=none), the same way.
  visited.length = 0;
  const restoreStart = Date.now();
  await page.reload();
  await page.waitForURL(`${origin}/dashboard`, { timeout: 30000 });
  await page.getByRole('navigation', { name: 'myself.md' }).first().waitFor({ state: 'attached' });
  await page.getByText('Signing in…').waitFor({ state: 'detached', timeout: 30000 });
  console.log(`Reopened /dashboard signed in at ${width}px: ${Date.now() - restoreStart} ms.`);
  assert.ok(
    !visited.some((path) => path.startsWith('/cloud')),
    `reopening stays on /dashboard at ${width}px; went through ${visited.join(' → ')}`,
  );
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('verify-saw-dashboard-sign-in')),
    null,
    `the dashboard sign-in card never shows when reopening at ${width}px`,
  );
  // The provider's fallback after the signed login query expired (15 min): it lands on /dashboard
  // with only the cookie session. A /dashboard sign-in started 20 minutes ago must still end on /dashboard.
  visited.length = 0;
  await page.evaluate(() =>
    sessionStorage.setItem(
      'myselfmd-dashboard-login',
      JSON.stringify({
        verifier: 'expired',
        state: 'expired',
        created: Date.now() - 20 * 60_000,
        returnTo: '/dashboard',
      }),
    ),
  );
  const fallbackStart = Date.now();
  await page.goto(`${origin}/dashboard`);
  await page.waitForURL(`${origin}/dashboard`, { timeout: 30000 });
  await page.getByRole('navigation', { name: 'myself.md' }).first().waitFor({ state: 'attached' });
  await page.getByText('Signing in…').waitFor({ state: 'detached', timeout: 30000 });
  console.log(
    `Provider fallback to /dashboard signed in on /dashboard at ${width}px: ${Date.now() - fallbackStart} ms.`,
  );
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('verify-saw-dashboard-sign-in')),
    null,
    `the dashboard sign-in card never shows after the provider's fallback at ${width}px`,
  );
  assert.equal(await page.getByText('Preview with synthetic data').count(), 0, 'live, not preview');
  // One page at a time, through the side menu.
  await pages.reduce(
    (previous, [label, path]) =>
      previous.then(() =>
        visit(page, width, path === '/dashboard/agents' ? agentsLabel : label, path),
      ),
    Promise.resolve(),
  );
  // Placeholders the server doesn't compute yet say so instead of looking empty.
  await visit(page, width, 'Me', '/dashboard');
  await page.getByText('this daily number isn’t available yet').first().waitFor();
  await visit(page, width, 'Across apps', '/dashboard/across');
  assert.equal(
    await page
      .getByRole('combobox', { name: 'Against' })
      .locator('option', { hasText: 'not available yet' })
      .first()
      .getAttribute('disabled'),
    '',
  );
  await deleteDialog(page, width);
  stubbing404 = true;
  await noAccountYet(page, width);
  stubbing404 = false;
  if (process.env.CLOUD_LIVE_EXPORT === '1' && width === 1440) await exportOnce(page);
  if (!claudeOn) {
    // Deferred (owner, 2026-12-24): only the assistants, nothing about insights or a model. The
    // flag is read once per load, so the stubbed permission answers wait for the flag to be on.
    await visit(page, width, agentsLabel, '/dashboard/agents');
    await page.getByRole('heading', { level: 1, name: 'Assistants' }).waitFor();
    assert.equal(await page.getByText(/Anthropic|insight/i).count(), 0, 'no insights on Agents');
    await visit(page, width, 'Me', '/dashboard');
    assert.equal(await page.getByText(/insight/i).count(), 0, 'no insights on Me');
  } else if (process.env.CLOUD_LIVE_ASK === '1' && width === 1440) {
    await visit(page, width, 'Agents and insights', '/dashboard/agents');
    const wasOff = await askOnce(page);
    await stubbedPermission(page, width);
    // The real state after everything: the reviewer is left as it was (ingest's post-deploy check
    // expects needs_permission).
    await visit(page, width, 'Me', '/dashboard');
    const final = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/cloud/agent/permission' &&
        response.request().method() === 'GET',
    );
    await visit(page, width, 'Agents and insights', '/dashboard/agents');
    const { status } = /** @type {{status:string}} */ (await (await final).json());
    console.log(`Reviewer's agent permission at the end: ${status}.`);
    if (wasOff) assert.equal(status, 'needs_permission', 'the reviewer is left off');
  } else {
    await stubbedPermission(page, width);
  }
  assert.deepEqual(problems, [], `no failed calls or console errors at ${width}px`);
  // Me, Agents and Apps read the live agent routes, not a stand-in. Insights only while they're on.
  if (!insightsOn)
    assert.ok(!answered.has('/api/cloud/insights'), 'insights are not read while off');
  [
    ...(insightsOn ? ['/api/cloud/insights'] : []),
    '/api/cloud/assistants',
    '/api/cloud/agent/use',
    '/api/cloud/agent/permission',
  ].forEach((path) =>
    assert.ok(
      answered.has(path),
      `${path} answered at ${width}px; answered: ${[...answered].filter((p) => p.startsWith('/api/')).join(', ')}`,
    ),
  );
  await page.close();
}

mkdirSync('.local/cloud-live', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  await Promise.all([1440, 375].map((width) => check(browser, width)));
  // Last: it signs the reviewer out.
  await signInChecks(browser);
  console.log(`/dashboard checked read-only on ${origin} at 1440px and 375px.`);
} finally {
  await browser.close();
}
