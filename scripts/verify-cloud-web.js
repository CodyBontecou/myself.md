/* Verifies the myself.md Cloud web app (/dashboard) in Chrome with the synthetic source.
   Run after `npm run dashboard:build`. Screenshots go to ignored .local/cloud-web/. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { assets, dashboardPolicy, movedPage } from '../server/dashboard-assets.js';
import { inPageUnit } from '../dashboard/cloud/source.js';

// /cloud moved to /dashboard (2026-12-25): the apps' hard-coded links and old invites keep working,
// and the old dashboard's views land on their nearest page. Pages and files under /dashboard stay.
for (const [path, search, to] of /** @type {[string, string, string | null][]} */ ([
  ['/cloud', '', '/dashboard'],
  ['/cloud/', '', '/dashboard/'],
  ['/cloud/apps', '?from=health', '/dashboard/apps?from=health'],
  ['/cloud/invite', '', '/dashboard/invite'],
  ['/cloud/sharing/new', '', '/dashboard/sharing/new'],
  ['/dashboard', '?view=exports', '/dashboard/apps'],
  ['/dashboard', '?export=x&offset=50', '/dashboard/apps'],
  ['/dashboard', '?explore=1', '/dashboard/apps'],
  ['/dashboard', '?history=1', '/dashboard/access'],
  ['/dashboard', '?view=profiles', '/dashboard/agents'],
  ['/dashboard/', '?view=agents', '/dashboard/agents'],
  ['/dashboard', '?view=start', '/dashboard'],
  ['/dashboard', '', null],
  ['/dashboard', '?preview=synthetic', null],
  ['/dashboard/apps', '?view=exports', null],
  ['/cloudy', '', null],
  ['/dashboard/app.js', '', null],
]))
  assert.equal(movedPage(path, search), to, `${path}${search}`);

// Live sleep arrives in the route's unit; the pages show minutes. Steps pass through.
/** @param {string} metric @param {string|null} unit @param {number} value */
const converted = (metric, unit, value) =>
  inPageUnit({
    metric_id: metric,
    unit,
    series: [{ owner: null, days: [{ date: '2026-12-01', value }] }],
  }).series[0]?.days[0]?.value;
assert.equal(converted('health.sleep_minutes', 's', 25200), 420);
assert.equal(converted('health.sleep_minutes', 'h', 7), 420);
assert.equal(converted('health.sleep_minutes', 'min', 420), 420);
assert.equal(converted('health.steps', 'count', 9000), 9000);

const origin = 'https://cloud.fixture';
/** @type {[string, string][]} */
const pages = [
  ['/dashboard/across', 'Across apps'],
  ['/dashboard/agents', 'Assistants'],
  ['/dashboard/compare', 'Compare'],
  ['/dashboard/sharing', 'Sharing'],
  ['/dashboard/family', 'Family'],
  ['/dashboard/clinics', 'Clinics'],
  ['/dashboard/access', 'Who looked'],
  ['/dashboard/apps', 'Apps and storage'],
  ['/dashboard', 'Me'],
];
/** What a page is titled when its menu word is different. @type {Record<string, string>} */
const titles = {
  Me: 'Monday, December 21',
  Family: 'Lee family',
  'Who looked': 'Who looked at my data',
};

