/* Verifies the myself.md Cloud web app (/cloud) in Chrome with the synthetic source.
   Run after `npm run dashboard:build`. Screenshots go to ignored .local/cloud-web/. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { assets } from '../server/dashboard-assets.js';

const origin = 'https://cloud.fixture';
/** @type {[string, string][]} */
const pages = [
  ['/cloud/across', 'Across apps'],
  ['/cloud/agents', 'Agents and insights'],
  ['/cloud/shared', 'Shared with me'],
  ['/cloud/compare', 'Compare'],
  ['/cloud/sharing', 'Sharing'],
  ['/cloud/family', 'Family'],
  ['/cloud/access', 'Who looked at my data'],
  ['/cloud/apps', 'Apps and storage'],
  ['/cloud', 'Me'],
];

/** @param {import('playwright').Page} page */
async function serve(page) {
  await page.route(`${origin}/**`, (route) => {
    const asset = assets.get(new URL(route.request().url()).pathname);
    if (!asset) return route.fulfill({ status: 404, body: '' });
    const body = readFileSync(`dashboard/dist/${asset[0]}`);
    return route.fulfill({
      contentType: asset[1],
      body:
        asset[1] === 'text/html'
          ? body.toString('utf8').replace('__STYLE_NONCE__', '').replace('__PUBLIC_CONTENT__', '')
          : body,
    });
  });
  await page.route(/^https?:\/\/(?!cloud\.fixture\/)/, (route) => route.abort());
}

/** @param {import('playwright').Page} page */
async function overflow(page) {
  return Number(await page.evaluate('document.documentElement.scrollWidth - window.innerWidth'));
}

/** Open a page from the side menu. @param {import('playwright').Page} page @param {number} width @param {string} path @param {string} title */
async function visit(page, width, path, title) {
  if (width < 768) await page.getByRole('button', { name: 'Menu' }).click();
  await page
    .getByRole('navigation', { name: 'myself.md' })
    .getByRole('link', { name: title, exact: true })
    .click();
  await page.waitForURL(`${origin}${path}`);
  await page.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
  assert.equal(await page.locator('[aria-current="page"]').textContent(), title);
  if (width < 768) assert.equal(await page.locator('#cloud-menu').isVisible(), false);
  assert.ok((await overflow(page)) <= 0, `${path} overflows at ${width}px`);
}

/** @param {import('playwright').Browser} browser @param {number} width */
async function verifyWidth(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: 'dark' });
  /** @type {string[]} */
  const problems = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  await serve(page);

  await page.goto(`${origin}/cloud`);
  await page.getByRole('heading', { level: 1, name: 'Me' }).waitFor();
  await page.getByRole('heading', { name: 'Your last 30 days' }).waitFor();
  assert.ok(await page.getByText('Preview with synthetic data').isVisible());
  assert.ok(await page.getByText('[INCLUDED STORAGE]').isVisible());
  assert.equal(
    await page
      .getByRole('img', { name: /^Sleep each night/ })
      .locator('span')
      .count(),
    30,
  );
  await page.screenshot({ path: `.local/cloud-web/me-${width}.png`, fullPage: true });
  await page.getByRole('button', { name: '7 days' }).click();
  await page.getByRole('heading', { name: 'Your last 7 days' }).waitFor();
  assert.equal(
    await page
      .getByRole('img', { name: /^Sleep each night/ })
      .locator('span')
      .count(),
    7,
  );
  await page.getByRole('button', { name: 'All' }).click();
  await page.getByRole('heading', { name: /^All your history, since/ }).waitFor();
  await page.getByRole('img', { name: /^Sleep averaged by month/ }).waitFor();
  assert.ok((await overflow(page)) <= 0, `/cloud overflows at ${width}px`);

  await pages.reduce(
    (previous, [path, title]) => previous.then(() => visit(page, width, path, title)),
    Promise.resolve(),
  );
  await page.goBack();
  await page.getByRole('heading', { level: 1, name: 'Apps and storage' }).waitFor();
  await page.goto(`${origin}/cloud/sharing/new`);
  await page.getByRole('heading', { level: 1, name: 'New share' }).waitFor();
  await page.evaluate(
    "history.pushState(null, '', '/cloud/nope'); window.dispatchEvent(new Event('popstate'))",
  );
  await page.getByRole('heading', { level: 1, name: 'Page not found' }).waitFor();
  assert.deepEqual(problems, [], `no console errors at ${width}px`);
  await page.close();
}

mkdirSync('.local/cloud-web', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true, headless: true });
try {
  await Promise.all([1440, 375].map((width) => verifyWidth(browser, width)));
  console.log('Cloud web app verified at 1440px and 375px. Screenshots: .local/cloud-web/');
} finally {
  await browser.close();
}
