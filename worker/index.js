import { accountFiles } from './cloud/account-export.js';
import { deletedOwner } from '../server/billing-store.js';
import { catalogMapTileResponse } from '../server/chatgpt-catalog.js';
import { createAnalytics } from './analytics.js';
import { chatgptMcpPath } from '../server/chatgpt-tools.js';
import {
  publicResponse,
  unknownPublicPath,
  notFoundResponse,
  publicApiPath,
  createPublicReadLimiter,
} from '../server/public-site.js';
import { publicHTML, publicPages } from '../core/public-site.js';
import { datasetDocument } from '../server/dataset-pages.js';
import { z } from 'zod';
import { verifyAccessToken } from './identity-keys.js';
import { randomBytes } from 'node:crypto';
import { verifyMigrationPurchase } from '../server/migration-purchases.js';
import { readHealthMdPlaySubscription } from '../server/health-md-subscriptions.js';
import { PairingError } from '../server/errors.js';
import { sweepAccessEnded } from './cloud/access-ended.js';
import { handleStoreNotification, storeSubscriptions } from '../server/store-subscriptions.js';
import { pairingPage } from '../server/pairing-page.js';
import { assets, brandAssets, dashboardPolicy, movedPage } from '../server/dashboard-assets.js';
import { readBytes } from './request.js';
import { migrationRequest } from './import.js';
import { digest, findTicket, registerTicket } from './tickets.js';
import {
  availableLogins,
  continueProviderLogin,
  identityRequest,
  reviewerActive,
} from './identity.js';
import { reviewerUserId } from '../server/reviewer.js';
import { cloudAppRequest } from './cloud/routes.js';
import { cloudExportDownload, cloudStorageRequest } from './cloud/storage.js';
import { withErrorShape } from './cloud/error-shape.js';
import { cloudAgentPermissionRequest } from './cloud/agent-permission.js';
import { cloudAskRequest } from './cloud/ask.js';
import { cloudAssistantsRequest } from './cloud/assistants.js';
import { cloudInsightsRequest } from './cloud/insights-routes.js';
import { queueWeeklyInsights, runQueuedInsights } from './cloud/insights-schedule.js';
import { cloudSharingRequest } from './cloud/sharing-routes.js';
import { stripeWebhook } from './cloud/guardian-card-check.js';
import { syntheticLoginAllowed } from './cloud/test-purchases.js';
import { peopleDatabase } from './identity-people.js';
import { brandOf } from '../core/brands.js';
import { brandHeadOf } from '../core/brand-theme.js';
import { brandPublicRedirect } from '../server/brand-redirects.js';
import { hostFor, linkOrigin, tokenCheck, withLinkOrigin } from '../server/hosts.js';
export { Account as MyselfAccount } from './account.js';
export { Purchase as MyselfPurchase } from './claims.js';
export { CloudStore } from './cloud/store.js';
/** @param {unknown} data @param {number} [status] */
function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}
/** The Health.md host's own script and stylesheet (scripts/build-dashboard.js), named by their
 * content hash: cached for a year, since a change gets a new name. */