/** @param {import('playwright').Page} page */
async function serve(page, brand = '') {
  await page.route(`${origin}/**`, (route) => {
    const asset = assets.get(new URL(route.request().url()).pathname);
    if (!asset) return route.fulfill({ status: 404, body: '' });
    const body = readFileSync(`dashboard/dist/${asset[0]}`);
    return route.fulfill({
      contentType: asset[1],
      // The served policy, so a blocked font or style fails here as it would in production.
      headers:
        asset[1] === 'text/html'
          ? { 'Content-Security-Policy': dashboardPolicy('fixture', origin) }
          : {},
      body:
        asset[1] === 'text/html'
          ? body
              .toString('utf8')
              .replace('__STYLE_NONCE__', 'fixture')
              // The Worker marks a branded host's web app (worker/index.js brandDocument).
              .replace(
                '<html lang="en">',
                brand ? `<html lang="en" data-brand="${brand}">` : '<html lang="en">',
              )
              .replace('__PUBLIC_CONTENT__', '')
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
  // In the preview, every page carries ?preview=synthetic (reload and back stay in it).
  await page.waitForURL(`${origin}${path}?preview=synthetic`);
  await page
    .getByRole('heading', { level: 1, name: titles[title] ?? title, exact: true })
    .waitFor();
  assert.equal(await page.locator('[aria-current="page"]').textContent(), title);
  if (width < 768) assert.equal(await page.locator('#cloud-menu').isVisible(), false);
  assert.ok((await overflow(page)) <= 0, `${path} overflows at ${width}px`);
}

/** Apps and storage: failures, disconnect, export, delete. @param {import('playwright').Page} page @param {number} width */
async function verifyApps(page, width) {
  await page.goto(`${origin}/dashboard/apps`);
  await page.getByRole('heading', { level: 2, name: 'Whereday' }).waitFor();
  assert.ok(
    await page.getByText('Last run failed: signed out. Open Whereday to sign in.').isVisible(),
  );
  assert.ok(await page.getByText('Daily to myself.md · Every day at 07:00').isVisible());
  assert.ok(await page.getByText('Included with your Health.md purchase.').isVisible());
  // Ask your data is postponed: no questions row (owner, 2026-12-24).
  await page.getByText(/stored in the (US|EU)/).waitFor();
  assert.equal(await page.getByText('Agent use this month').count(), 0);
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
  await page.getByText(/^Your export is ready: 412 files, .+ Kept until Dec 28\.$/).waitFor();
  const parts = page.getByRole('list', { name: 'Export files' });
  await parts.getByText('Part 1').waitFor();
  await parts.getByText(/· 413 files$/).waitFor();
  await page.getByText('This synthetic preview has no file to download.').waitFor();
  await page.screenshot({ path: `.local/cloud-web/apps-export-${width}.png`, fullPage: true });

  await page.getByRole('button', { name: 'By app or dates' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete data' });
  const unplug = dialog.getByLabel('Also disconnect this app’s devices', { exact: false });
  // Disconnect and delete (ingest #188) is offered only for one app with a connected device.
  assert.equal(await unplug.count(), 0, 'no disconnect box for all apps');
  await dialog.getByLabel('From').selectOption('whereday');
  assert.ok(await unplug.isChecked(), 'disconnect starts checked');
  await unplug.uncheck();
  await dialog.getByLabel('First day').fill('2026-12-01');
  assert.equal(await dialog.getByRole('button', { name: 'Delete' }).isDisabled(), true);
  // A date range carries both approved warnings; a whole-app delete carries none.
  await dialog.getByText('Your apps may send this again.', { exact: false }).waitFor();
  await dialog.getByText('Records without a date', { exact: false }).waitFor();
  // Disconnecting too means nothing is sent again.
  await unplug.check();
  assert.equal(
    await dialog.getByText('Your apps may send this again.', { exact: false }).count(),
    0,
  );
  await page.screenshot({ path: `.local/cloud-web/apps-delete-${width}.png` });
  await dialog.getByLabel('First day').fill('');
  assert.equal(await dialog.getByRole('note').count(), 0);
  assert.ok((await overflow(page)) <= 0, `delete dialog overflows at ${width}px`);
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await page.getByText(/^Deleted\..*1 device is disconnected\.$/).waitFor();
  const whereday = page.getByRole('region', { name: 'Whereday' });
  await whereday.getByText('0 MB').waitFor();
  await whereday.getByText(/^Disconnected .*What it sent stays here\.$/).waitFor();
  await page.getByRole('button', { name: 'By app or dates' }).click();
  await dialog.getByLabel('First day').fill('2026-12-01');
  await dialog.getByLabel('Last day').fill('2026-12-07');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await page
    .getByText(/^Deleted\..*Your apps may send this again\..*Records without a date/)
    .waitFor();

  // A big delete goes on in the background (ingest): hidden at once, followed by polling, a
  // retry while it keeps trying, then the usual "Deleted." The preview does this for All apps.
  await page.getByRole('button', { name: 'By app or dates' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  const running = page.getByRole('list', { name: 'Deletes in progress' });
  await running
    .getByText('All your data: Deleting… It’s already hidden everywhere. You can close this page.')
    .waitFor();
  assert.equal(await page.getByText(/^Deleted\./).count(), 0, 'not "Deleted" while it runs');
  await running
    .getByText('All your data: Not deleted yet. It stays hidden and we keep trying.')
    .waitFor({ timeout: 5000 });
  await page.screenshot({ path: `.local/cloud-web/apps-delete-retrying-${width}.png` });
  assert.ok((await overflow(page)) <= 0, `delete progress overflows at ${width}px`);
  await running.getByRole('button', { name: 'Try again now' }).click();
  await page.getByText(/^Deleted\. It no longer shows anywhere/).waitFor({ timeout: 6000 });
  assert.equal(await running.count(), 0, 'the finished delete leaves the list');

  await page.getByRole('button', { name: 'Delete my account' }).click();
  const account = page.getByRole('dialog', { name: 'Delete my account' });
  const confirm = account.getByRole('button', { name: 'Delete my account' });
  assert.equal(await confirm.isDisabled(), true);
  // The account deletion notice (core/account-deletion.js) is shown before confirming.
  await account.getByText(/^Permanently delete your myself\.md account/).waitFor();
  await account.getByLabel('Type “delete my account” to confirm').fill('delete my account');
  await confirm.click();
  await page.getByText(/^Your account is being deleted\./).waitFor();
  assert.ok((await overflow(page)) <= 0, `/dashboard/apps overflows at ${width}px`);
}

/** Sharing and New share: the people table, edit, share with a contact, invite, stop all.
 * @param {import('playwright').Page} page @param {number} width */
async function verifySharing(page, width) {
  await page.goto(`${origin}/dashboard/sharing`);
  const people = page.getByRole('region', { name: 'Sharing with each person' });
  await people.waitFor();
  const row = (/** @type {string} */ name) =>
    people
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: new RegExp(`^${name}`) }) });
  await page
    .getByRole('region', { name: 'Your whole family' })
    .getByText('The Lee family sees Activity, Sleep', { exact: false })
    .waitFor();
  // Riley: everything that isn't sensitive, plus Places; Cycle stays off, so it isn't named.
  assert.deepEqual(await row('Riley').getByRole('cell').allTextContents(), [
    'Everything that isn’t sensitive, plus Places',
    'Activity, Sleep, Screen time',
  ]);
  // Morgan isn't in the family and only sees some of one type; an end date is said in the row.
  assert.deepEqual(await row('Morgan').getByRole('cell').allTextContents(), [
    'Activity, until Mar 1',
    'Some Activity, until Jan 31',
  ]);
  assert.deepEqual(await row('Ava').getByRole('cell').allTextContents(), [
    'Activity, Sleep',
    'Nothing',
  ]);
  const both = page.getByRole('region', { name: 'Riley and you' });
  await both
    .getByText('From the family share (no end date). From a share just for Riley (no end date).')
    .waitFor();
  assert.ok((await overflow(page)) <= 0, `/dashboard/sharing overflows at ${width}px`);
  await page.screenshot({ path: `.local/cloud-web/sharing-${width}.png`, fullPage: true });

  await people.getByRole('button', { name: 'Morgan' }).click();
  await page.getByRole('link', { name: 'Edit Morgan’s share' }).click();
  await page.getByRole('heading', { level: 1, name: 'Edit what Morgan can see' }).waitFor();
  const activity = page.getByRole('checkbox', { name: 'Activity' });
  assert.equal(await activity.isChecked(), true);
  await activity.uncheck();
  assert.equal(
    await page.getByRole('button', { name: 'Save' }).isDisabled(),
    true,
    'nothing chosen',
  );
  await page.getByRole('checkbox', { name: 'Sleep' }).check();
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Morgan can now see sleep.').waitFor();

  await page.getByRole('link', { name: 'Share with someone' }).click();
  await page.getByRole('heading', { level: 1, name: 'New share' }).waitFor();
  const audience = page.getByRole('combobox', { name: 'Share with' });
  assert.equal(await audience.locator('option', { hasText: /^Someone$/ }).count(), 1, 'unnamed');
  assert.ok(await page.getByText('Choose who to share with.').isVisible());
  await audience.selectOption({ label: 'Casey' });
  await page.getByRole('checkbox', { name: 'Heart' }).check();
  await page.getByText('Casey, and the AI assistants they connect').waitFor();
  // Weekly insights are off (owner, 2026-12-24): nothing shared can reach Anthropic, so it isn't said.
  assert.equal(await page.getByText('Anthropic', { exact: false }).count(), 0);
  assert.ok((await overflow(page)) <= 0, `/dashboard/sharing/new overflows at ${width}px`);
  await page.screenshot({ path: `.local/cloud-web/share-${width}.png`, fullPage: true });
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByText('Casey can now see heart.').waitFor();
  assert.equal(await row('Casey').count(), 1);

  await page.getByRole('link', { name: 'Share with someone' }).click();
  await audience.selectOption({ label: 'someone new, by link' });
  await page.getByRole('checkbox', { name: 'Everything that isn’t sensitive' }).check();
  await page.getByRole('button', { name: 'Create invite link' }).click();
  await page.getByRole('heading', { level: 1, name: 'Send this link yourself' }).waitFor();
  assert.equal(await page.getByText('Anthropic', { exact: false }).count(), 0);
  await page.getByRole('link', { name: 'Done' }).click();
  const invites = page.getByRole('region', { name: 'Invite links' });
  await invites.getByText('not accepted yet', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Withdraw' }).click();
  await page.getByText('The invite link no longer works.').waitFor();
  assert.equal(await invites.count(), 0);

  // From someone's row, the form already names them.
  await people.getByRole('button', { name: 'Sam' }).click();
  await page.getByRole('link', { name: 'Share more with Sam' }).click();
  await page.getByRole('heading', { level: 1, name: 'New share' }).waitFor();
  assert.equal(await audience.locator('option:checked').textContent(), 'Sam');
  // "Until a date I pick" needs the date before it can be shared.
  await page.getByRole('checkbox', { name: 'Heart' }).check();
  const share = page.getByRole('button', { name: 'Share', exact: true });
  assert.equal(await share.isDisabled(), false);
  await page.getByRole('combobox', { name: 'Until' }).selectOption({ label: 'a date I pick' });
  assert.equal(await share.isDisabled(), true, 'an end date is picked but empty');
  await page.getByLabel('Last day').fill('2027-01-15');
  await page.getByText('until Jan 15. You can stop it any time', { exact: false }).waitFor();
  assert.ok((await overflow(page)) <= 0, `the end date overflows at ${width}px`);
  await page.getByRole('link', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Stop all my sharing' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop all my sharing' }).click();
  await page.getByText('You share nothing now.').waitFor();
  // The people who share with you stay on the page.
  await page.getByText('You share nothing.', { exact: false }).waitFor();
  const cells = await row('Riley').getByRole('cell').allTextContents();
  assert.deepEqual(cells, ['Nothing', 'Activity, Sleep, Screen time']);
}

/** What others share with you (the other side of Sharing), Compare and accepting an invite.
 * @param {import('playwright').Page} page @param {number} width */
async function verifyPeople(page, width) {
  // The old "Shared with me" address opens Sharing.
  await page.goto(`${origin}/dashboard/shared`);
  await page.getByRole('heading', { level: 1, name: 'Sharing' }).waitFor();
  const people = page.getByRole('region', { name: 'Sharing with each person' });
  await people.getByRole('button', { name: 'Riley' }).waitFor();
  assert.equal(await people.getByRole('button').count(), 5);
  await page.getByText('Shares with you directly and through the family. No end date.').waitFor();
  await page.getByRole('img', { name: /^Riley’s sleep for 14 nights/ }).waitFor();
  assert.ok(await page.getByRole('img', { name: /^Riley’s screen time/ }).isVisible());
  await people.getByRole('button', { name: 'Morgan' }).click();
  assert.equal(
    await people.getByRole('button', { name: 'Morgan' }).getAttribute('aria-pressed'),
    'true',
  );
  await page.getByText('Shares with you directly. Ends Jan 31.').waitFor();
  await page.getByRole('button', { name: 'Hide from my view' }).click();
  await page.getByText('Morgan is hidden from your view.', { exact: false }).waitFor();
  // Morgan still sees your Activity, so the row stays and says their side is hidden.
  const morgan = people
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: 'Morgan' }) });
  assert.deepEqual(await morgan.getByRole('cell').allTextContents(), [
    'Activity, until Mar 1',
    'Hidden',
  ]);
  await page.getByRole('button', { name: 'Show in my view' }).click();
  await page.getByText('Morgan is back in your view.').waitFor();

  await people.getByRole('button', { name: 'Sam' }).click();
  await page.getByRole('link', { name: 'Compare with me' }).click();
  await page.getByRole('heading', { level: 1, name: 'Compare' }).waitFor();
  await page.getByText('for you and Sam.', { exact: false }).waitFor();
  const strip = page.getByRole('img', { name: /^Sam: sleep each night, last 30 days, average/ });
  await strip.waitFor();
  // Sam's five missing nights have no dot, never one at zero.
  assert.equal(await strip.locator('[data-day]').count(), 25);
  assert.ok(await page.getByText('25 of 30 nights').isVisible());
  await page.getByRole('button', { name: 'Add or remove people' }).click();
  await page.getByRole('checkbox', { name: 'Riley' }).check();
  await page.getByRole('img', { name: /^Riley: sleep each night/ }).waitFor();
  const strips = page.getByRole('region', { name: 'Sleep a night' }).getByRole('img');
  assert.equal(await strips.count(), 3);
  await page.getByRole('checkbox', { name: 'Sam' }).uncheck();
  await strip.waitFor({ state: 'detached' });
  await page
    .getByRole('combobox', { name: 'Measure' })
    .selectOption({ label: 'screen time (screentime.md)' });
  // Only Riley shares screen time; Casey and Sam can't be added.
  await page.getByRole('img', { name: /^Riley: screen time each day, last 30 days/ }).waitFor();
  assert.equal(await page.getByRole('group', { name: 'People' }).getByRole('checkbox').count(), 1);
  await page.getByRole('combobox', { name: 'Range' }).selectOption({ label: 'the last 90 days' });
  await page.getByRole('img', { name: /^Riley: screen time each day, last 90 days/ }).waitFor();
  assert.ok((await overflow(page)) <= 0, `/dashboard/compare overflows at ${width}px`);
  await page.screenshot({ path: `.local/cloud-web/compare-${width}.png`, fullPage: true });

  await page.goto(`${origin}/dashboard/invite#expired-token`);
  await page.getByRole('alert').filter({ hasText: 'expired or was already used' }).waitFor();
  await page.goto(`${origin}/dashboard/invite#synthetic-share-invite`);
  await page.getByRole('heading', { level: 1, name: 'Morgan wants to share with you' }).waitFor();
  assert.ok((await overflow(page)) <= 0, `/dashboard/invite overflows at ${width}px`);
  await page.screenshot({ path: `.local/cloud-web/invite-${width}.png`, fullPage: true });
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.getByText('Morgan now shares activity, sleep with you.').waitFor();
  // Straight to that person on Sharing.
  await page.getByRole('heading', { level: 2, name: 'Morgan and you' }).waitFor();
}

