// Times the web app's page load, sign-in hops and first data render (company rule: measure first).
// Results go to ignored .perf/cloud-web-<label>.json; nothing is committed.
//
//   node scripts/measure-cloud-web.mjs --base https://cloud.healthmd.app [--throttle 4g] [--runs 3]
//     Signed out, from this computer: the identity hops (curl-style), then a cold and a warm page
//     load of /dashboard in Chromium (fresh profile) up to the sign-in card.
//   node scripts/measure-cloud-web.mjs --local [--throttle 4g] [--runs 3]
//     The staging config in local workerd (as verify-staging-two-host does; synthetic reviewer,
//     password generated per run, nothing leaves this computer), the Health.md host on localhost:
//     the same signed-out loads, then a signed-in reload timed through the sign-in redirect to the
//     Me page's first data render. Local D1 answers in about 1 ms, so this shows request count,
//     waterfall depth and bytes; production's sign-in time is D1 round trips (see the hop probe).
//   --label <name> names the output file (default: host and time).
//
// A signed-in production reload can only be timed in a browser that is already signed in. In its
// console: sessionStorage.setItem('perf-reload-at', Date.now()); location.reload(); then, once
// the data shows, run the snippet printed by `--print-snippet`.
/* oxlint-disable no-await-in-loop -- runs are sequential on purpose */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { startLocalWorker } from './cloud-web-local.js';

const { values: options } = parseArgs({
  options: {
    base: { type: 'string' },
    local: { type: 'boolean', default: false },
    throttle: { type: 'string', default: 'none' },
    runs: { type: 'string', default: '3' },
    label: { type: 'string' },
    'print-snippet': { type: 'boolean', default: false },
  },
});

/** The console snippet for a signed-in production reload (see the header). */
const snippet = `(() => {
  const t0 = Number(sessionStorage.getItem('perf-reload-at'));
  const nav = performance.getEntriesByType('navigation')[0];
  const res = performance.getEntriesByType('resource');
  return {
    first_leg_ms: Math.round(performance.timeOrigin - t0),
    authorize_redirect_ms: Math.round(nav.redirectEnd - nav.redirectStart),
    requests: res.map((e) => [e.name.replace(location.origin, '').replace(/\\?.*/, ''), Math.round(e.startTime), Math.round(e.duration), e.transferSize]),
    last_response_ms: Math.round(performance.timeOrigin + Math.max(...res.map((e) => e.responseEnd)) - t0),
  };
})()`;
if (options['print-snippet']) {
  console.log(snippet);
  process.exit(0);
}
assert.ok(options.local || options.base, '--base <origin> or --local');
const runs = Number(options.runs);
assert.ok(Number.isInteger(runs) && runs > 0, '--runs <n>');

/** CDP network profiles. `4g` is Chrome's "Fast 4G" preset. */
const profiles =
  /** @type {Record<string, {latency:number,downloadThroughput:number,uploadThroughput:number}|null>} */ ({
    none: null,
    '4g': {
      latency: 60,
      downloadThroughput: (9 * 1024 * 1024) / 8,
      uploadThroughput: (1.5 * 1024 * 1024) / 8,
    },
  });
assert.ok(options.throttle in profiles, `--throttle ${Object.keys(profiles).join('|')}`);
const throttle = profiles[options.throttle] ?? null;

/** @param {number[]} values */
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length ? Math.round(sorted[Math.floor((sorted.length - 1) / 2)] ?? 0) : 0;
};

/** One request, timed to its first byte and its last. @param {string} url @param {RequestInit} [init] */
async function timed(url, init) {
  const start = performance.now();
  const response = await fetch(url, { redirect: 'manual', ...init });
  const ttfb = performance.now() - start;
  const body = await response.arrayBuffer();
  return {
    status: response.status,
    ttfb_ms: Math.round(ttfb),
    total_ms: Math.round(performance.now() - start),
    bytes: body.byteLength,
    cache_control: response.headers.get('cache-control'),
  };
}

/** The sign-in hops a page load makes before it has a token, signed out (no cookie).
 * @param {string} origin */
