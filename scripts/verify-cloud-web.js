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

/** Apps and storage: failures, disconnect, export, delete. @param {import('playwright').Page} page @param {number} width */
async function verifyApps(page, width) {
  await page.goto(`${origin}/cloud/apps`);
  await page.getByRole('heading', { level: 2, name: 'Whereday' }).waitFor();
  assert.ok(
    await page.getByText('Last run failed: signed out. Open Whereday to sign in.').isVisible(),
  );
  assert.ok(await page.getByText('Daily to myself.md · Every day at 07:00').isVisible());
  assert.ok(await page.getByText('Included with your Health.md purchase.').isVisible());
  assert.ok(await page.getByText('[AGENT ALLOWANCE]').isVisible());
  await page.screenshot({ path: `.local/cloud-web/apps-${width}.png`, fullPage: true });

  const disconnect = page.getByRole('button', {
    name: 'Disconnect MacBook Pro from screentime.md',
  });
  await disconnect.click();
  await page.getByRole('dialog', { name: 'Disconnect MacBook Pro?' }).waitFor();
  await page.getByRole('button', { name: 'Cancel' }).click();
  assert.ok(await disconnect.isVisible(), 'cancel keeps the connection');
  await disconnect.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
  await page.getByText('MacBook Pro is disconnected. Its data stays here.').waitFor();
  assert.equal(await disconnect.count(), 0);
  assert.ok(await page.getByText(/^Disconnected .*What it sent stays here\.$/).isVisible());

  await page.getByRole('button', { name: 'Export all my data' }).click();
  await page.getByText('Your export is ready.', { exact: false }).waitFor();

  await page.getByRole('button', { name: 'By app or dates' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete data' });
  await dialog.getByLabel('From').selectOption('whereday');
  await dialog.getByLabel('First day').fill('2026-12-01');
  assert.equal(await dialog.getByRole('button', { name: 'Delete' }).isDisabled(), true);
  await dialog.getByLabel('First day').fill('');
  assert.ok((await overflow(page)) <= 0, `delete dialog overflows at ${width}px`);
  await page.screenshot({ path: `.local/cloud-web/apps-delete-${width}.png` });
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await page.getByText(/^Deleted\./).waitFor();
  const whereday = page.getByRole('region', { name: 'Whereday' });
  await whereday.getByText('0 MB').waitFor();

  await page.getByRole('button', { name: 'Delete my account' }).click();
  const account = page.getByRole('dialog', { name: 'Delete my account' });
  const confirm = account.getByRole('button', { name: 'Delete my account' });
  assert.equal(await confirm.isDisabled(), true);
  await account.getByLabel('Type “delete my account” to confirm').fill('delete my account');
  await confirm.click();
  await page.getByText(/^Your account is being deleted\./).waitFor();
  assert.ok((await overflow(page)) <= 0, `/cloud/apps overflows at ${width}px`);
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
  await verifyApps(page, width);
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