/** Family: members, guardian consent, child invites, remove, leave rules, joining by link.
 * @param {import('playwright').Page} page @param {number} width */
async function verifyFamily(page, width) {
  await page.goto(`${origin}/dashboard/family`);
  await page.getByRole('heading', { level: 1, name: 'Lee family' }).waitFor();
  const members = page.getByRole('region', { name: 'Family members' });
  assert.equal(await members.getByRole('row').count(), 6);
  const ava = await members
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: 'Ava' }) })
    .getByRole('cell')
    .allTextContents();
  assert.deepEqual(ava.slice(0, 3), ['Child', 'You, as guardian', '86 MB']);
  // Storage: yours and your child's; other adults' stays private.
  /** @param {string} name */
  const storage = async (name) =>
    (
      await members
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name }) })
        .getByRole('cell')
        .allTextContents()
    )[2];
  assert.equal(await storage('Jordan (you)'), '1.2 GB');
  assert.equal(await storage('Riley'), 'Not shown');
  assert.ok((await overflow(page)) <= 0, `/dashboard/family overflows at ${width}px`);
  await page.screenshot({ path: `.local/cloud-web/family-${width}.png`, fullPage: true });

  // Ava: collection verified, disclosure not yet. A request stays pending: no verifier yet.
  await page
    .getByText('Parental consent verified Dec 2 · signed form · notice version 2026-12-22-draft')
    .waitFor();
  await page
    .getByText('Needs your verified consent. Until then, nobody', { exact: false })
    .waitFor();
  await page.getByRole('button', { name: 'Give consent to sharing their data' }).click();
  const consent = page.getByRole('dialog', { name: 'Consent to sharing Ava’s data' });
  const proceed = consent.getByRole('button', { name: 'Continue to card check' });
  assert.equal(await proceed.isDisabled(), true);
  await consent.getByText('a 0.50 charge that is refunded right away', { exact: false }).waitFor();
  // The notice is the reviewed text, with the child's name, and no draft label.
  const text = consent.getByRole('document', { name: 'Consent notice' });
  await text.getByRole('heading', { name: 'Why we’re asking' }).waitFor();
  await text.getByRole('heading', { name: 'Seeing and deleting Ava’s data' }).waitFor();
  await text.getByText('we don’t store anything Ava’s apps send', { exact: false }).waitFor();
  assert.equal(await text.getByText('Draft, pending legal review', { exact: false }).count(), 0);
  assert.equal(await text.getByText('{child}', { exact: false }).count(), 0);
  await page.screenshot({ path: `.local/cloud-web/family-notice-${width}.png` });
  await consent.getByRole('checkbox').check();
  await proceed.click();
  // The synthetic card check returns at once, as Stripe would after payment.
  await page.getByText('Verified. The 0.50 charge was refunded.').waitFor();
  assert.equal(new URL(page.url()).search, '?preview=synthetic', 'the return query is dropped');
  await page
    .getByText('Parental consent verified Dec 21 · card check · notice version 2026-12-23')
    .waitFor();
  assert.equal(await page.getByRole('button', { name: /^Give consent/ }).count(), 0);
  await page.screenshot({ path: `.local/cloud-web/family-verified-${width}.png`, fullPage: true });

  // With consent to sharing verified, the guardian can widen Ava's sharing.
  await page.getByRole('link', { name: 'Manage Ava’s sharing' }).click();
  await page.getByRole('heading', { level: 1, name: 'Ava’s sharing' }).waitFor();
  assert.equal(
    await page.getByRole('heading', { name: 'Sharing needs your verified consent' }).count(),
    0,
  );
  await page.getByRole('link', { name: 'Share with someone' }).click();
  await page
    .getByRole('combobox', { name: 'Share with' })
    .selectOption({ label: 'the whole family' });
  await page.getByRole('checkbox', { name: 'Sleep' }).check();
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByText('The family can now see sleep of Ava’s data.').waitFor();
  // In-app links from here: a reload would start the synthetic data over.
  await page.getByRole('link', { name: '← Family' }).click();
  await page.getByRole('heading', { level: 1, name: 'Lee family' }).waitFor();

  // Withdrawing consent to sharing stops Ava's shares; nothing is deleted.
  await page.getByRole('button', { name: 'Withdraw consent to sharing their data' }).click();
  const withdraw = page.getByRole('dialog', {
    name: 'Withdraw consent to sharing Ava’s data?',
  });
  await withdraw.getByText('Every share of Ava’s data stops at once', { exact: false }).waitFor();
  await withdraw.getByRole('button', { name: 'Withdraw consent' }).click();
  await page.getByText('Consent withdrawn. Nothing of Ava’s is shared now.').waitFor();
  await page.getByRole('button', { name: 'Give consent to sharing their data' }).waitFor();
  await page.getByRole('link', { name: 'Manage Ava’s sharing' }).click();
  await page.getByRole('heading', { name: 'Sharing needs your verified consent' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Share with someone' }).count(), 0);
  await page.getByRole('link', { name: '← Family' }).click();
  await page.getByRole('heading', { level: 1, name: 'Lee family' }).waitFor();

  // The guardian deletes some of Ava's data, by dates.
  await page.getByRole('button', { name: 'Delete Ava’s data' }).click();
  const erase = page.getByRole('dialog', { name: 'Delete Ava’s data' });
  await erase.getByLabel('First day').fill('2026-12-01');
  await erase.getByLabel('Last day').fill('2026-12-07');
  await erase.getByRole('button', { name: 'Delete' }).click();
  await page.getByText('Deleted Ava’s data.', { exact: false }).waitFor();
  // Everything of Ava's goes on in the background, like the guardian's own big deletes.
  await page.getByRole('button', { name: 'Delete Ava’s data' }).click();
  await erase.getByRole('button', { name: 'Delete' }).click();
  await page
    .getByRole('list', { name: 'Deletes in progress' })
    .getByText('All of Ava’s data: Deleting…', { exact: false })
    .waitFor();
  // The guardian follows it through the child's job route.
  await page
    .getByRole('list', { name: 'Deletes in progress' })
    .getByText('All of Ava’s data: Not deleted yet.', { exact: false })
    .waitFor({ timeout: 5000 });

  await page.getByRole('radio', { name: /^A child/ }).check();
  await page.getByLabel('Birth month').fill('2008-01');
  await page.getByLabel('Country (2 letters)').fill('us');
  await page.getByRole('button', { name: 'Create invite link' }).click();
  await page.getByRole('alert').filter({ hasText: 'invite them as a member' }).waitFor();
  await page.getByLabel('Birth month').fill('2017-04');
  await page.getByRole('button', { name: 'Create invite link' }).click();
  await page.getByText('/dashboard/invite#', { exact: false }).waitFor();
  // The same link as a QR code, for a phone in the room.
  await page.getByRole('img', { name: 'QR code of the invite link' }).waitFor();
  await page.screenshot({ path: `.local/cloud-web/family-invite-${width}.png`, fullPage: true });
  await page.getByText('Child invite · expires Dec 28').waitFor();
  await page.getByRole('button', { name: 'Withdraw child invite' }).click();
  await page.getByText('Child invite · expires Dec 28').waitFor({ state: 'detached' });

  await members.getByRole('button', { name: 'Remove Riley' }).click();
  await page
    .getByRole('dialog', { name: 'Remove Riley from the family?' })
    .getByRole('button', { name: 'Remove' })
    .click();
  await page.getByText('Riley is no longer in the family.').waitFor();
  assert.equal(await members.getByRole('row').count(), 5);

  await page.getByRole('button', { name: 'Leave family' }).click();
  const leave = page.getByRole('dialog', { name: 'Leave the Lee family?' });
  await leave.getByRole('button', { name: 'Leave family' }).click();
  await leave.getByText('A guardian stays while their children are in the family.').waitFor();
  await leave.getByRole('button', { name: 'Cancel' }).click();

  await page.goto(`${origin}/dashboard/invite#synthetic-child-invite`);
  await page.getByRole('heading', { level: 1, name: 'Join the Park family' }).waitFor();
  await page.getByText('Alex will be your guardian.', { exact: false }).waitFor();
  const join = page.getByRole('button', { name: 'Join family' });
  assert.equal(await join.isDisabled(), true, 'a child confirms the guardian first');
  await page.getByRole('checkbox', { name: 'I understand Alex will be my guardian' }).check();
  assert.ok((await overflow(page)) <= 0, `family invite overflows at ${width}px`);
  await page.screenshot({ path: `.local/cloud-web/invite-family-${width}.png`, fullPage: true });
  await join.click();
  await page
    .getByRole('alert')
    .filter({ hasText: 'You’re already in a family. Leave it first.' })
    .waitFor();
}

/** A guardian managing a ward's sharing (`?owner=`), before consent to sharing is verified.
 * @param {import('playwright').Page} page @param {number} width */
async function verifyGuardian(page, width) {
  await page.goto(`${origin}/dashboard/family`);
  await page.getByRole('link', { name: 'Manage Ava’s sharing' }).click();
  await page.waitForURL(`${origin}/dashboard/sharing?owner=h_ava&preview=synthetic`);
  await page.getByRole('heading', { level: 1, name: 'Ava’s sharing' }).waitFor();
  await page.getByRole('heading', { name: 'Sharing needs your verified consent' }).waitFor();
  await page.getByRole('heading', { name: 'Ava doesn’t share anything' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Share with someone' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Stop all sharing' }).isDisabled(), true);
  assert.ok((await overflow(page)) <= 0, `ward sharing overflows at ${width}px`);
  await page.screenshot({ path: `.local/cloud-web/sharing-ward-${width}.png`, fullPage: true });

  // The form names Ava's people (her family only, and you), and can't widen without consent.
  await page.goto(`${origin}/dashboard/sharing/new?owner=h_ava`);
  await page.getByRole('heading', { level: 1, name: 'Share Ava’s data' }).waitFor();
  const audience = page.getByRole('combobox', { name: 'Share with' });
  assert.equal(await audience.locator('option', { hasText: 'Morgan' }).count(), 0, 'family only');
  await audience.selectOption({ label: 'You' });
  await page.getByRole('checkbox', { name: 'Sleep' }).check();
  await page.getByText('Jordan will see Sleep of Ava’s data.', { exact: false }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Share', exact: true }).isDisabled(), true);
  assert.ok((await overflow(page)) <= 0, `ward share form overflows at ${width}px`);
  // A child's data below the age of digital consent is never sent to a model provider.
  assert.equal(await page.getByText('to Anthropic', { exact: false }).count(), 0);
  await page.screenshot({ path: `.local/cloud-web/share-ward-${width}.png`, fullPage: true });
  await page.getByRole('link', { name: 'Give consent on the Family page' }).click();
  await page.getByRole('heading', { level: 1, name: 'Lee family' }).waitFor();

  // Someone who isn't your ward: refused, as the routes answer 404.
  await page.goto(`${origin}/dashboard/sharing?owner=h_riley`);
  await page
    .getByRole('alert')
    .filter({ hasText: 'You can only manage the sharing of a child whose guardian you are.' })
    .waitFor();
}

/** Who looked at my data: reads by people and assistants, filters.
 * @param {import('playwright').Page} page @param {number} width */
async function verifyAccess(page, width) {
  await page.goto(`${origin}/dashboard/access`);
  await page.getByRole('heading', { level: 1, name: 'Who looked at my data' }).waitFor();
  const reads = page.getByRole('region', { name: 'Reads' }).getByRole('listitem');
  await reads.first().waitFor();
  assert.equal(await reads.count(), 12);
  await reads.first().getByText('Riley’s assistant').waitFor();
  await reads
    .first()
    .getByText('read 14 records of Sleep, Dec 7 to Dec 20, through Claude.', { exact: false })
    .waitFor();
  await page.getByRole('heading', { level: 2, name: 'Yesterday' }).waitFor();
  assert.ok((await overflow(page)) <= 0, `/dashboard/access overflows at ${width}px`);
  await page.screenshot({ path: `.local/cloud-web/access-${width}.png`, fullPage: true });

  await page.getByRole('checkbox', { name: 'Assistants and agents only' }).check();
  await page.getByText('on the web.', { exact: false }).first().waitFor({ state: 'detached' });
  assert.equal(await reads.count(), 7);
  await page.getByLabel('Show').selectOption({ label: 'Morgan' });
  await page.getByText('Riley’s assistant').first().waitFor({ state: 'detached' });
  assert.equal(await reads.count(), 2);
  await page.getByText('looked at what you share, through ChatGPT.', { exact: false }).waitFor();
  await page.getByLabel('Show').selectOption({ label: 'Sam' });
  await page.getByRole('heading', { name: 'Nobody has read anything' }).waitFor();
}

/** The sharing name, on Sharing: saved, shown in the menu, and refused when empty.
 * @param {import('playwright').Page} page @param {number} width */
async function verifySharingName(page, width) {
  await page.goto(`${origin}/dashboard/sharing`);
  const panel = page.getByRole('region', { name: 'Your sharing name' });
  const field = panel.getByRole('textbox', { name: 'Name' });
  await panel.getByText('your sign-in name and email are never shown', { exact: false }).waitFor();
  assert.equal(await field.inputValue(), 'Jordan');
  const save = panel.getByRole('button', { name: 'Save name' });
  assert.equal(await save.isDisabled(), true, 'nothing changed yet');
  await field.fill('   ');
  assert.equal(await save.isDisabled(), true, 'an empty name');
  await field.fill('Jordan L.');
  await save.click();
  await panel.getByText('People now see you as Jordan L.').waitFor();
  if (width < 768) await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('navigation', { name: 'myself.md' }).getByText('Jordan L.').waitFor();
  assert.ok((await overflow(page)) <= 0, `/dashboard/sharing overflows at ${width}px`);
}

/** Assistants, with in-app Claude deferred (owner, 2026-12-24): only the assistants people connect
 * over MCP. No insights, no question box, no model named. Me has no insights panel.
 * @param {import('playwright').Page} page @param {number} width */
async function verifyAssistants(page, width) {
  await page.goto(`${origin}/dashboard/agents`);
  await page.getByRole('heading', { level: 1, name: 'Assistants' }).waitFor();
  assert.equal(await page.title(), 'Assistants · myself.md');
  const assistants = page.getByRole('list', { name: 'Connected assistants' });
  await assistants.getByText('last connected 2 h ago', { exact: false }).waitFor();
  await page.getByText(`${origin}/mcp`).waitFor();
  assert.equal(await page.getByRole('region', { name: 'Weekly insights' }).count(), 0);
  assert.equal(await page.getByRole('region', { name: 'Ask your data' }).count(), 0);
  assert.equal(await page.getByRole('textbox', { name: 'Message' }).count(), 0);
  assert.equal(await page.getByText(/Anthropic|insight/i).count(), 0);
  // Assistants may narrow sharing, never widen it (agents #204, #209).
  await page
    .getByRole('region', { name: 'What they can change' })
    .getByText('They can’t share more, or change a child’s sharing.')
    .waitFor();
  assert.ok((await overflow(page)) <= 0, `/dashboard/agents overflows at ${width}px`);
  await page.screenshot({ path: `.local/cloud-web/assistants-${width}.png`, fullPage: true });
  // Disconnect one assistant: a confirmation that says what it means, then a shorter list.
  await assistants.getByRole('button', { name: 'Disconnect ChatGPT' }).click();
  const dialog = page.getByRole('dialog', { name: 'Disconnect ChatGPT?' });
  await dialog.getByText('loses access within 5 minutes', { exact: false }).waitFor();
  await dialog.getByRole('button', { name: 'Disconnect' }).click();
  await page.getByText('ChatGPT is disconnected.').waitFor();
  assert.equal(await assistants.getByRole('listitem').count(), 1);
  await assistants.getByRole('button', { name: 'Disconnect Claude' }).waitFor();
  // Me and Apps don't mention insights either.
  await page.goto(`${origin}/dashboard`);
  await page.getByRole('img', { name: /^Sleep each night/ }).waitFor();
  assert.equal(await page.getByRole('region', { name: "This week's insights" }).count(), 0);
  assert.equal(await page.getByText(/insight/i).count(), 0);
  await page.goto(`${origin}/dashboard/apps`);
  await page.getByRole('heading', { level: 2, name: 'Whereday' }).waitFor();
  assert.equal(await page.getByText(/insight/i).count(), 0);
}

/** With the server's insights flag on (the preview's sessionStorage switch): weekly insights with
 * their one-time permission and off switch, on Agents and on Me, and the Anthropic line when sharing.
 * Ask your data stays off: no question box.
 * @param {import('playwright').Page} page @param {number} width */
async function verifyInsightsOn(page, width) {
  await page.evaluate("sessionStorage.setItem('myselfmd-cloud-preview-insights', '1')");
  await page.goto(`${origin}/dashboard`);
  await page.getByRole('region', { name: "This week's insights" }).waitFor();
  await page.goto(`${origin}/dashboard/sharing/new`);
  await page.getByRole('combobox', { name: 'Share with' }).selectOption({ label: 'Casey' });
  await page.getByRole('checkbox', { name: 'Heart' }).check();
  await page
    .getByText('Their myself.md weekly insights can also send what you share to Anthropic', {
      exact: false,
    })
    .waitFor();
  await page.goto(`${origin}/dashboard/apps`);
  await page.getByText('from any insight that cited it', { exact: false }).first().waitFor();
  await page.goto(`${origin}/dashboard/agents`);
  await page.getByRole('heading', { level: 1, name: 'Agents and insights' }).waitFor();
  const weekly = page.getByRole('region', { name: 'Weekly insights' });
  await weekly.getByText('You and Riley both sleep less on Sunday nights.').waitFor();
  assert.equal(await weekly.locator('article').count(), 4);
  await weekly.getByText('Patterns in your data, not medical advice.').waitFor();
  await weekly
    .getByText(
      'Written with Claude by Anthropic, from your data and what others share with you, if they’ve turned on insights too.',
    )
    .waitFor();
  assert.equal(await page.getByRole('region', { name: 'Ask your data' }).count(), 0);
  assert.equal(await page.getByRole('textbox', { name: 'Message' }).count(), 0);
  // Off until the person agrees once: the server's words, shown as sent.
  const consent = weekly.getByRole('group', { name: /^Turn on/ });
  await consent.getByText(/to Anthropic, which runs the AI model/).waitFor();
  assert.equal(
    await consent.getByRole('link', { name: 'Privacy policy' }).getAttribute('href'),
    '/privacy',
  );
  assert.ok((await overflow(page)) <= 0, `/dashboard/agents overflows at ${width}px`);
  await page.screenshot({
    path: `.local/cloud-web/agents-permission-${width}.png`,
    fullPage: true,
  });
  await consent.getByRole('button', { name: 'Not now' }).click();
  await weekly.getByText('Weekly insights are off. Nothing is sent.').waitFor();
  await weekly.getByRole('button', { name: 'Turn on…' }).click();
  await consent.getByRole('button', { name: 'Turn on', exact: true }).click();
  await weekly.getByText('Weekly insights are on.').waitFor();
  assert.equal(await consent.count(), 0);
  const assistants = page.getByRole('list', { name: 'Connected assistants' });
  await assistants.getByText('last connected 2 h ago', { exact: false }).waitFor();
  await page.getByText(`${origin}/mcp`).waitFor();
  assert.ok((await overflow(page)) <= 0, `/dashboard/agents overflows at ${width}px`);
  await page.screenshot({ path: `.local/cloud-web/agents-${width}.png`, fullPage: true });
  // The off switch: insights already written stay.
  await weekly.getByRole('button', { name: 'Turn off' }).click();
  await weekly.getByText('Weekly insights are off. Nothing is sent.').waitFor();
  assert.equal(await weekly.locator('article').count(), 4);
}

/** Someone with Health.md data only. Whereday and screentime.md can send since 2026-12-25 (owner), so
 * their empty states say how to connect them; nothing offers a measure with no data, and nothing
 * overflows.
 * @param {import('playwright').Page} page @param {number} width */
async function verifyHealthOnly(page, width) {
  await page.evaluate(
    "sessionStorage.removeItem('myselfmd-cloud-preview-insights'); sessionStorage.setItem('myselfmd-cloud-preview-health-only', '1')",
  );
  await page.goto(`${origin}/dashboard`);
  await page.getByRole('heading', { level: 1, name: 'Monday, December 21' }).waitFor();
  await page.getByRole('img', { name: /^Sleep each night/ }).waitFor();
  assert.equal(await page.getByText('Not connected. Connect it in Apps and storage.').count(), 2);
  assert.equal(await page.getByText(/joins soon/).count(), 0);
  await page.getByRole('img', { name: /^Sleep each night/ }).waitFor();
  assert.equal(await page.getByRole('img', { name: /^Screen time/ }).count(), 0);
  assert.ok((await overflow(page)) <= 0, `/dashboard overflows at ${width}px (Health.md only)`);
  await page.screenshot({ path: `.local/cloud-web/me-health-only-${width}.png`, fullPage: true });
  await page.goto(`${origin}/dashboard/across`);
  await page.getByRole('img', { name: /^Sleep and steps over 90 days/ }).waitFor();
  const against = page.getByRole('combobox', { name: 'Against' });
  assert.equal(
    await against
      .locator('option', { hasText: 'Away from home (Whereday) · no data yet' })
      .getAttribute('disabled'),
    '',
  );
  assert.ok(
    (await overflow(page)) <= 0,
    `/dashboard/across overflows at ${width}px (Health.md only)`,
  );
  await page.goto(`${origin}/dashboard/apps`);
  await page.getByRole('heading', { level: 2, name: 'Health.md' }).waitFor();
  await page
    .getByText('Not connected. In Whereday, add myself.md as a destination in an automation.')
    .waitFor();
  assert.equal(await page.getByText(/can send to myself\.md soon/).count(), 0);
  await page.goto(`${origin}/dashboard/shared`);
  await page.getByText('Screen time, no data').waitFor();
  await page.goto(`${origin}/dashboard/family`);
  await page.getByRole('heading', { name: 'Family plan' }).waitFor();
  assert.equal(await page.getByText('agent use', { exact: false }).count(), 0);
  // Beta: no price or storage placeholders on a page people see.
  assert.equal(await page.getByText(/\[FAMILY/).count(), 0, 'no [FAMILY …] placeholders');
}

/** Across apps: two of your own measures over time, each day as a point, and the comparison.
 * @param {import('playwright').Page} page @param {number} width */
async function verifyAcross(page, width) {
  await page.goto(`${origin}/dashboard/across`);
  await page.getByRole('heading', { level: 1, name: 'Across apps' }).waitFor();
  // Default: sleep against phone use after 11 pm (owner decision, 2026-12-23).
  await page.getByRole('img', { name: /^Sleep and phone use after 11 pm over 90 days/ }).waitFor();
  await page
    .getByRole('img', { name: /^\d+ nights: sleep against phone use after 11 pm/ })
    .waitFor();
  await page
    .getByText(/^On the \d+ nights with more than .+ of phone use after 11 pm, your sleep averaged/)
    .waitFor();
  // Last night's value waits for this morning's screen time: a hollow dot and a note.
  await page.getByText('Hollow dots may still change', { exact: false }).waitFor();
  assert.ok((await overflow(page)) <= 0, `/dashboard/across overflows at ${width}px`);
  await page.screenshot({ path: `.local/cloud-web/across-${width}.png`, fullPage: true });
  await page
    .getByRole('combobox', { name: 'Against' })
    .selectOption({ label: 'Steps (Health.md)' });
  await page.getByRole('img', { name: /^Sleep and steps over 90 days/ }).waitFor();
  await page.getByRole('combobox', { name: 'Range' }).selectOption({ label: 'Last 30 days' });
  await page.getByRole('img', { name: /^Sleep and steps over 30 days/ }).waitFor();
  // The measure picked on one side can't be picked on the other.
  assert.equal(
    (await page
      .getByRole('combobox', { name: 'Compare' })
      .locator('option', { hasText: 'Steps (Health.md)' })
      .getAttribute('disabled')) !== null,
    true,
  );
  // It led to the chat, which is postponed.
  assert.equal(await page.getByRole('link', { name: 'Ask about this' }).count(), 0);
}

/** Coming back from the card check: cancelled, or a session that wasn't paid.
 * @param {import('playwright').Page} page */
async function verifyCardReturn(page) {
  await page.goto(`${origin}/dashboard/family?card_check=cancelled&child=h_ava`);
  await page
    .getByText('You cancelled the card check, so nothing was charged.', { exact: false })
    .waitFor();
  assert.equal(new URL(page.url()).search, '?preview=synthetic');
  await page.goto(`${origin}/dashboard/family?card_check=cs_test_unpaid&child=h_ava`);
  const refused = page
    .getByRole('alert')
    .filter({ hasText: 'The card check didn’t go through, so nothing was verified.' });
  await refused.waitFor();
  // Nothing is pending on a fresh load, so trying again is refused with the server's reason.
  await refused.getByRole('button', { name: 'Try again' }).click();
  await page.getByText('Nothing is waiting for a card check.').waitFor();
}

/** Signed out (the fixture has no sign-in config): the sign-in screen, then the preview.
 * @param {import('playwright').Page} page @param {number} width */
async function verifySignedOut(page, width) {
  await page.goto(`${origin}/dashboard/sharing`);
  await page.getByRole('heading', { level: 2, name: 'Sign in to myself.md Cloud' }).waitFor();
  await page.getByRole('button', { name: 'Reviewer sign-in' }).waitFor();
  assert.equal(await page.getByText('Preview with synthetic data.').count(), 0);
  await page.getByRole('button', { name: 'Look around with made-up data' }).click();
  await page.getByRole('heading', { level: 1, name: 'Sharing' }).waitFor();
  await page
    .getByText('Preview with synthetic data. Nothing here belongs to a real person.')
    .waitFor();
  await page.getByRole('button', { name: 'Sign in instead' }).click();
  await page.getByRole('heading', { level: 2, name: 'Sign in to myself.md Cloud' }).waitFor();
  // "Sign in instead" takes the preview off the URL: a reload stays on the sign-in.
  assert.equal(new URL(page.url()).search, '', 'no preview query after Sign in instead');
  await page.reload();
  await page.getByRole('heading', { level: 2, name: 'Sign in to myself.md Cloud' }).waitFor();
  // The owner's report (2026-12-26): after the preview, a full load without ?preview=synthetic
  // (/ and /login end on /dashboard) is the sign-in, not the preview.
  await page.getByRole('button', { name: 'Look around with made-up data' }).click();
  await page.getByRole('heading', { level: 1, name: 'Sharing' }).waitFor();
  assert.equal(new URL(page.url()).search, '?preview=synthetic', 'the preview is in the URL');
  // In-app navigation keeps it, so reload, deep links and back stay in the preview.
  await visit(page, width, '/dashboard/apps', 'Apps and storage');
  await page.reload();
  await page.getByRole('heading', { level: 1, name: 'Apps and storage' }).waitFor();
  await page.goBack();
  await page.waitForURL(`${origin}/dashboard/sharing?preview=synthetic`);
  await page.getByRole('heading', { level: 1, name: 'Sharing' }).waitFor();
  await page.goto(`${origin}/dashboard/family?preview=synthetic`);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  assert.ok(await page.getByText('Preview with synthetic data.').first().isVisible());
  for (const path of ['/dashboard', '/dashboard/sharing']) {
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    await page.goto(`${origin}${path}`);
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    await page.getByRole('heading', { level: 2, name: 'Sign in to myself.md Cloud' }).waitFor();
  }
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
  await verifySignedOut(page, width);
  // The fixture serves no /dashboard/config, so signing in logs 404s; nothing else may.
  problems.length = 0;
  // Everything below runs on the synthetic preview; the live source is checked on staging.
  // The preview lives in the URL (`?preview=synthetic`); this run opens every page in it.
  await page.addInitScript(`{
    const url = new URL(location.href);
    if (url.pathname.startsWith('/dashboard') && !url.searchParams.has('preview')) {
      url.searchParams.set('preview', 'synthetic');
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    }
  }`);

  await page.goto(`${origin}/dashboard`);
  await page.getByRole('heading', { level: 1, name: 'Monday, December 21' }).waitFor();
  await page.getByText(/^You slept .+ a night over the last 30 days/).waitFor();
  assert.ok(await page.getByText('Preview with synthetic data').isVisible());
  // myself.md shows every app (a Health.md host shows Health.md only: verifyHealthmdOnly).
  assert.match(await page.locator('body').innerText(), /Whereday/);
  assert.ok(await page.getByRole('link', { name: 'Across apps' }).count());
  // No storage limit announced: the amount used alone, no bar.
  assert.ok(await page.getByText('1.2 GB used').first().isVisible());
  assert.equal(await page.getByText('[INCLUDED STORAGE]').count(), 0);
  // The page font is served from /dashboard too, accented letters included.
  assert.deepEqual(
    await page.evaluate(
      `Promise.all(['a', '\u0142'].map((text) => document.fonts.load("16px 'Atkinson Hyperlegible Next'", text))).then((sets) => sets.map((faces) => faces.map((face) => face.status)))`,
    ),
    [['loaded'], ['loaded']],
    'Atkinson Hyperlegible Next loads',
  );
  // The note marks (#, -) use Geist Mono, served from /dashboard.
  assert.equal(
    await page.evaluate(
      `document.fonts.ready.then(() => document.fonts.load("16px 'Geist Mono'")).then((faces) => faces.length > 0 && getComputedStyle(document.querySelector('.cl-notes > li'), '::before').fontFamily.startsWith('"Geist Mono"'))`,
    ),
    true,
    'Geist Mono loads for the marks',
  );
  assert.equal(
    await page
      .getByRole('img', { name: /^Sleep each night/ })
      .locator('span')
      .count(),
    30,
  );
  await page.screenshot({ path: `.local/cloud-web/me-${width}.png`, fullPage: true });
  const range = page.getByRole('combobox', { name: 'Show' });
  await range.selectOption({ label: 'the last 7 days' });
  await page.getByText(/^You slept .+ a night over the last 7 days/).waitFor();
  assert.equal(
    await page
      .getByRole('img', { name: /^Sleep each night/ })
      .locator('span')
      .count(),
    7,
  );
  await range.selectOption({ label: 'all history' });
  await page.getByText(/^You slept .+ a night over all your history/).waitFor();
  await page.getByRole('img', { name: /^Sleep averaged by month/ }).waitFor();
  assert.ok((await overflow(page)) <= 0, `/dashboard overflows at ${width}px`);

  await pages.reduce(
    (previous, [path, title]) => previous.then(() => visit(page, width, path, title)),
    Promise.resolve(),
  );
  await page.goBack();
  await page.getByRole('heading', { level: 1, name: 'Apps and storage' }).waitFor();
  await page.goto(`${origin}/dashboard/sharing/new`);
  await page.getByRole('heading', { level: 1, name: 'New share' }).waitFor();
  await page.evaluate(
    "history.pushState(null, '', '/dashboard/nope'); window.dispatchEvent(new Event('popstate'))",
  );
  await page.getByRole('heading', { level: 1, name: 'Page not found' }).waitFor();
  await verifyApps(page, width);
  await verifySharing(page, width);
  await verifyPeople(page, width);
  await verifyGuardian(page, width);
  await verifyFamily(page, width);
  await verifyCardReturn(page);
  await verifyAccess(page, width);
  await verifyAcross(page, width);
  await verifyAssistants(page, width);
  await verifySharingName(page, width);
  // Last: it turns the preview's insights flag on for the rest of this page's tab.
  await verifyInsightsOn(page, width);
  await verifyHealthOnly(page, width);
  assert.deepEqual(problems, [], `no console errors at ${width}px`);
  await page.close();
}

/** Words of other apps that a Health.md host never shows (owner, 2026-12-26). */
const otherApps = /Whereday|screentime|Screen time|Across apps|Phone use after/i;
/** Every page of the web app on a Health.md host, in the preview and as an account that also holds
 * other apps' data (the all-apps preview): nothing names another app; their data is "other data".
 * @param {import('playwright').Browser} browser @param {boolean} allApps */
async function verifyHealthmdOnly(browser, allApps) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await serve(page, 'healthmd');
  await page.addInitScript(`{
    ${allApps ? "sessionStorage.setItem('myselfmd-cloud-preview-all-apps', '1');" : ''}
    const url = new URL(location.href);
    if (url.pathname.startsWith('/dashboard') && !url.searchParams.has('preview')) {
      url.searchParams.set('preview', 'synthetic');
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    }
  }`);
  const tag = allApps ? 'all-apps' : 'preview';
  for (const [path, heading] of /** @type {const} */ ([
    ['/dashboard', 'Monday, December 21'],
    ['/dashboard/agents', /Assistants|Agents/],
    ['/dashboard/compare', 'Compare'],
    ['/dashboard/sharing', 'Sharing'],
    ['/dashboard/sharing/new', 'New share'],
    ['/dashboard/family', /./],
    ['/dashboard/clinics', 'Clinics'],
    ['/dashboard/access', 'Who looked at my data'],
    ['/dashboard/apps', 'Apps and storage'],
  ])) {
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    await page.goto(`${origin}${path}`);
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    await page.getByRole('heading', { level: 1, name: heading }).first().waitFor();
    const loading = page.getByText(/^Loading/).first();
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    if (await loading.count()) await loading.waitFor({ state: 'hidden', timeout: 10000 });
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    await page.waitForTimeout(300);
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    const text = await page.locator('body').innerText();
    assert.doesNotMatch(text, otherApps, `${tag} ${path} names another app`);
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    await page.screenshot({
      path: `.local/cloud-web/healthmd-${tag}${path.replaceAll('/', '-')}.png`,
      fullPage: true,
    });
  }
  // The cross-app page isn't there.
  await page.goto(`${origin}/dashboard/across`);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), otherApps);
  if (allApps) {
    // Other apps' data still counts and stays deletable as part of everything.
    await page.goto(`${origin}/dashboard/apps`);
    await page.getByRole('heading', { name: 'Other data' }).waitFor();
    await page.getByRole('button', { name: 'By app or dates' }).click();
    assert.ok(await page.getByRole('option', { name: 'All my data' }).count());
  }
  await page.close();
}