const healthmdFile = /^\/dashboard\/healthmd\/(?:app|style)-[A-Za-z0-9]+\.(js|css)$/;
/** @param {Request} request @param {Env} env @param {string} path */
async function healthmdAsset(request, env, path) {
  const type = path.endsWith('.js') ? 'text/javascript' : 'text/css';
  const url = new URL(request.url);
  url.pathname = path.slice('/dashboard'.length);
  const response = await env.ASSETS.fetch(new Request(url, request));
  if (!response.ok) return json({ error: 'Not found.' }, 404);
  const headers = new Headers({
    'Content-Type': `${type}; charset=utf-8`,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
  const length = response.headers.get('Content-Length');
  if (length) headers.set('Content-Length', length);
  return new Response(request.method === 'HEAD' ? null : response.body, { headers });
}
/** The hashed names of the Health.md host's script and stylesheet, or null (not built: the page
 * keeps the shared ones). @param {Request} request @param {Env} env
 * @returns {Promise<{script:string,style:string}|null>} */
async function healthmdManifest(request, env) {
  const url = new URL(request.url);
  url.pathname = '/healthmd/manifest.json';
  const response = await env.ASSETS.fetch(new Request(url));
  if (!response.ok) return null;
  const value = /** @type {{script?:unknown,style?:unknown}} */ (await response.json());
  return typeof value.script === 'string' &&
    typeof value.style === 'string' &&
    healthmdFile.test(value.script) &&
    healthmdFile.test(value.style)
    ? { script: value.script, style: value.style }
    : null;
}
/** @param {Request} request @param {Env} env */
async function publicAsset(request, env) {
  const path = new URL(request.url).pathname;
  if (hostFor(env, request).brand === 'healthmd' && healthmdFile.test(path))
    return healthmdAsset(request, env, path);
  // Another brand's host serves its own icons at the same paths (server/dashboard-assets.js).
  const asset = brandAssets.get(hostFor(env, request).brand)?.get(path) ?? assets.get(path);
  if (!asset) return null;
  const url = new URL(request.url);
  url.pathname = `/${asset[0]}`;
  const response = await env.ASSETS.fetch(new Request(url, request));
  if (!response.ok) return response;
  const nonce = randomBytes(18).toString('base64');
  const headers = new Headers({
    'Content-Type': `${asset[1]}; charset=utf-8`,
    'Cache-Control':
      // Health.md host: fonts keep their names and never change in place, so a browser may keep
      // them a week (and use a stale copy while it checks). myself.md stays as it was.
      asset[1]?.startsWith('font/') && hostFor(env, request).brand === 'healthmd'
        ? 'public, max-age=604800, stale-while-revalidate=2592000'
        : 'no-store',
    Vary: 'Accept',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': dashboardPolicy(
      nonce,
      new URL(hostFor(env, request).issuer).origin,
      hostFor(env, request).analytics,
    ),
  });
  const body =
    request.method === 'HEAD'
      ? null
      : asset[1] === 'text/html'
        ? (
            await brandDocument(
              env,
              request,
              datasetDocument(await response.text(), new URL(request.url).pathname),
            )
          )
            .replace('__STYLE_NONCE__', nonce)
            .replace(
              '__PUBLIC_CONTENT__',
              publicHTML(
                publicPages.get(new URL(request.url).pathname.replace(/\/$/, '') || '/') ??
                  publicPages.get('/') ??
                  '',
              ),
            )
        : response.body;
  for (const name of ['Content-Length', 'Content-Range', 'Accept-Ranges']) {
    const value = response.headers.get(name);
    if (value && asset[1] !== 'text/html') headers.set(name, value);
  }
  return new Response(body, { status: response.status, headers });
}
/** The web app on a host with another brand (core/brands.js): the page says so, and the app reads
 * it from `data-brand` (dashboard/cloud/brand.js). Public pages and myself.md stay as they are.
 * On Health.md the page also loads that host's hashed script and stylesheet, and carries the
 * sign-in config and whether the browser sent a sign-in cookie (`cloud-session`, read by
 * dashboard/session.js), so the app doesn't ask for either before it can show anything. Only the
 * cookie's presence is read here, never its value or the session behind it.
 * @param {Env} env @param {Request} request @param {string} html */
async function brandDocument(env, request, html) {
  const host = hostFor(env, request);
  const path = new URL(request.url).pathname;
  // The web app's pages: /dashboard, and /login, where the apps' sign-in lands (dashboard/login.js).
  // Account deletion, linked from the assistants' tools, says the host's name too.
  const deletion = path === '/delete-account' || path === '/delete-account/';
  const app = path.startsWith('/dashboard') || path === '/login' || path === '/login/' || deletion;
  if (host.brand === 'myselfmd' || !app) return html;
  const brand = brandOf(host.brand);
  // Only the web app itself: myself.md's description, social card, structured data, alternates
  // and public page content stay on myself.md (owner, 2026-12-26: Health.md-only).
  const keep = [
    ...html.matchAll(
      /<meta (?:charset|name="(?:color-scheme|viewport|style-nonce)")[^>]*>|<link rel="stylesheet"[^>]*>|<script type="module"[^>]*><\/script>/g,
    ),
  ].map((match) => match[0]);
  const manifest =
    brand.key === 'healthmd' && !deletion ? await healthmdManifest(request, env) : null;
  const head = manifest
    ? keep
        // The analytics notice's styles are in the Health.md stylesheet.
        .filter((tag) => !tag.includes('href="/dashboard/analytics.css"'))
        .map((tag) =>
          tag
            .replace('href="/dashboard/style.css"', `href="${manifest.style}"`)
            .replace('src="/dashboard/app.js"', `src="${manifest.script}"`),
        )
    : keep;
  if (manifest) {
    const session = JSON.stringify({
      issuer: host.issuer,
      clientId: 'myselfmd-dashboard',
      providers: availableLogins(env, host),
      cookie: /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=[^;\s]/.test(
        request.headers.get('cookie') ?? '',
      ),
    });
    head.push(
      `<meta name="cloud-session" content="${session.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')}" />`,
    );
  }
  return `<!doctype html>
<html lang="en" data-brand="${brand.key}">
<head>
${head.join('\n')}
<title>${brand.cloud}</title>
${brandHeadOf(brand.key)}
</head>
<body>
<div id="root"></div>
<noscript>Enable JavaScript to use ${brand.cloud}.</noscript>
</body>
</html>`;
}
/** @param {Request} request @param {number} limit */
async function boundedJson(request, limit) {
  const bytes = await readBytes(request, limit);
  return /** @type {unknown} */ (JSON.parse(new TextDecoder().decode(bytes)));
}
const limitPublicRead = createPublicReadLimiter();
const limitPlayStatus = createPublicReadLimiter();
const worker = {
  /** @param {ScheduledController} controller @param {Env} env */
  async scheduled(controller, env) {
    await createAnalytics(env).cleanup();
    await env.DIRECTORY.prepare('DELETE FROM tickets WHERE expires<?').bind(Date.now()).run();
    if (env.IDENTITY_ENABLED === '1') {
      const now = new Date().toISOString();
      await env.IDENTITY.batch([
        env.IDENTITY.prepare('DELETE FROM verification WHERE expiresAt<?').bind(now),
        env.IDENTITY.prepare('DELETE FROM oauthAccessToken WHERE expiresAt<?').bind(now),
        env.IDENTITY.prepare('DELETE FROM oauthRefreshToken WHERE expiresAt<?').bind(now),
        env.IDENTITY.prepare('DELETE FROM session WHERE expiresAt<?').bind(now),
        env.IDENTITY.prepare('DELETE FROM rateLimit WHERE lastRequest<?').bind(
          Date.now() - 86400000,
        ),
      ]);
      // Split sign-in data: the global rows above are the sessions' id-only stand-ins.
      const people = peopleDatabase(env);
      if (people !== env.IDENTITY)
        await people.batch([
          people.prepare('DELETE FROM verification WHERE expiresAt<?').bind(now),
          people.prepare('DELETE FROM session WHERE expiresAt<?').bind(now),
        ]);
    }
    await queueWeeklyInsights(env, controller.scheduledTime);
    // Paid access that ended: notices, reminders and deletion after 90 days (off unless
    // CLOUD_ACCESS_ENDED is on).
    await sweepAccessEnded(env, controller.scheduledTime);
  },
  /** @param {MessageBatch} batch @param {Env} env */
  async queue(batch, env) {
    await runQueuedInsights(env, batch);
  },
  /** Cloud API errors take one shape (cloud/error-shape.js).
   * @param {Request} request @param {Env} env */
  async fetch(request, env) {
    return withErrorShape(request, await worker.serve(request, env));
  },
  /** @param {Request} request @param {Env} configured */
  async serve(request, configured) {
    // Links in every answer follow the host the request came to (server/hosts.js).
    const host = hostFor(configured, request);
    const env = withLinkOrigin(configured, host.origin);
    try {
      const url = new URL(request.url);
      if (request.method === 'GET' || request.method === 'HEAD') {
        // myself.md's public site doesn't show on another brand's host (server/brand-redirects.js).
        const elsewhere = brandPublicRedirect(brandOf(host.brand), url.pathname);
        if (elsewhere)
          return new Response(null, {
            status: 302,
            headers: { Location: elsewhere, 'Cache-Control': 'no-store' },
          });
      }
      // A host without usage analytics (server/hosts.js) has no analytics pages or reads: the
      // operator report is myself.md's. Event posts still answer { enabled: false } below.
      if (
        !host.analytics &&
        (url.pathname === '/operator' ||
          url.pathname.startsWith('/operator/') ||
          (url.pathname.startsWith('/api/analytics/') &&
            !['/api/analytics/anonymous', '/api/analytics/events'].includes(url.pathname)))
      )
        return json({ error: 'Not found.' }, 404);
      if (url.pathname.startsWith('/v1/')) {
        const cloud = await cloudAppRequest(request, env);
        if (cloud) return cloud;
      }
      if (request.method === 'GET' || request.method === 'HEAD') {
        const limit =
          publicApiPath(url.pathname) ||
          url.pathname.startsWith('/apps/chatgpt/tiles/') ||
          url.pathname.startsWith('/apps/chatgpt/map-tiles/')
            ? limitPublicRead(request.headers.get('cf-connecting-ip') ?? 'unknown')
            : null;
        if (limit && !limit.allowed)
          return Response.json(
            { error: 'Public read rate limit exceeded. Retry after the indicated delay.' },
            {
              status: 429,
              headers: {
                ...limit.headers,
                'Retry-After': limit.headers['RateLimit-Reset'],
                'Cache-Control': 'no-store',
              },
            },
          );
        const mapTile = await catalogMapTileResponse(request, caches.default);
        if (mapTile) return mapTile;
        // Another brand's host offers only the web sign-in providers that work there (identity.js).
        if (url.pathname === '/dashboard/config' && host.brand !== 'myselfmd')
          return json({
            issuer: host.issuer,
            clientId: 'myselfmd-dashboard',
            providers: availableLogins(env, host),
          });
        const page = publicResponse(
          url.pathname,
          request.headers.get('accept') ?? '',
          host.issuer,
          `${host.origin}/mcp`,
          url.searchParams,
        );
        if (
          page?.status === 302 &&
          env.IDENTITY_ENABLED === '1' &&
          'Location' in page.headers &&
          page.headers.Location?.startsWith(`${host.issuer}/.well-known/`)
        ) {
          // RFC 8414 discovery clients may not follow metadata redirects.
          const discovery = await identityRequest(
            new Request(page.headers.Location, { headers: request.headers }),
            env,
          );
          const headers = new Headers(discovery.headers);
          if (limit)
            for (const [name, value] of Object.entries(limit.headers)) headers.set(name, value);
          return new Response(request.method === 'HEAD' ? null : discovery.body, {
            status: discovery.status,
            headers,
          });
        }
        if (page && publicApiPath(url.pathname) === '/health')
          page.body = JSON.stringify({ ok: true, platform: 'cloudflare' });
        if (page && limit) Object.assign(page.headers, limit.headers);
        if (page) return new Response(request.method === 'HEAD' ? null : page.body, page);
      }
      if (
        request.method === 'POST' &&
        ['/api/analytics/anonymous', '/api/analytics/events'].includes(url.pathname) &&
        !hostFor(configured, request).analytics
      )
        // No usage analytics on this host (server/hosts.js): nothing is read or recorded.
        return json({ enabled: false });
      if (url.pathname === '/api/analytics/anonymous') {
        if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
        const origin = request.headers.get('origin');
        if (origin && origin !== linkOrigin(env) && origin !== url.origin)
          return json({ error: 'Origin denied.' }, 403);
        if (request.headers.get('sec-fetch-site') === 'cross-site')
          return json({ error: 'Origin denied.' }, 403);
        const limited = await env.ANALYTICS_LIMITER.limit({
          key: request.headers.get('cf-connecting-ip') ?? 'local',
        });
        if (!limited.success) return json({ error: 'Retry later.' }, 429);
        return json(await createAnalytics(env).anonymous(await boundedJson(request, 16384)));
      }
      if (url.pathname === '/__migration' && request.method === 'POST') {
        if (env.MIGRATION_ENABLED !== '1') return json({ error: 'Not found.' }, 404);
        return json(await migrationRequest(request, env, await boundedJson(request, 1024 * 1024)));
      }
      if (url.pathname.startsWith('/auth/')) {
        if (
          (!url.pathname.startsWith('/auth/realms/myselfmd/') &&
            !url.pathname.startsWith('/auth/resources/')) ||
          /[%\\;]/.test(url.pathname)
        )
          return json({ error: 'Not found.' }, 404);
        if (
          env.IDENTITY_ENABLED === 'freeze' &&
          !url.pathname.endsWith('/certs') &&
          !url.pathname.endsWith('/.well-known/openid-configuration')
        )
          return json({ error: 'Sign-in migration in progress. Retry shortly.' }, 503);
        if (env.IDENTITY_ENABLED === '1') return await identityRequest(request, env);
        const target = new URL(url.pathname + url.search, env.AUTH_ORIGIN);
        return await fetch(new Request(target, request), { redirect: 'manual' });
      }
      if (url.pathname.startsWith('/api/account-deletion/') && request.method === 'GET') {
        const ticket = url.pathname.slice('/api/account-deletion/'.length);
        if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) return json({ error: 'Invalid receipt.' }, 400);
        const route = await findTicket(env, ticket);
        if (typeof route?.subject !== 'string')
          return json({ error: 'Deletion receipt expired.' }, 410);
        const result = await env.ACCOUNTS.getByName(digest(route.subject)).deletionReceipt(ticket);
        return result ? json(result) : json({ error: 'Deletion receipt expired.' }, 410);
      }
      if (url.pathname === '/health') return json({ ok: true, platform: 'cloudflare' });
      if (url.pathname === '/config')
        return json({
          issuer: host.issuer,
          clientId: 'myselfmd-phone',
          resource: `${host.origin}/mcp`,
        });
      if (url.pathname === '/dashboard/config')
        return json({ issuer: host.issuer, clientId: 'myselfmd-dashboard' });
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource'))
        return json({
          resource: `${host.origin}/mcp`,
          authorization_servers: [host.issuer],
          scopes_supported: ['myselfmd', 'offline_access'],
          bearer_methods_supported: ['header'],
        });
      if (url.pathname === '/.well-known/apple-app-site-association')
        return json({
          applinks: {
            details: env.IOS_APP_ID
              ? [{ appIDs: [env.IOS_APP_ID], components: [{ '/': '/pair' }] }]
              : [],
          },
        });
      if (url.pathname === '/login' && request.method === 'GET') {
        // A signed first-party login that already names its provider goes straight there.
        const provider = await continueProviderLogin(request, env);
        if (provider) return provider;
      }
      if (request.method === 'GET' || request.method === 'HEAD') {
        const moved = movedPage(url.pathname, url.search);
        if (moved)
          return new Response(null, {
            status: 301,
            headers: { Location: moved, 'Cache-Control': 'no-store' },
          });
        const asset = await publicAsset(request, env);
        if (asset) return asset;
      }
      if (unknownPublicPath(url.pathname)) {
        const missing = notFoundResponse(request.headers.get('accept') ?? '');
        return new Response(request.method === 'HEAD' ? null : missing.body, {
          status: 404,
          headers: missing.headers,
        });
      }
      if (url.pathname === '/pair')
        return new Response(pairingPage, {
          headers: {
            'Content-Type': 'text/html',
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy':
              "default-src 'none'; img-src 'self'; font-src 'self'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
          },
        });
      if (env.MIGRATION_ENABLED === '1')
        return json({ error: 'Migration in progress. Retry shortly.' }, 503);
      const storeSource =
        url.pathname === '/api/store/apple/notifications'
          ? 'apple'
          : url.pathname === '/api/store/google/notifications'
            ? 'google'
            : null;
      // Only Cloud's signed download links (region/account/job/part-N.zip). The hosted service's
      // `DELETE /api/cloud/exports/:id` (the phone deleting an old export) goes on to its account.
      if (/^\/api\/cloud\/exports\/[^/]+\/[^/]+\/[^/]+\/part-[0-9]+\.zip$/.test(url.pathname))
        return await cloudExportDownload(request, env);
      if (url.pathname === '/api/cloud/stripe/webhook') {
        if (request.method !== 'POST') throw new PairingError(405, 'Method not allowed.');
        return await stripeWebhook(request, env);
      }
      if (storeSource) {
        if (request.method !== 'POST') throw new PairingError(405, 'Method not allowed.');
        return json(
          await handleStoreNotification(
            storeSource,
            await readBytes(request, 300000),
            request.headers.get('authorization'),
            // The address registered with Apple and Google: always the first host.
            `${env.PUBLIC_URL}/api/store/${storeSource}/notifications`,
            {
              ownerOf: (key) => env.PURCHASES.getByName(digest(key)).owner(key),
              purchaseOwner: (store, id) =>
                env.PURCHASES.getByName(digest(`${store}|${id}`)).purchaseOwner(store, id),
              read: storeSubscriptions.read,
              deliver: async (subject, event) => {
                if (subject !== deletedOwner)
                  await env.ACCOUNTS.getByName(digest(subject)).storeNotification(subject, event);
              },
            },
          ),
        );
      }
      if (url.pathname === '/api/migration/proof' && request.method === 'POST') {
        const proof = await verifyMigrationPurchase(await boundedJson(request, 40000));
        const purchase = digest(`${proof.source}|${proof.reference}`);
        const ticket = await env.PURCHASES.getByName(purchase).createClaim(proof);
        await registerTicket(env, ticket, null, purchase, Date.now() + 900000);
        return json({ claimUrl: `${linkOrigin(env)}/claim#${ticket}` });
      }
      if (url.pathname === '/api/health-md/play-subscription' && request.method === 'POST') {
        const limit = limitPlayStatus(request.headers.get('cf-connecting-ip') ?? 'unknown');
        if (!limit.allowed)
          return Response.json(
            { error: 'Too many subscription checks. Retry later.' },
            {
              status: 429,
              headers: {
                'Retry-After': limit.headers['RateLimit-Reset'],
                'Cache-Control': 'no-store',
              },
            },
          );
        const body = await readBytes(request, 40000);
        let input;
        try {
          input = JSON.parse(new TextDecoder().decode(body));
        } catch {
          throw new PairingError(400, 'A Google Play purchase token is required.');
        }
        return json(await readHealthMdPlaySubscription(input));
      }
      const watch = request.headers.get('authorization')?.match(/^Watch ([A-Za-z0-9_-]{43})$/)?.[1];
      if (watch && url.pathname === '/api/watch/runtime' && request.method === 'POST') {
        const route = await findTicket(env, watch);
        if (typeof route?.subject !== 'string')
          return json({ error: 'Watch session expired or revoked.' }, 401);
        return await env.ACCOUNTS.getByName(digest(route.subject)).fetch(request);
      }
      const upload = request.headers
        .get('authorization')
        ?.match(/^Upload ([A-Za-z0-9_-]{43})$/)?.[1];
      const qr = url.pathname.startsWith('/qr/') ? url.pathname.slice(4) : null;
      const pairingStatus =
        request.method === 'GET' && url.pathname.startsWith('/api/pairing-status/')
          ? url.pathname.slice('/api/pairing-status/'.length)
          : null;
      if (pairingStatus !== null && !/^[A-Za-z0-9_-]{43}$/.test(pairingStatus))
        return json({ error: 'Invalid pairing link.' }, 400);
      if ((upload && url.pathname.startsWith('/api/cloud/uploads')) || qr || pairingStatus) {
        const route = await findTicket(env, upload ?? qr ?? pairingStatus ?? '');
        if (typeof route?.subject !== 'string' && pairingStatus) return json({ status: 'expired' });
        if (typeof route?.subject !== 'string')
          return json({ error: 'Credential expired or revoked.' }, 410);
        return await env.ACCOUNTS.getByName(digest(route.subject)).fetch(request);
      }
      const token = request.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
      if (!token) return unauthorized(env, url.pathname === chatgptMcpPath);
      let payload;
      try {
        // Paired: this host's issuer and this host's audience only (docs/cloud/hosts.md, "Sign-in").
        ({ payload } = await verifyAccessToken(
          env,
          token,
          tokenCheck(env, host, url.pathname === chatgptMcpPath ? chatgptMcpPath : '/mcp'),
        ));
      } catch {
        return unauthorized(env, url.pathname === chatgptMcpPath);
      }
      if (
        !payload.sub ||
        typeof payload.scope !== 'string' ||
        !payload.scope.split(' ').includes('myselfmd')
      )
        return json({ error: 'myselfmd scope required.' }, 403);
      if (
        payload.sub === reviewerUserId &&
        (typeof payload.iat !== 'number' || !(await reviewerActive(env, payload.iat)))
      )
        return json({ error: 'Reviewer access is revoked.' }, 401);
      if (payload.sub.startsWith('synthetic-tester-') && !syntheticLoginAllowed(env))
        return json({ error: 'Synthetic testers are disabled.' }, 401);
      const subject = `${env.ACCOUNT_NAMESPACE}|${payload.sub}`;
      if (url.pathname.startsWith('/api/cloud/')) {
        const storage = await cloudStorageRequest(
          request,
          env,
          { subject, client: typeof payload.azp === 'string' ? payload.azp : null },
          accountFiles,
        );
        if (storage) return storage;
        const insights = await cloudInsightsRequest(request, env, {
          subject,
          client: typeof payload.azp === 'string' ? payload.azp : null,
        });
        if (insights) return insights;
        const asked = await cloudAskRequest(request, env, {
          subject,
          client: typeof payload.azp === 'string' ? payload.azp : null,
        });
        if (asked) return asked;
        const permission = await cloudAgentPermissionRequest(request, env, {
          subject,
          client: typeof payload.azp === 'string' ? payload.azp : null,
        });
        if (permission) return permission;
        const assistants = await cloudAssistantsRequest(request, env, {
          subject,
          client: typeof payload.azp === 'string' ? payload.azp : null,
        });
        if (assistants) return assistants;
        const sharing = await cloudSharingRequest(request, env, {
          subject,
          client: typeof payload.azp === 'string' ? payload.azp : null,
          country: typeof request.cf?.country === 'string' ? request.cf.country : null,
        });
        if (sharing) return sharing;
      }
      if (url.pathname === '/api/claim' && request.method === 'POST') {
        const input = z
          .object({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
          .parse(await boundedJson(request.clone(), 4096));
        const route = await findTicket(env, input.ticket);
        if (typeof route?.subject === 'string' && route.subject !== subject)
          return json({ error: 'Sign in with the account that generated this QR code.' }, 403);
      }
      const account = env.ACCOUNTS.getByName(digest(subject));
      await account.ensureAccount(subject);
      return await account.fetch(request);
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError)
        return json({ error: 'Invalid request.' }, 400);
      if (error instanceof PairingError) return json({ error: error.message }, error.status);
      if (env.ALLOW_HTTP_DEV === '1') console.error(error);
      console.error('Worker request failed.', {
        path: /^\/(qr|api\/pairing-status)\//.test(new URL(request.url).pathname)
          ? '/qr/[ticket]'
          : new URL(request.url).pathname,
        errorType: error instanceof Error ? error.name : 'unknown',
      });
      return json({ error: 'Request could not be completed. Retry later.' }, 503);
    }
  },
};
export default worker;
/** @param {{PUBLIC_URL:string}} env @param {boolean} [chatgpt] */
function unauthorized(env, chatgpt = false) {
  return Response.json(
    { error: 'OAuth sign-in required or token expired.' },
    {
      status: 401,
      headers: {
        'Cache-Control': 'no-store',
        'WWW-Authenticate': `Bearer resource_metadata="${linkOrigin(env)}/.well-known/oauth-protected-resource${chatgpt ? chatgptMcpPath : '/mcp'}"`,
      },
    },
  );
}
