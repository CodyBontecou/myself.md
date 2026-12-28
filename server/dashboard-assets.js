/** @type {Map<string, [string, string]>} */
export const assets = new Map([
  ...[
    'android-health-connect-permissions',
    'android-health-data-selection',
    'android-agent-permissions',
    'android-agent-pairing',
    'iphone-whoop-connected',
    'iphone-whoop-data-types',
    'iphone-agent-permissions',
    'iphone-health-data-selection',
    'iphone-agent-pairing',
  ].map(
    (name) =>
      /** @type {[string, [string, string]]} */ ([
        `/dashboard/guide-images/${name}.png`,
        [`guide-images/${name}.png`, 'image/png'],
      ]),
  ),
  ['/dashboard/blog.css', ['blog.css', 'text/css']],
  ['/share/profile', ['profile-share/share/profile/index.html', 'text/html']],
  ['/share/profile/', ['profile-share/share/profile/index.html', 'text/html']],
  ['/share/profile/app.js', ['profile-share/share/profile/app.js', 'text/javascript']],
  ['/dashboard/docs.css', ['docs.css', 'text/css']],
  ...['regular', 'medium', 'semibold'].map(
    (weight) =>
      /** @type {[string,[string,string]]} */ ([
        `/dashboard/geist-${weight}.ttf`,
        [`geist-${weight}.ttf`, 'font/ttf'],
      ]),
  ),
  ...['regular', 'medium'].map(
    (weight) =>
      /** @type {[string,[string,string]]} */ ([
        `/dashboard/geist-mono-${weight}.woff2`,
        [`geist-mono-${weight}.woff2`, 'font/woff2'],
      ]),
  ),
  ['/dashboard/geist-pixel-square.woff2', ['geist-pixel-square.woff2', 'font/woff2']],
  ['/dashboard/geist-pixel-license.txt', ['geist-pixel-license.txt', 'text/plain']],
  ['/dashboard/select-chevron.svg', ['select-chevron.svg', 'image/svg+xml']],
  ['/dashboard/atkinson-next.woff2', ['atkinson-next.woff2', 'font/woff2']],
  ['/dashboard/atkinson-next-ext.woff2', ['atkinson-next-ext.woff2', 'font/woff2']],
  ['/dashboard/atkinson-license.txt', ['atkinson-license.txt', 'text/plain']],
  ['/dashboard/geist-license.txt', ['geist-license.txt', 'text/plain']],
  ['/', ['index.html', 'text/html']],
  ['/datasets', ['index.html', 'text/html']],
  ['/datasets/', ['index.html', 'text/html']],
  ...['health', 'screen-time', 'location', 'all'].flatMap(
    (dataset) =>
      /** @type {[string, [string, string]][]} */ ([
        [`/datasets/${dataset}`, ['index.html', 'text/html']],
        [`/datasets/${dataset}/`, ['index.html', 'text/html']],
      ]),
  ),
  ['/delete-account', ['index.html', 'text/html']],
  ['/privacy', ['index.html', 'text/html']],
  ['/privacy/', ['index.html', 'text/html']],
  ['/claim', ['index.html', 'text/html']],
  ['/login', ['index.html', 'text/html']],
  ['/login/', ['index.html', 'text/html']],
  ['/operator/analytics', ['index.html', 'text/html']],
  // The web app (dashboard/cloud), at /dashboard since 2026-12-25 (/cloud redirects: movedPage).
  // Every page is the same single-page app.
  ...[
    '',
    '/across',
    // The health explorer (docs/cloud/explorer.md); myself.md's app has no such pages.
    '/metrics',
    '/metric',
    '/days',
    '/day',
    '/patterns',
    '/review',
    '/agents',
    '/shared',
    '/compare',
    '/sharing',
    '/sharing/new',
    '/invite',
    '/family',
    '/clinics',
    '/access',
    '/apps',
  ].flatMap(
    (page) =>
      /** @type {[string, [string, string]][]} */ ([
        [`/dashboard${page}`, ['index.html', 'text/html']],
        [`/dashboard${page}/`, ['index.html', 'text/html']],
      ]),
  ),
  ['/dashboard/callback', ['index.html', 'text/html']],
  ['/dashboard/usage-analytics.js', ['usage-analytics.js', 'text/javascript']],
  ['/dashboard/analytics.css', ['analytics.css', 'text/css']],
  ['/dashboard/public-tools.js', ['public-tools.js', 'text/javascript']],
  ['/sdk/myself.mjs', ['myself-sdk.mjs', 'text/javascript']],
  ['/cli/myself.mjs', ['myself.mjs', 'text/javascript']],
  ['/cli/notices.txt', ['cli-notices.txt', 'text/plain']],
  ['/dashboard/app.js', ['app.js', 'text/javascript']],
  ['/dashboard/style.css', ['style.css', 'text/css']],
  ...['apple-health', 'google-maps', 'google-chrome'].map(
    (name) =>
      /** @type {[string, [string, string]]} */ ([
        `/dashboard/brand-icons/${name}.png`,
        [`brand-icons/${name}.png`, 'image/png'],
      ]),
  ),
  ...['health-md', 'whereday', 'screentime-md'].map(
    (name) =>
      /** @type {[string, [string, string]]} */ ([
        `/dashboard/app-icons/${name}.png`,
        [`app-icons/${name}.png`, 'image/png'],
      ]),
  ),
  ...[
    'claude-code',
    'codex',
    'opencode',
    'openclaw',
    'grokbot',
    'chatgpt',
    'dots',
    'muse',
    'pi',
  ].map(
    (name) =>
      /** @type {[string,[string,string]]} */ ([
        `/dashboard/agent-logos/${name}.svg`,
        [`agent-logos/${name}.svg`, 'image/svg+xml'],
      ]),
  ),
  ...[
    'selection',
    'approval',
    'overview',
    'context-loop',
    'permissions-loop',
    'discovery-loop',
  ].flatMap(
    (name) =>
      /** @type {[string,[string,string]][]} */ ([
        [`/dashboard/showcase/${name}.mp4`, [`showcase/${name}.mp4`, 'video/mp4']],
        [`/dashboard/showcase/${name}.jpg`, [`showcase/${name}.jpg`, 'image/jpeg']],
      ]),
  ),
  ['/dashboard/favicon.png', ['favicon.png', 'image/png']],
  ['/dashboard/healthmd-mark.png', ['healthmd-icons/mark.png', 'image/png']],
  ['/favicon.ico', ['icons/favicon.ico', 'image/x-icon']],
  ['/favicon.svg', ['icons/favicon.svg', 'image/svg+xml']],
  ['/apple-touch-icon.png', ['icons/apple-touch-icon.png', 'image/png']],
  ['/site.webmanifest', ['icons/site.webmanifest', 'application/manifest+json']],
  ...['icon-192', 'icon-512', 'social-card'].map(
    (name) =>
      /** @type {[string, [string, string]]} */ ([
        `/dashboard/${name}.png`,
        [`icons/${name}.png`, 'image/png'],
      ]),
  ),
  ['/dashboard/store-badges/apple-icon.svg', ['store-badges/apple-icon.svg', 'image/svg+xml']],
  ['/dashboard/store-badges/github-icon.svg', ['store-badges/github-icon.svg', 'image/svg+xml']],
  ['/dashboard/store-badges/app-store.svg', ['store-badges/app-store.svg', 'image/svg+xml']],
  ['/dashboard/store-badges/google-play.png', ['store-badges/google-play.png', 'image/png']],
  ['/dashboard/store-badges/github.svg', ['store-badges/github.svg', 'image/svg+xml']],
]);