async function hops(origin) {
  const config = /** @type {{issuer:string,clientId:string}} */ (
    await (await fetch(`${origin}/dashboard/config`)).json()
  );
  const authorize = new URL(`${config.issuer}/protocol/openid-connect/auth`);
  authorize.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: 'code',
    scope: 'openid profile email myselfmd offline_access',
    redirect_uri: `${origin}/dashboard/callback`,
    code_challenge: 'measure-cloud-web-measure-cloud-web-measure00',
    code_challenge_method: 'S256',
    state: 'measure-cloud-web',
    prompt: 'none',
  }).toString();
  /** @type {Record<string, ReturnType<typeof timed> extends Promise<infer T> ? T[] : never>} */
  const samples = { html: [], app_js: [], config: [], get_session: [], authorize_prompt_none: [] };
  for (let run = 0; run < runs; run += 1) {
    samples.html?.push(await timed(`${origin}/dashboard`));
    samples.app_js?.push(await timed(`${origin}/dashboard/app.js`));
    samples.config?.push(await timed(`${origin}/dashboard/config`));
    samples.get_session?.push(await timed(`${config.issuer}/get-session`));
    samples.authorize_prompt_none?.push(await timed(authorize.toString()));
  }
  return Object.fromEntries(
    Object.entries(samples).map(([name, list]) => [
      name,
      {
        ttfb_ms: median(list.map((item) => item.ttfb_ms)),
        total_ms: median(list.map((item) => item.total_ms)),
        bytes: list[0]?.bytes,
        status: list[0]?.status,
        cache_control: list[0]?.cache_control,
      },
    ]),
  );
}

/** @param {import('playwright').BrowserContext} context @param {import('playwright').Page} page */
async function instrument(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  if (throttle) await cdp.send('Network.emulateNetworkConditions', { offline: false, ...throttle });
  const transfer = { bytes: 0, requests: 0, cached: 0 };
  cdp.on('Network.loadingFinished', (event) => {
    transfer.bytes += event.encodedDataLength;
    transfer.requests += 1;
  });
  cdp.on('Network.requestServedFromCache', () => {
    transfer.cached += 1;
  });
  return {
    transfer,
    reset() {
      Object.assign(transfer, { bytes: 0, requests: 0, cached: 0 });
    },
  };
}

/** What the page's own timing says about the load it just finished. @param {import('playwright').Page} page */
const pageTimings = (page) =>
  page.evaluate(() => {
    const nav = /** @type {PerformanceNavigationTiming} */ (
      performance.getEntriesByType('navigation')[0]
    );
    return {
      ttfb_ms: Math.round(nav.responseStart),
      dom_content_loaded_ms: Math.round(nav.domContentLoadedEventEnd),
      fcp_ms: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0),
      resources: performance.getEntriesByType('resource').map((entry) => {
        const item = /** @type {PerformanceResourceTiming} */ (entry);
        return {
          path: item.name.replace(location.origin, '').replace(/\?.*/, ''),
          start_ms: Math.round(item.startTime),
          duration_ms: Math.round(item.duration),
          transfer_bytes: item.transferSize,
        };
      }),
    };
  });

/** @param {any[]} list */
const loadSummary = (list) => ({
  sign_in_card_ms: median(list.map((item) => item.ready_ms)),
  fcp_ms: median(list.map((item) => item.fcp_ms)),
  ttfb_ms: median(list.map((item) => item.ttfb_ms)),
  transfer_bytes: median(list.map((item) => item.bytes)),
  requests: median(list.map((item) => item.requests)),
  from_cache: median(list.map((item) => item.cached)),
  last_run_resources: list.at(-1)?.resources,
});

/** Cold (fresh profile) and warm (reload) loads of the sign-in page.
 * @param {import('playwright').Browser} browser @param {string} origin */
async function signedOut(browser, origin) {
  const cold = [];
  const warm = [];
  for (let run = 0; run < runs; run += 1) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const network = await instrument(context, page);
    for (const list of [cold, warm]) {
      network.reset();
      const start = Date.now();
      await (list === cold ? page.goto(`${origin}/dashboard`) : page.reload());
      // The sign-in card (a host without web providers shows it with a note instead of buttons).
      await page.getByRole('heading', { name: /^Sign in to/ }).waitFor();
      const ready = Date.now() - start;
      list.push({ ready_ms: ready, ...(await pageTimings(page)), ...network.transfer });
    }
    await context.close();
  }
  return { cold: loadSummary(cold), warm: loadSummary(warm) };
}

/** Sign the synthetic reviewer in on `origin`, then time reloads through the silent sign-in to
 * the Me page's data. @param {import('playwright').Browser} browser @param {string} origin
 * @param {string} password */