/** A JSON answer for the signed-in fixture. @param {unknown} body */
const reply = (body, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

/**
 * Signed in (a synthetic operator account, the API answered here): myself.md's menu has Analytics
 * preferences and, for an operator, Product analytics; a Health.md host's has neither, and sends
 * no analytics request at all (owner, 2026-12-27: no analytics on cloud.healthmd.app).
 * @param {import('playwright').Browser} browser @param {'' | 'healthmd'} brand
 */
async function verifySignedInMenu(browser, brand) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await serve(page, brand);
  /** @type {string[]} */
  const analytics = [];
  page.on('request', (request) => {
    if (/\/api\/analytics\/|cloudflareinsights/.test(request.url())) analytics.push(request.url());
  });
  await page.route(`${origin}/dashboard/config`, (route) =>
    route.fulfill(reply({ issuer: origin, clientId: 'myselfmd-dashboard' })),
  );
  await page.route(`${origin}/get-session`, (route) => route.fulfill(reply({}, 404)));
  await page.route(`${origin}/protocol/openid-connect/token`, (route) =>
    route.fulfill(reply({ access_token: 'synthetic-fixture', expires_in: 600 })),
  );
  await page.route(`${origin}/api/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/analytics/access') return route.fulfill(reply({ operator: true }));
    if (path === '/api/analytics/preferences') return route.fulfill(reply({ enabled: false }));
    if (path === '/api/account') return route.fulfill(reply({ subject: 'synthetic-operator' }));
    if (path === '/api/cloud/profile') return route.fulfill(reply({ name: 'Jordan' }));
    return route.fulfill(reply({ error: 'Not in this fixture.' }, 404));
  });
  await page.goto(`${origin}/dashboard`);
  await page.evaluate(
    `sessionStorage.setItem('myselfmd-dashboard-login',JSON.stringify({verifier:'synthetic-pkce',state:'menu',created:Date.now(),returnTo:'/dashboard'}))`,
  );
  await page.goto(`${origin}/dashboard/callback?code=synthetic&state=menu`);
  await page.getByRole('button', { name: 'Connected logins' }).waitFor();
  await page.waitForTimeout(500);
  const preferences = page.getByRole('button', { name: 'Analytics preferences' });
  const report = page.getByRole('link', { name: 'Product analytics' });
  const text = await page.locator('body').innerText();
  await page.screenshot({ path: `.local/cloud-web/signed-in-menu-${brand || 'myselfmd'}.png` });
  if (brand) {
    assert.equal(await preferences.count(), 0, 'Health.md host: no Analytics preferences');
    assert.equal(await report.count(), 0, 'Health.md host: no Product analytics');
    assert.doesNotMatch(text, /Analytics preferences|Product analytics|usage analytics/i);
    assert.deepEqual(analytics, [], 'Health.md host: no analytics requests');
  } else {
    await preferences.waitFor();
    await report.waitFor();
    assert.ok(analytics.some((url) => url.endsWith('/api/analytics/access')));
  }
  await page.close();
}

mkdirSync('.local/cloud-web', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true, headless: true });
try {
  await Promise.all([1440, 375].map((width) => verifyWidth(browser, width)));
  await verifyHealthmdOnly(browser, false);
  await verifyHealthmdOnly(browser, true);
  await verifySignedInMenu(browser, '');
  await verifySignedInMenu(browser, 'healthmd');
  console.log(
    'Cloud web app verified at 1440px and 375px, and Health.md-only on a Health.md host. Screenshots: .local/cloud-web/',
  );
} finally {
  await browser.close();
}