/** The icons another brand's host serves at the same paths (dashboard/healthmd-icons): Health.md's
 * app icon, never myself.md's mark (docs/cloud/hosts.md). */
export const brandAssets = new Map([
  [
    'healthmd',
    new Map([
      ['/favicon.ico', ['healthmd-icons/favicon.ico', 'image/x-icon']],
      ['/favicon.svg', ['healthmd-icons/favicon-32.png', 'image/png']],
      ['/favicon-32.png', ['healthmd-icons/favicon-32.png', 'image/png']],
      ['/dashboard/favicon.png', ['healthmd-icons/favicon-32.png', 'image/png']],
      ['/apple-touch-icon.png', ['healthmd-icons/apple-touch-icon.png', 'image/png']],
      ['/site.webmanifest', ['healthmd-icons/site.webmanifest', 'application/manifest+json']],
      ['/dashboard/icon-192.png', ['healthmd-icons/icon-192.png', 'image/png']],
      ['/dashboard/icon-512.png', ['healthmd-icons/icon-512.png', 'image/png']],
    ]),
  ],
]);

/**
 * The dashboard pages' Content-Security-Policy, shared by the Node server and the Worker.
 * `font-src 'self'` lets the pages load the Geist fonts they ship in /dashboard.
 * On a host without usage analytics (cloud.healthmd.app, docs/cloud/hosts.md) the Cloudflare Web
 * Analytics beacon is not allowed either, so it can't load even if the zone injects it.
 * @param {string} nonce @param {string} issuerOrigin @param {boolean} [analytics]
 */
export function dashboardPolicy(nonce, issuerOrigin, analytics = true) {
  const beacon = analytics ? ' https://static.cloudflareinsights.com' : '';
  const report = analytics ? ' https://cloudflareinsights.com' : '';
  return `default-src 'none'; script-src 'self'${beacon}; style-src 'self' 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; font-src 'self'; connect-src 'self' ${issuerOrigin}${report}; img-src 'self' https:; media-src 'self'; frame-src https://www.youtube-nocookie.com; manifest-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`;
}

/**
 * Pages that moved (owner decision 2026-12-25): the web app left /cloud for /dashboard, and the
 * old dashboard's views went with the old app. Returns where to send a GET (301), or null.
 * - /cloud and /cloud/* keep their rest and query: the apps open https://myself.md/cloud/apps and
 *   invite links use /cloud/invite.
 * - The old dashboard's query routes go to their nearest page: files, records and Explore to Apps
 *   and storage (the data download), History to Who looked at my data, Profiles and Agents to
 *   Assistants, Start to Me.
 * @param {string} pathname @param {string} search the query with its `?`, or '' */
export function movedPage(pathname, search) {
  if (pathname === '/cloud' || pathname.startsWith('/cloud/'))
    return `/dashboard${pathname.slice('/cloud'.length)}${search}`;
  if (pathname !== '/dashboard' && pathname !== '/dashboard/') return null;
  const query = new URLSearchParams(search);
  const view = query.get('view');
  if (query.has('export') || query.has('explore') || view === 'exports') return '/dashboard/apps';
  if (query.has('history')) return '/dashboard/access';
  if (view === 'profiles' || view === 'agents') return '/dashboard/agents';
  if (view === 'start') return '/dashboard';
  return null;
}