async function signedIn(browser, origin, password) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${origin}/dashboard`);
  await page.getByRole('button', { name: 'Reviewer sign-in' }).click();
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign in as reviewer' }).click();
  await meShell(page).waitFor({ timeout: 30000 });
  await dataShown(page);
  const network = await instrument(context, page);
  const list = [];
  for (let run = 0; run < runs; run += 1) {
    network.reset();
    const start = Date.now();
    await page.evaluate(() => {
      sessionStorage.setItem('perf-reload-at', String(Date.now()));
      location.reload();
    });
    // The first thing the person sees that isn't blank.
    await page.waitForURL(/\/dashboard\/callback/, { timeout: 30000 });
    await meShell(page).waitFor({ timeout: 30000 });
    const shell = Date.now() - start;
    // The cards (Who can see this, on the Me page since the 2026-12-28 redesign): on Health.md
    // they don't wait for series.
    await page.locator('h2#sharing').waitFor({ timeout: 30000 });
    const cards = Date.now() - start;
    await dataShown(page);
    const data = Date.now() - start;
    const legs = await page.evaluate(() => {
      const nav = /** @type {PerformanceNavigationTiming} */ (
        performance.getEntriesByType('navigation')[0]
      );
      const resources = performance
        .getEntriesByType('resource')
        .map((entry) => /** @type {PerformanceResourceTiming} */ (entry));
      const token = resources.find((item) => item.name.includes('/openid-connect/token'));
      const api = resources.filter((item) => item.name.includes('/api/'));
      return {
        first_leg_ms: Math.round(
          performance.timeOrigin - Number(sessionStorage.getItem('perf-reload-at')),
        ),
        authorize_redirect_ms: Math.round(nav.redirectEnd - nav.redirectStart),
        callback_ttfb_ms: Math.round(nav.responseStart),
        token_ms: Math.round(token?.duration ?? 0),
        api_calls: api.length,
        api_waves: new Set(api.map((item) => Math.round(item.startTime / 50))).size,
        // How long after the first API request the series request started (0: same wave).
        series_after_first_api_ms: Math.round(
          (api.find((item) => item.name.includes('/api/cloud/series'))?.startTime ?? 0) -
            Math.min(...api.map((item) => item.startTime)),
        ),
        api_span_ms: api.length
          ? Math.round(
              Math.max(...api.map((item) => item.responseEnd)) -
                Math.min(...api.map((item) => item.startTime)),
            )
          : 0,
      };
    });
    list.push({ shell_ms: shell, cards_ms: cards, data_ms: data, ...legs, ...network.transfer });
  }
  await context.close();
  /** @param {string} key */
  const of = (key) => median(list.map((item) => /** @type {any} */ (item)[key]));
  return {
    reload_to_me_heading_ms: of('shell_ms'),
    reload_to_cards_ms: of('cards_ms'),
    reload_to_data_ms: of('data_ms'),
    series_after_first_api_ms: of('series_after_first_api_ms'),
    first_leg_ms: of('first_leg_ms'),
    authorize_redirect_ms: of('authorize_redirect_ms'),
    callback_ttfb_ms: of('callback_ttfb_ms'),
    token_ms: of('token_ms'),
    api_calls: of('api_calls'),
    api_waves: of('api_waves'),
    api_span_ms: of('api_span_ms'),
    transfer_bytes: of('bytes'),
    requests: of('requests'),
    from_cache: of('cached'),
  };
}

/** The Me page's shell: its page heading (the day's date since the 2026-12-28 redesign) next to
 * the range picker. @param {import('playwright').Page} page */
const meShell = (page) => page.locator('main h1').first();

/** The Me page has its data: no busy region and no loading line left. @param {import('playwright').Page} page */
async function dataShown(page) {
  await page.waitForFunction(
    () =>
      !document.querySelector('[aria-busy="true"]') &&
      !/Loading your data|Loading…|Signing in…/.test(document.body.innerText),
    undefined,
    { timeout: 30000 },
  );
}

const local = options.local ? await startLocalWorker() : null;
const origin = local?.origin ?? String(options.base).replace(/\/$/, '');
const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true, headless: true });
/** @type {Record<string, unknown>} */
const result = { at: new Date().toISOString(), origin, throttle: options.throttle, runs };
try {
  result.hops = await hops(origin);
  result.signed_out = await signedOut(browser, origin);
  if (local) result.signed_in = await signedIn(browser, origin, local.password);
} finally {
  await browser.close();
  await local?.stop();
}
const label =
  options.label ??
  `${new URL(origin).hostname}-${options.throttle}-${result.at.replace(/[:.]/g, '-')}`;
mkdirSync('.perf', { recursive: true });
writeFileSync(`.perf/cloud-web-${label}.json`, JSON.stringify(result, null, 2));
const { signed_out: out } = /** @type {any} */ (result);
console.log(
  JSON.stringify(
    {
      hops: result.hops,
      cold: { ...out.cold, last_run_resources: undefined },
      warm: { ...out.warm, last_run_resources: undefined },
      signed_in: result.signed_in,
    },
    null,
    2,
  ),
);
console.log(`Saved .perf/cloud-web-${label}.json`);
