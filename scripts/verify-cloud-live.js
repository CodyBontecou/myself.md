/* Read-only check of the /cloud pages against a live Worker (staging), signed in as the reviewer.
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
  ['Me', '/cloud'],
  ['Across apps', '/cloud/across'],
  ['Agents and insights', '/cloud/agents'],
  ['Shared with me', '/cloud/shared'],
  ['Compare', '/cloud/compare'],
  ['Sharing', '/cloud/sharing'],
  ['Family', '/cloud/family'],
  ['Who looked at my data', '/cloud/access'],
  ['Apps and storage', '/cloud/apps'],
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
 * @param {import('playwright').Page} page */
async function askOnce(page) {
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
}

/** @param {import('playwright').Browser} browser @param {number} width */
async function check(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: 'dark' });
  /** @type {string[]} */
  const problems = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  /** @type {Set<string>} */
  const answered = new Set();
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (response.status() < 400) answered.add(url.pathname);
    // The agent's plain refusals (no plan, no app, month used, no model) are answers, not failures.
    const refusal =
      url.pathname === '/api/cloud/agent/ask' && [403, 404, 429, 503].includes(response.status());
    if (url.pathname.startsWith('/api/cloud') && response.status() >= 400 && !refusal)
      problems.push(`${response.request().method()} ${url.pathname} → ${response.status()}`);
  });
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
  await page.goto(`${origin}/cloud`);
  await page.getByRole('button', { name: 'Reviewer sign-in' }).click();
  await page.locator('#username').fill('reviewer');
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign in as reviewer' }).click();
  await page.waitForURL(`${origin}/cloud`, { timeout: 30000 });
  assert.equal(await page.getByText('Preview with synthetic data').count(), 0, 'live, not preview');
  // One page at a time, through the side menu.
  await pages.reduce(
    (previous, [label, path]) => previous.then(() => visit(page, width, label, path)),
    Promise.resolve(),
  );
  if (process.env.CLOUD_LIVE_EXPORT === '1' && width === 1440) await exportOnce(page);
  if (process.env.CLOUD_LIVE_ASK === '1' && width === 1440) {
    await visit(page, width, 'Agents and insights', '/cloud/agents');
    await askOnce(page);
  }
  assert.deepEqual(problems, [], `no failed calls or console errors at ${width}px`);
  // Me, Agents and Apps read the live agent routes, not a stand-in.
  ['/api/cloud/insights', '/api/cloud/assistants', '/api/cloud/agent/use'].forEach((path) =>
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
  console.log(`/cloud checked read-only on ${origin} at 1440px and 375px.`);
} finally {
  await browser.close();
}
