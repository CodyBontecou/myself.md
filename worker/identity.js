import { signInRateLimit, syntheticLoginAllowed } from './cloud/test-purchases.js';
import { withIdentityConfigCache } from './identity-config-cache.js';
import { createHash, randomBytes } from 'node:crypto';
import { accountLogins, connectedAccountsPage } from '../server/account-links.js';
import { revokeAppleToken } from '../server/apple-revocation.js';
import { decryptOAuthToken } from 'better-auth/oauth2';
import { PairingError } from '../server/errors.js';
import { decodeJwt } from 'jose';
import { appleClientSecret, exchangeAppleCode, issuedToBundle } from '../server/apple-native.js';
import { createIdentity } from '../server/identity.js';
import { onlyWithConsent } from './assistant-consent.js';
import { peopleDatabase } from './identity-people.js';
import { recordPhoneTokenExchange } from '../server/auth-diagnostics.js';
import { readBytes } from './request.js';
import { z } from 'zod';
import { cloudAppClientIds } from '../server/cloud-app-clients.js';
import { reviewerLoginPage, reviewerUserId } from '../server/reviewer.js';
import { identityPageSources, identityPageStyles } from '../server/identity-page-style.js';
import { brandLockupOf } from '../core/brand-mark.js';
import { brandOf } from '../core/brands.js';
import { chatgptMcpPath } from '../server/chatgpt-tools.js';
import { recordSignInHost } from './cloud/sign-in-hosts.js';
import { brandHeadOf } from '../core/brand-theme.js';
import { providerLogos } from '../server/provider-logos.js';
import {
  foreignResources,
  hostFor,
  hostTable,
  linkOrigin,
  resourcesOf,
  tokenFits,
} from '../server/hosts.js';

/** @typedef {import('../server/hosts.js').Host} Host */
/** Health.md's own GitHub OAuth app and Apple Services ID (owner, 2026-12-25). Optional: until
 * they are set, cloud.healthmd.app offers Google (one client, a second callback) and the phone's
 * native Apple sign-in only (docs/cloud/hosts.md, "Owner console steps").
 * @typedef {{HEALTHMD_GITHUB_AUTH_CLIENT_ID?:string, HEALTHMD_GITHUB_AUTH_CLIENT_SECRET?:string, HEALTHMD_APPLE_AUTH_CLIENT_ID?:string}} HealthMdLogins */

/** The GitHub and Apple web sign-in clients of a host, or null where the host has none.
 * @param {Env} env @param {Host} host */
function webClients(env, host) {
  if (host.brand !== 'healthmd')
    return {
      github: { id: env.GITHUB_AUTH_CLIENT_ID, secret: env.GITHUB_AUTH_CLIENT_SECRET },
      apple: env.APPLE_AUTH_CLIENT_ID,
    };
  const own = /** @type {HealthMdLogins} */ (env);
  return {
    github:
      own.HEALTHMD_GITHUB_AUTH_CLIENT_ID && own.HEALTHMD_GITHUB_AUTH_CLIENT_SECRET
        ? { id: own.HEALTHMD_GITHUB_AUTH_CLIENT_ID, secret: own.HEALTHMD_GITHUB_AUTH_CLIENT_SECRET }
        : null,
    apple: own.HEALTHMD_APPLE_AUTH_CLIENT_ID || null,
  };
}

/** The sign-in server of one host (docs/cloud/hosts.md, "Sign-in", option A): its own issuer,
 * resources, callbacks and login page, on the shared database and signing keys. Built per request,
 * as before; about 2 ms.
 * @param {Env} env @param {Host} host */
async function identity(env, host) {
  const clients = webClients(env, host);
  // A host without its own client keeps the first host's in the configuration, unused: its
  // login page and availableLogins don't offer that provider, and the callback isn't registered.
  const appleId = clients.apple ?? env.APPLE_AUTH_CLIENT_ID;
  // In the sign-in Worker the main Worker signs Apple's client secret and passes it (or withholds
  // it) per request (signInSecrets below); it never holds the Apple private key.
  const passed = /** @type {{APPLE_WEB_CLIENT_SECRET?:string}} */ (env).APPLE_WEB_CLIENT_SECRET;
  const secret = passed ?? (await appleSecret(env, appleId));
  const people = peopleDatabase(env);
  // Resource rows and signing keys come from a short per-isolate cache (identity-config-cache.js).
  const auth = createIdentity(withIdentityConfigCache(env.IDENTITY), {
    ...(people === env.IDENTITY ? {} : { people }),
    issuer: host.issuer,
    secret: env.IDENTITY_SECRET,
    resource: `${host.origin}/mcp`,
    resources: resourcesOf(host),
    googleId: env.GOOGLE_AUTH_CLIENT_ID,
    googleSecret: env.GOOGLE_AUTH_CLIENT_SECRET,
    githubId: clients.github?.id ?? env.GITHUB_AUTH_CLIENT_ID,
    githubSecret: clients.github?.secret ?? env.GITHUB_AUTH_CLIENT_SECRET,
    appleId,
    appleSecret: secret,
    // The iOS app's bundle ID is the audience of native Sign in with Apple tokens.
    ...(env.APPLE_IAP_BUNDLE_ID ? { appleBundleId: env.APPLE_IAP_BUNDLE_ID } : {}),
    googleNativeClientIds: googleNativeClientIds(env),
    reviewerEnabled: env.REVIEWER_LOGIN_ENABLED === '1',
    syntheticEnabled: syntheticLoginAllowed(env),
    rateLimitMax: signInRateLimit(env),
  });
  // Keep the adapter and its initialization promises inside the current request.
  // A canceled request must not leave later requests awaiting its unfinished D1 I/O.
  const context = await auth.$context;
  await context.checkSchema?.();
  return auth;
}
/** Stands in for a secret the main Worker has but a sign-in request doesn't need, so the sign-in
 * Worker configures the same providers; sent to a provider by mistake, it is simply refused. */
const withheldSecret = 'withheld-by-the-main-worker';
/** Names the sign-in Worker may be handed (worker/sign-in-worker.js). Never CLOUD_MASTER_KEY. */
export const signInSecretNames = /** @type {const} */ ([
  'IDENTITY_SECRET',
  'GOOGLE_AUTH_CLIENT_ID',
  'GOOGLE_AUTH_CLIENT_SECRET',
  'GITHUB_AUTH_CLIENT_ID',
  'GITHUB_AUTH_CLIENT_SECRET',
  'APPLE_AUTH_CLIENT_ID',
  'APPLE_IAP_BUNDLE_ID',
  'APPLE_WEB_CLIENT_SECRET',
  'APPLE_NATIVE_CLIENT_SECRET',
  'HEALTHMD_GITHUB_AUTH_CLIENT_ID',
  'HEALTHMD_GITHUB_AUTH_CLIENT_SECRET',
  'HEALTHMD_APPLE_AUTH_CLIENT_ID',
  'SYNTHETIC_PASSWORD',
]);
/**
 * The secrets one sign-in request needs, from the main Worker's own (docs/cloud/sign-in-worker.md):
 * IDENTITY_SECRET and the public client ids always; a provider's client secret only on that
 * provider's callback, for this host's client; Apple's client secret as a short-lived JWT the main
 * Worker signs (never the private key), on Apple's callback or a native Apple sign-in. Anything
 * else the main Worker has comes as `withheldSecret`, so the sign-in server configures the same
 * providers as before.
 * @param {Env} env @param {Host} host @param {string} path the request path under the realm
 * @returns {Promise<Record<string, string>>}
 */
export async function signInSecrets(env, host, path) {
  const any = /** @type {Record<string, string|undefined>} */ (/** @type {unknown} */ (env));
  /** @type {Record<string, string>} */
  const out = {};
  /** @param {string} name @param {boolean} needed */
  const pass = (name, needed) => {
    if (any[name]) out[name] = needed ? String(any[name]) : withheldSecret;
  };
  for (const name of [
    'IDENTITY_SECRET',
    'GOOGLE_AUTH_CLIENT_ID',
    'GITHUB_AUTH_CLIENT_ID',
    'APPLE_AUTH_CLIENT_ID',
    'APPLE_IAP_BUNDLE_ID',
    'HEALTHMD_GITHUB_AUTH_CLIENT_ID',
    'HEALTHMD_APPLE_AUTH_CLIENT_ID',
  ])
    pass(name, true);
  pass('GOOGLE_AUTH_CLIENT_SECRET', path === '/broker/google/endpoint');
  const github = path === '/broker/github/endpoint';
  pass('GITHUB_AUTH_CLIENT_SECRET', github && host.brand !== 'healthmd');
  pass('HEALTHMD_GITHUB_AUTH_CLIENT_SECRET', github && host.brand === 'healthmd');
  out.APPLE_WEB_CLIENT_SECRET =
    path === '/broker/apple/endpoint' && env.APPLE_AUTH_PRIVATE_KEY
      ? await appleSecret(env, webClients(env, host).apple ?? env.APPLE_AUTH_CLIENT_ID)
      : withheldSecret;
  if (path === '/native/sign-in' && env.APPLE_IAP_BUNDLE_ID && env.APPLE_AUTH_PRIVATE_KEY)
    out.APPLE_NATIVE_CLIENT_SECRET = await appleSecret(env, env.APPLE_IAP_BUNDLE_ID);
  // Staging's synthetic testers only (production has no SYNTHETIC_PASSWORD).
  if (syntheticLoginAllowed(env)) pass('SYNTHETIC_PASSWORD', path === '/reviewer-login');
  return out;
}
/** @param {Env} env @param {string} clientId */
function appleSecret(env, clientId) {
  return appleClientSecret({
    teamId: env.APPLE_AUTH_TEAM_ID,
    keyId: env.APPLE_AUTH_KEY_ID,
    privateKey: env.APPLE_AUTH_PRIVATE_KEY,
    clientId,
  });
}
/** Optional comma-separated Google OAuth client IDs of the iOS/Android apps.
 * @param {Env} env */
function googleNativeClientIds(env) {
  const value = /** @type {{GOOGLE_NATIVE_CLIENT_IDS?:string}} */ (env).GOOGLE_NATIVE_CLIENT_IDS;
  return (value ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}
const nativeSignInSchema = z
  .object({
    provider: z.enum(['apple', 'google']),
    idToken: z.string().min(20).max(8192),
    nonce: z.string().min(32).max(256),
    oauth_query: z.string().min(1).max(8192),
    authorizationCode: z.string().min(1).max(2048).optional(),
    name: z
      .object({
        firstName: z.string().max(200).optional(),
        lastName: z.string().max(200).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
/** Sign the phone in with a native Apple/Google sheet's ID token, continuing its signed PKCE
 * authorization. Returns only the myselfmd://oauth redirect carrying the one-time code; the app
 * exchanges it with its code verifier as in the browser flow. No web session cookie is returned.
 * @param {Request} request @param {Env} env @param {Host} host
 * @param {Awaited<ReturnType<typeof identity>>} auth */
async function nativeSignIn(request, env, host, auth) {
  if (request.method !== 'POST')
    return Response.json({ error: 'Method not allowed.' }, { status: 405 });
  const parsed = nativeSignInSchema.safeParse(
    (() => {
      try {
        return JSON.parse(
          new TextDecoder().decode(/** @type {Uint8Array} */ (bodyBytes.get(request))),
        );
      } catch {
        return null;
      }
    })(),
  );
  if (!parsed.success) return Response.json({ error: 'invalid_request' }, { status: 400 });
  const input = parsed.data;
  const query = new URLSearchParams(input.oauth_query);
  if (
    query.get('client_id') !== 'myselfmd-phone' ||
    query.get('redirect_uri') !== 'myselfmd://oauth'
  )
    return Response.json({ error: 'invalid_request' }, { status: 400 });
  if (foreignResources(env, host, query.getAll('resource')).length) return invalidTarget();
  if (input.provider === 'google' && !googleNativeClientIds(env).length)
    return Response.json({ error: 'provider_unavailable' }, { status: 404 });
  /** @type {string|undefined} */
  let accessToken;
  if (input.provider === 'apple') {
    if (!env.APPLE_IAP_BUNDLE_ID || !input.authorizationCode)
      return Response.json({ error: 'invalid_request' }, { status: 400 });
    let subject;
    try {
      subject = String(decodeJwt(input.idToken).sub ?? '');
    } catch {
      return Response.json({ error: 'invalid_token' }, { status: 401 });
    }
    // Keep a revocable Apple token for account deletion; Better Auth verifies the ID token itself.
    try {
      ({ accessToken } = await exchangeAppleCode({
        clientId: env.APPLE_IAP_BUNDLE_ID,
        clientSecret:
          /** @type {{APPLE_NATIVE_CLIENT_SECRET?:string}} */ (env).APPLE_NATIVE_CLIENT_SECRET ??
          (await appleSecret(env, env.APPLE_IAP_BUNDLE_ID)),
        code: input.authorizationCode,
        subject,
      }));
    } catch {
      return Response.json({ error: 'invalid_token' }, { status: 401 });
    }
  }
  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Origin: new URL(host.issuer).origin,
  });
  const ip = request.headers.get('cf-connecting-ip');
  if (ip) headers.set('cf-connecting-ip', ip);
  const response = await auth.handler(
    new Request(`${host.issuer}/sign-in/social`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        provider: input.provider,
        oauth_query: input.oauth_query,
        idToken: {
          token: input.idToken,
          nonce: input.nonce,
          ...(accessToken ? { accessToken } : {}),
          ...(input.name ? { user: { name: input.name } } : {}),
        },
      }),
    }),
  );
  const result =
    /** @type {{url?:unknown,redirect_uri?:unknown,code?:unknown,message?:unknown}|null} */ (
      await response.json().catch(() => null)
    );
  const location = result?.url ?? result?.redirect_uri;
  if (!response.ok || typeof location !== 'string' || !location.startsWith('myselfmd://oauth')) {
    const message = typeof result?.message === 'string' ? result.message : '';
    const error =
      result?.code === 'OAUTH_LINK_ERROR' && /linked to a different user/.test(message)
        ? 'account_already_linked_to_different_user'
        : result?.code === 'OAUTH_LINK_ERROR'
          ? 'account_not_linked'
          : response.status === 429
            ? 'rate_limited'
            : response.status === 401
              ? 'invalid_token'
              : 'sign_in_failed';
    return Response.json(
      { error },
      { status: response.ok ? 400 : response.status, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return Response.json({ url: location }, { headers: { 'Cache-Control': 'no-store' } });
}
/** Request bodies read once by the identity router, keyed by request.
 * @type {WeakMap<Request,Uint8Array>} */
const bodyBytes = new WeakMap();
/** Start a provider-hinted, signed first-party login on the server and redirect the browser
 * straight to the provider, instead of loading the dashboard page to do it in script. Returns
 * null whenever the ordinary login page should handle the request.
 * @param {Request} request @param {Env} env */
export async function continueProviderLogin(request, env) {
  if (request.method !== 'GET' || env.IDENTITY_ENABLED !== '1') return null;
  const url = new URL(request.url);
  const host = hostFor(env, url);
  const query = url.searchParams;
  const provider = query.get('kc_idp_hint');
  if (
    !(
      ['myselfmd-phone', 'myselfmd-dashboard'].includes(query.get('client_id') ?? '') ||
      cloudAppClientIds.has(query.get('client_id') ?? '')
    ) ||
    !query.has('sig') ||
    !query.has('exp') ||
    !availableLogins(env, host).includes(provider ?? '') ||
    foreignResources(env, host, query.getAll('resource')).length
  )
    return null;
  const auth = await identity(env, host);
  const headers = new Headers(request.headers);
  headers.set('Content-Type', 'application/json');
  headers.set('Accept', 'application/json');
  headers.set('Origin', host.origin);
  const response = await auth.handler(
    new Request(`${host.issuer}/sign-in/social`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        provider,
        oauth_query: url.search.slice(1),
        callbackURL: `${host.origin}/dashboard`,
      }),
    }),
  );
  if (!response.ok) return null;
  const result = /** @type {{url?:unknown}|null} */ (await response.json().catch(() => null));
  if (typeof result?.url !== 'string') return null;
  const target = new URL(result.url);
  if (target.protocol !== 'https:') return null;
  // Keep the provider state cookies set by the sign-in call; they belong to this browser.
  const redirect = new Headers(response.headers);
  redirect.delete('Content-Type');
  redirect.delete('Content-Length');
  redirect.set('Location', target.href);
  redirect.set('Cache-Control', 'no-store');
  redirect.set('Referrer-Policy', 'no-referrer');
  return new Response(null, { status: 302, headers: redirect });
}
/** Internal signature verification must not use the public HTTP rate-limit bucket.
 * The provider API retains the same published-key selection and rotation policy.
 * @param {Env} env */
export async function identityJwks(env) {
  // One key set for every host: the first host's server reads the same jwks table.
  const auth = await identity(env, hostFor(env, env.PUBLIC_URL));
  const api =
    /** @type {typeof auth.api & {getJwks:(options:{asResponse:true})=>Promise<Response>}} */ (
      auth.api
    );
  return api.getJwks({ asResponse: true });
}
/** @param {string} value */
function escape(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
/** What the consent page says an application asks for. A Health.md host says it in words, because
 * the scope's name (`myselfmd`) is myself.md's; a scope without words shows as it is, never hidden.
 * myself.md shows the scopes, as before. @param {URLSearchParams} query
 * @param {import('../core/brands.js').Brand} brand */
function requestedPermissions(query, brand) {
  const scopes = (query.get('scope') ?? '').split(/\s+/).filter(Boolean);
  if (!scopes.length) return '<p class="scope">No additional permissions requested.</p>';
  if (brand.key === 'myselfmd') return `<p class="scope">${escape(scopes.join(' '))}</p>`;
  // The ChatGPT connection has fewer tools (server/chatgpt-tools.js).
  const narrow = query.getAll('resource').some((resource) => resource.endsWith(chatgptMcpPath));
  /** @type {Record<string, [string, string]>} */
  const words = {
    myselfmd: [
      `Use your ${brand.cloud} data`,
      `Read the data you store and what others share with you.${narrow ? '' : ' It can also stop or reduce sharing.'}`,
    ],
    offline_access: ['Stay connected', 'Keep this access until you disconnect the application.'],
  };
  const known = scopes.flatMap((scope) => (Object.hasOwn(words, scope) ? [words[scope]] : []));
  const other = scopes.filter((scope) => !Object.hasOwn(words, scope));
  return [
    ...known.map(
      (item) =>
        `<div class="permission-detail"><h3>${escape(item?.[0] ?? '')}</h3><p>${escape(item?.[1] ?? '')}</p></div>`,
    ),
    ...(other.length
      ? [
          `<div class="permission-detail"><h3>Also requested</h3><p>${escape(other.join(' '))}</p></div>`,
        ]
      : []),
  ].join('');
}

/** @param {string} title @param {string} content @param {string[]} [formDestinations] @param {string} [styles]
 * @param {import('../core/brands.js').Brand} [brand] the host's name (core/brands.js) */
function page(title, content, formDestinations = [], styles = '', brand = brandOf('myselfmd')) {
  const nonce = styles ? crypto.randomUUID() : '';
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${brandHeadOf(brand.key)}<title>${escape(title)} · ${escape(brand.name)}</title>${styles ? `<style nonce="${nonce}">${styles}</style>` : ''}</head><body>${styles ? `<header class="brand">${brandLockupOf(brand.name, brand.key)}</header>` : ''}<main><h1>${escape(title)}</h1>${content}</main></body></html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        // Keep the Origin header on same-origin form POSTs without leaking OAuth queries externally.
        'Referrer-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': `default-src 'none'; ${nonce ? `style-src 'nonce-${nonce}'; ${identityPageSources}; ` : ''}form-action 'self' ${formDestinations.join(' ')}; base-uri 'none'; frame-ancestors 'none'`,
      },
    },
  );
}
/** @param {Request} request @param {Env} env */
export async function identityRequest(request, env) {
  const url = new URL(request.url);
  const host = hostFor(env, url);
  const base = new URL(host.issuer).pathname;
  const path = url.pathname.slice(base.length);
  const brand = brandOf(host.brand);
  const back = `<a href="${escape(brand.home)}">Back to ${escape(brand.name)}</a>`;
  if (path === '/error') {
    if (!['GET', 'HEAD'].includes(request.method))
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    const error = url.searchParams.get('error');
    const title =
      error === 'account_not_linked'
        ? 'Connect your sign-in method'
        : error === 'state_mismatch'
          ? 'Start a new sign-in attempt'
          : 'Sign-in could not finish';
    const guidance =
      error === 'account_not_linked'
        ? '<p class="intro">An account already exists with this email, but this sign-in method is not connected to it.</p><section class="permissions" aria-labelledby="recovery-title"><h2 id="recovery-title">How to connect it</h2><div class="permission-detail"><h3>Sign in with your original method</h3><p>Use the Apple, Google or GitHub login you used to create your account.</p></div><div class="permission-detail"><h3>Open Connected logins</h3><p>From your dashboard account menu, open Connected logins and connect the provider you want to use.</p></div></section><p class="decision-note">Matching email addresses never connect accounts automatically.</p>'
        : error === 'state_mismatch'
          ? `<p class="intro">This sign-in attempt could not be verified. It may have expired, already been used, or been replaced by another attempt.</p><section class="permissions" aria-labelledby="recovery-title"><h2 id="recovery-title">Try a fresh attempt</h2><div class="permission-detail"><h3>Keep sign-in in one browser</h3><p>Start again below and complete sign-in within 15 minutes. Use one sign-in tab at a time and allow cookies for ${escape(brand.name)}.</p></div></section><p class="decision-note">If you started from the app or an AI agent, restart sign-in there to continue that connection.</p>`
          : '<p class="intro">We could not complete sign-in. Start a fresh attempt, or return to the app or AI agent that opened sign-in.</p>';
    return page(
      title,
      `${guidance}${error === 'state_mismatch' ? '<p class="decision-note">Close this window and start sign-in again in the app or AI agent that opened it.</p>' : '<a class="action-link primary" href="/login">Try sign-in again</a>'}<nav class="sign-in-footer" aria-label="Other options">${back}</nav>`,
      [],
      identityPageStyles,
      brand,
    );
  }
  const auth = await identity(env, host);
  if (path === '/native/sign-in') {
    if (request.method === 'POST') bodyBytes.set(request, await readBytes(request, 32768));
    return nativeSignIn(request, env, host, auth);
  }
  if (path === '/reviewer-login') {
    const client = await env.IDENTITY.prepare(
      'SELECT redirectUris FROM oauthClient WHERE clientId=?',
    )
      .bind(url.searchParams.get('client_id') ?? '')
      .first();
    const redirect = url.searchParams.get('redirect_uri');
    const registered = z.array(z.string()).parse(JSON.parse(String(client?.redirectUris ?? '[]')));
    // Chromium checks redirects after form POSTs too; query text alone grants no destination.
    const callback = redirect && registered.includes(redirect) ? new URL(redirect) : null;
    const bounded =
      request.method === 'POST'
        ? new Request(request, { method: 'POST', body: await readBytes(request, 16384) })
        : request;
    return reviewerLoginPage(
      bounded,
      auth,
      await reviewerActive(env),
      callback ? [callback.origin === 'null' ? callback.protocol : callback.origin] : [],
      syntheticLoginAllowed(env)
        ? {
            password: /** @type {string} */ (
              /** @type {{SYNTHETIC_PASSWORD?:string}} */ (env).SYNTHETIC_PASSWORD
            ),
            ensure: (number) => ensureSyntheticTester(env, auth, number),
          }
        : null,
    );
  }
  if (path === '/connected-accounts') {
    const ownershipIndex = await peopleDatabase(env)
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name='account_provider_identity_unique'",
      )
      .first();
    if (!ownershipIndex)
      return Response.json(
        {
          error:
            'Connected logins are unavailable until the identity ownership migration is applied.',
        },
        { status: 503 },
      );
    const boundedRequest =
      request.method === 'POST'
        ? new Request(request, { method: 'POST', body: await readBytes(request, 4096) })
        : request;
    return connectedAccountsPage(boundedRequest, auth, {
      issuer: host.issuer,
      namespace: env.ACCOUNT_NAMESPACE || env.OAUTH_ISSUER,
      available: availableLogins(env, host),
      brand,
    });
  }
  if (path === '/login' || path === '/consent') {
    if (request.method === 'GET') {
      const query = escape(url.search.slice(1));
      if (path === '/login')
        return page(
          `Sign in to ${brand.name}`,
          `<p class="intro">${escape(brand.accountNote)}</p><form class="sign-in-form" method="post"><input type="hidden" name="oauth_query" value="${query}">${loginButtons(env, host)}</form><nav class="sign-in-footer" aria-label="Other sign-in options"><a href="${base}/reviewer-login?${query}">Reviewer sign-in</a>${back}</nav>`,
          ['https://appleid.apple.com', 'https://github.com', 'https://accounts.google.com'],
          identityPageStyles,
          brand,
        );
      const client = await env.IDENTITY.prepare(
        'SELECT name, redirectUris FROM oauthClient WHERE clientId=?',
      )
        .bind(url.searchParams.get('client_id') ?? '')
        .first();
      const redirect = url.searchParams.get('redirect_uri');
      const registered = z
        .array(z.string())
        .parse(JSON.parse(String(client?.redirectUris ?? '[]')));
      // Chromium checks the form's redirect too. Trust registered callbacks, never query text alone.
      const callback = redirect && registered.includes(redirect) ? new URL(redirect) : null;
      return page(
        'Connect this application?',
        `<p class="intro"><strong>${escape(typeof client?.name === 'string' ? client.name : 'This application')}</strong> requests access to your ${escape(brand.name)} account.</p>
        <section class="permissions" aria-labelledby="permissions-title">
          <h2 id="permissions-title">Requested permissions</h2>
          ${requestedPermissions(url.searchParams, brand)}
          ${brand.key === 'myselfmd' ? `<div class="permission-detail"><h3>Your sharing choices stay in place</h3><p>This application can receive data from profiles you have already approved for agent access, including shared cloud exports. Your existing device selections and data grants still limit what it can read.</p></div>` : `<div class="permission-detail"><h3>It can’t share more</h3><p>This application can’t share more of your data. What others share with you is limited to what they chose.</p></div>`}
          <div class="permission-detail"><h3>AI providers may keep copies</h3><p>Your approved data can reach this application and any AI providers it uses. They use their own privacy and retention policies. Revoking access stops future reads; it cannot recall copies already received.</p></div>
          ${brand.key === 'myselfmd' ? `<div class="permission-detail"><h3>Queries use your export allowance</h3><p>Agent queries count toward your export allowance.</p></div>` : ''}
        </section>
        <p class="decision-note">Only allow access if you trust this application and its data policies. <a href="${brand.key === 'myselfmd' ? '/privacy' : escape(brand.privacy)}">Read the ${escape(brand.name)} privacy policy</a>.</p>
        <form method="post"><input type="hidden" name="oauth_query" value="${query}"><button class="primary" type="submit" name="accept" value="true">Allow access</button><button class="secondary" type="submit" name="accept" value="false">Cancel</button></form>`,
        callback ? [callback.origin === 'null' ? callback.protocol : callback.origin] : [],
        identityPageStyles,
        brand,
      );
    }
    if (
      request.method !== 'POST' ||
      // The page's own host (server/hosts.js), so a form on one host can't post to the other.
      request.headers.get('origin') !== host.origin
    ) {
      return Response.json({ error: 'Invalid sign-in request.' }, { status: 403 });
    }
    const form = new URLSearchParams(new TextDecoder().decode(await readBytes(request, 16384)));
    const provider = form.get('provider');
    if (path === '/login' && !availableLogins(env, host).includes(provider ?? ''))
      return Response.json({ error: 'Unsupported provider.' }, { status: 400 });
    if (
      foreignResources(
        env,
        host,
        new URLSearchParams(form.get('oauth_query') ?? '').getAll('resource'),
      ).length
    )
      return invalidTarget();
    const target = new URL(
      host.issuer + (path === '/login' ? '/sign-in/social' : '/oauth2/consent'),
    );
    const headers = new Headers(request.headers);
    headers.set('Content-Type', 'application/json');
    const response = await auth.handler(
      new Request(target, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          oauth_query: form.get('oauth_query') ?? '',
          ...(path === '/login'
            ? { provider, callbackURL: `${host.origin}/dashboard` }
            : { accept: form.get('accept') === 'true' }),
        }),
      }),
    );
    if (!response.ok || response.status === 302) return response;
    const result = /** @type {{url?:string,redirect_uri?:string}} */ (await response.json());
    const location = result.url ?? result.redirect_uri;
    if (!location) return Response.json({ error: 'Sign-in could not continue.' }, { status: 400 });
    const resultHeaders = new Headers(response.headers);
    resultHeaders.set('Location', location);
    resultHeaders.set('Cache-Control', 'no-store');
    return new Response(null, { status: 302, headers: resultHeaders });
  }
  const aliases = new Map([
    ['/protocol/openid-connect/auth', '/oauth2/authorize'],
    ['/protocol/openid-connect/token', '/oauth2/token'],
    ['/protocol/openid-connect/certs', '/jwks'],
    ['/protocol/openid-connect/userinfo', '/oauth2/userinfo'],
    ['/protocol/openid-connect/logout', '/oauth2/end-session'],
    ['/clients-registrations/openid-connect', '/oauth2/register'],
    ['/broker/github/endpoint', '/callback/github'],
    ['/broker/apple/endpoint', '/callback/apple'],
    ['/broker/google/endpoint', '/callback/google'],
  ]);
  const targetPath = aliases.get(path) ?? path;
  if (
    targetPath === '/sign-in/email' &&
    !syntheticLoginAllowed(env) &&
    !(await reviewerActive(env))
  )
    return Response.json({ error: 'Reviewer access is unavailable.' }, { status: 404 });
  if (
    ![
      '/.well-known/openid-configuration',
      '/.well-known/oauth-authorization-server',
      '/jwks',
      '/sign-in/social',
      '/sign-in/email',
      '/callback/github',
      '/callback/apple',
      '/callback/google',
      '/get-session',
      '/sign-out',
      '/oauth2/authorize',
      '/oauth2/token',
      '/oauth2/register',
      '/oauth2/consent',
      '/oauth2/continue',
      '/oauth2/userinfo',
      '/oauth2/revoke',
      '/oauth2/end-session',
      '/oauth2/end-session/confirm',
    ].includes(targetPath)
  )
    return Response.json({ error: 'Not found.' }, { status: 404 });
  let body;
  const headers = new Headers(request.headers);
  if (request.method === 'POST') {
    body = await readBytes(request, 65536);
    headers.delete('Content-Length');
  }
  if (targetPath === '/sign-in/social' && body) {
    // Provider ID tokens are accepted only through /native/sign-in, which binds them to a phone
    // authorization and keeps Apple's revocation token.
    let idToken = false;
    try {
      idToken = Boolean(JSON.parse(new TextDecoder().decode(body))?.idToken);
    } catch {
      /* Better Auth rejects malformed bodies itself. */
    }
    if (idToken) return Response.json({ error: 'native_sign_in_only' }, { status: 400 });
    // Another brand's host starts only the providers it has its own clients for: a missing one
    // would fall back to myself.md's client, whose callback isn't registered for this host.
    if (host.brand !== 'myselfmd') {
      let provider = '';
      try {
        provider = String(JSON.parse(new TextDecoder().decode(body))?.provider ?? '');
      } catch {
        /* Better Auth rejects malformed bodies itself. */
      }
      if (!availableLogins(env, host).includes(provider))
        return Response.json({ error: 'unsupported_provider' }, { status: 400 });
    }
  }
  if (targetPath === '/oauth2/register' && body) {
    const registration = z
      .object({
        redirect_uris: z.array(z.url()).min(1).max(8),
        application_type: z.enum(['web', 'native']).optional(),
      })
      .passthrough()
      .parse(JSON.parse(new TextDecoder().decode(body)));
    const hosts = new Set(['localhost', '127.0.0.1', 'chatgpt.com', 'claude.ai', 'grok.com']);
    if (
      registration.redirect_uris.some((uri) => {
        const callback = new URL(uri);
        return (
          (!hosts.has(callback.hostname) &&
            callback.href !== 'https://connect.smithery.ai/oauth/callback' &&
            callback.href !== 'https://connect.vercel.com/callback' &&
            callback.origin !== 'https://zapier.com' &&
            callback.origin !== 'https://glama.ai') ||
          callback.username ||
          callback.password ||
          callback.hash ||
          (callback.protocol !== 'https:' &&
            !(
              callback.protocol === 'http:' &&
              ['localhost', '127.0.0.1'].includes(callback.hostname)
            ))
        );
      })
    ) {
      return Response.json({ error: 'Unsupported client callback.' }, { status: 400 });
    }
    if (
      registration.application_type === undefined &&
      registration.redirect_uris.some((uri) => {
        const callback = new URL(uri);
        return (
          callback.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(callback.hostname)
        );
      })
    ) {
      // An omitted type defaults to web in the provider, which rejects even allowed loopback callbacks.
      // Classify that callback shape as native; preserve every URI and explicit client declaration.
      body = new TextEncoder().encode(
        JSON.stringify({ ...registration, application_type: 'native' }),
      );
    }
  }
  if (targetPath === '/oauth2/authorize') {
    // Paired (docs/cloud/hosts.md, "Sign-in"): a host signs in only for its own resources.
    if (foreignResources(env, host, url.searchParams.getAll('resource')).length)
      return invalidTarget();
    const client = url.searchParams.get('client_id');
    if (client === 'myselfmd-phone' || client === 'myselfmd-dashboard') {
      if (!url.searchParams.has('resource')) url.searchParams.set('resource', `${host.origin}/mcp`);
      const scopes = new Set((url.searchParams.get('scope') ?? '').split(' ').filter(Boolean));
      scopes.add('offline_access');
      url.searchParams.set('scope', [...scopes].join(' '));
    } else if (client && cloudAppClientIds.has(client) && !url.searchParams.has('resource')) {
      // App clients only reach the Cloud app API (docs/cloud/app-api.md); no refresh token.
      url.searchParams.set('resource', `${host.origin}/v1`);
    }
  }
  if (targetPath === '/oauth2/token') {
    // Paired: a code or refresh token from the other host is refused here before it is spent,
    // and any token this host would issue for another host's resource is dropped below.
    const form = new URLSearchParams(new TextDecoder().decode(body));
    if (
      foreignResources(env, host, [
        ...form.getAll('resource'),
        ...((await grantResources(env, form)) ?? []),
      ]).length
    )
      return invalidTarget();
  }
  url.pathname = base + targetPath;
  const response = await auth.handler(
    new Request(url, { method: request.method, headers, ...(body ? { body } : {}) }),
  );
  if (targetPath === '/oauth2/token') {
    const client = new URLSearchParams(new TextDecoder().decode(body)).get('client_id');
    if (client === 'myselfmd-phone') recordPhoneTokenExchange(response.status);
    const answer = await onlyForHost(env, host, response);
    await rememberSignInHost(env, host, body, answer);
    return onlyWithConsent(env, answer, client);
  }
  if (
    ['/oauth2/end-session', '/oauth2/end-session/confirm'].includes(targetPath) &&
    response.headers.get('content-type')?.includes('text/html')
  ) {
    return logoutPage(response, brand);
  }
  // Browser clients use both the OAuth endpoint and the legacy native/dashboard alias.
  if (
    targetPath === '/oauth2/authorize' &&
    response.status === 200 &&
    (path === '/protocol/openid-connect/auth' ||
      request.headers.get('sec-fetch-mode') === 'navigate' ||
      request.headers.get('accept')?.includes('text/html'))
  ) {
    const result = /** @type {{redirect?:boolean,url?:string}} */ (await response.clone().json());
    if (result.redirect && result.url) {
      const redirectHeaders = new Headers(response.headers);
      redirectHeaders.set('Location', result.url);
      redirectHeaders.set('Cache-Control', 'no-store');
      return new Response(null, { status: 302, headers: redirectHeaders });
    }
  }
  return response;
}

/** Style the provider's browser result while retaining its form, cookies and protocol decisions.
 * @param {Response} response @param {import('../core/brands.js').Brand} brand */
function logoutPage(response, brand) {
  const nonce = crypto.randomUUID();
  const headers = new Headers(response.headers);
  headers.set(
    'Content-Security-Policy',
    `default-src 'none'; style-src 'nonce-${nonce}'; ${identityPageSources}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
  );
  headers.set('Referrer-Policy', 'same-origin');
  headers.delete('Content-Length');
  const footer = `<nav class="sign-in-footer" aria-label="Other options"><a href="${escape(brand.home)}">Back to ${escape(brand.name)}</a></nav>`;
  return new HTMLRewriter()
    .on('html', {
      element: (element) => {
        element.setAttribute('lang', 'en');
      },
    })
    .on('title', {
      element: (element) => {
        element.setInnerContent(`Sign out · ${brand.name}`);
      },
    })
    .on('head', {
      element: (element) => {
        element.append(
          `<meta name="viewport" content="width=device-width,initial-scale=1">${brandHeadOf(brand.key)}<style nonce="${nonce}">${identityPageStyles}
        .logout-icon { display: grid; place-items: center; width: 48px; height: 48px; margin-bottom: 24px; border: 1px solid var(--border); border-radius: 14px; background: var(--inset); }
        .logout-actions .action-link { margin: 0; }
        .logout-note { margin: 0 0 24px; padding: 16px; border: 1px solid var(--border); border-radius: 12px; background: var(--inset); color: var(--muted); font-size: 13px; line-height: 1.6; }
        </style>`,
          { html: true },
        );
      },
    })
    .on('body', {
      element: (element) => {
        element.prepend(`<header class="brand">${brandLockupOf(brand.name, brand.key)}</header>`, {
          html: true,
        });
      },
    })
    .on('main', {
      element: (element) => {
        element.prepend(
          '<div class="logout-icon" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5H5v14h4M14 8l4 4-4 4M9 12h9"/></svg></div>',
          { html: true },
        );
        element.append(footer, { html: true });
      },
    })
    .on('h1', {
      element: (element) => {
        element.setInnerContent(
          response.ok ? `Sign out of ${brand.name}?` : 'Sign-out could not finish',
        );
      },
    })
    .on('main > p', {
      element: (element) => {
        element.setAttribute('class', 'intro');
      },
    })
    .on('form[data-oidc-logout-confirmation]', {
      element: (element) => {
        element.setAttribute('class', 'logout-actions');
        element.before(
          '<p class="logout-note">Signing out won’t delete your account or saved exports.</p>',
          { html: true },
        );
        element.append('<a class="action-link secondary" href="/dashboard">Cancel</a>', {
          html: true,
        });
      },
    })
    .on('form[data-oidc-logout-confirmation] button', {
      element: (element) => {
        element.setAttribute('class', 'primary');
        element.setInnerContent('Sign out');
      },
    })
    .on('[data-oidc-logout-state="logged-out"]', {
      element: (element) => {
        element.before('<h1>You’re signed out</h1>', { html: true });
        element.after('<a class="action-link primary" href="/login">Sign in again</a>', {
          html: true,
        });
      },
    })
    .on('[data-oidc-logout-state="error"]', {
      element: (element) => {
        element.after('<a class="action-link primary" href="/dashboard">Back to dashboard</a>', {
          html: true,
        });
      },
    })
    .transform(new Response(response.body, { status: response.status, headers }));
}

/** Revoke Apple's stored grant before removing the identity and all cascading OAuth records.
 * @param {Env} env @param {string} subject */
export async function deleteIdentity(env, subject) {
  if (env.IDENTITY_ENABLED !== '1')
    throw new PairingError(503, 'Account deletion requires the hosted identity service.');
  const id = subject.slice(subject.indexOf('|') + 1);
  const auth = await identity(env, hostFor(env, env.PUBLIC_URL));
  const context = await auth.$context;
  const accounts = await context.internalAdapter.findAccounts(id);
  await accounts
    .filter((account) => account.providerId === 'apple')
    .reduce(async (previous, account) => {
      await previous;
      if (!account.refreshToken && !account.accessToken)
        throw new PairingError(
          409,
          'Sign in with Apple again to authorize token revocation, then retry deletion.',
        );
      const provider = context.socialProviders.find((value) => value.id === 'apple');
      if (!provider) throw new Error('Apple provider is unavailable.');
      // Refresh tokens only come from the web Services ID flow. A native app sign-in stores an
      // access token issued to the bundle ID (named by its ID token), revoked with that client.
      const native =
        Boolean(env.APPLE_IAP_BUNDLE_ID) &&
        Boolean(account.accessToken) &&
        issuedToBundle(account.idToken, env.APPLE_IAP_BUNDLE_ID);
      if (account.refreshToken)
        await revokeWebAppleToken(
          env,
          String(provider.options?.clientSecret),
          await decryptOAuthToken(account.refreshToken, context),
        );
      if (native && account.accessToken)
        await revokeAppleToken({
          clientId: env.APPLE_IAP_BUNDLE_ID,
          clientSecret: await appleSecret(env, env.APPLE_IAP_BUNDLE_ID),
          token: await decryptOAuthToken(account.accessToken, context),
          hint: 'access_token',
        });
      else if (!account.refreshToken && account.accessToken)
        await revokeAppleToken({
          clientId: env.APPLE_AUTH_CLIENT_ID,
          clientSecret: String(provider.options?.clientSecret),
          token: await decryptOAuthToken(account.accessToken, context),
          hint: 'access_token',
        });
    }, Promise.resolve());
  const people = peopleDatabase(env);
  // Split sign-in data: the global stand-in first, whose cascades remove tokens and consents.
  if (people !== env.IDENTITY)
    await env.IDENTITY.prepare('DELETE FROM "user" WHERE id=?').bind(id).run();
  await people.batch([
    people
      .prepare(
        `DELETE FROM verification WHERE CASE WHEN json_valid(value) THEN
        (json_extract(value,'$.type')='authorization_code' AND (
          (json_type(value,'$.userId')='text' AND json_extract(value,'$.userId')=?) OR
          (json_type(value,'$.sessionId')='text' AND json_extract(value,'$.sessionId') IN
            (SELECT id FROM session WHERE userId=?))
        )) OR (
          json_type(value,'$.oauthState')='text' AND
          identifier='auth-state:' || json_extract(value,'$.oauthState') AND
          json_type(value,'$.callbackURL')='text' AND
          json_type(value,'$.codeVerifier')='text' AND
          json_type(value,'$.expiresAt') IN ('integer','real') AND
          json_type(value,'$.link')='object' AND
          json_type(value,'$.link.email')='text' AND
          json_type(value,'$.link.userId')='text' AND json_extract(value,'$.link.userId')=?
        ) ELSE 0 END`,
      )
      .bind(id, id, id),
    people.prepare('DELETE FROM "user" WHERE id=?').bind(id),
  ]);
}

/** The sign-in providers a host offers on the web. @param {Env} env @param {Host} host */
export function availableLogins(env, host) {
  const clients = webClients(env, host);
  return [
    ...(clients.apple ? ['apple'] : []),
    ...(clients.github ? ['github'] : []),
    ...(env.GOOGLE_AUTH_CLIENT_ID && env.GOOGLE_AUTH_CLIENT_SECRET ? ['google'] : []),
  ];
}

/** The login page's provider buttons. myself.md keeps its three as before; another host shows
 * the providers it has clients for. @param {Env} env @param {Host} host */
function loginButtons(env, host) {
  const names = /** @type {const} */ ({ apple: 'Apple', github: 'GitHub', google: 'Google' });
  const all = /** @type {const} */ (['apple', 'github', 'google']);
  const available = availableLogins(env, host);
  const shown =
    host.brand === 'myselfmd' ? all : all.filter((provider) => available.includes(provider));
  return shown
    .map(
      (provider) =>
        `<button class="secondary" type="submit" name="provider" value="${provider}">${providerLogos[provider]}<span>Continue with ${names[provider]}</span></button>`,
    )
    .join('');
}

/** RFC 8707's refusal of a resource this server doesn't sign in for. */
function invalidTarget() {
  return Response.json(
    { error: 'invalid_target', error_description: 'This resource belongs to another host.' },
    { status: 400, headers: { 'Cache-Control': 'no-store' } },
  );
}

/** The resources a code or refresh token was issued for, read before it is redeemed, so one from
 * the other host is refused without being spent (or rotated). The library stores both as the
 * unpadded base64url SHA-256 of the value, as onlyWithConsent reads them. Empty when not found:
 * the library then refuses it, or onlyForHost checks what it issues.
 * @param {Env} env @param {URLSearchParams} form @returns {Promise<string[]>} */
async function grantResources(env, form) {
  const grant = form.get('grant_type');
  const value =
    grant === 'refresh_token'
      ? form.get('refresh_token')
      : grant === 'authorization_code'
        ? form.get('code')
        : null;
  if (!value) return [];
  const stored = createHash('sha256').update(value).digest('base64url');
  const list = z.array(z.string()).catch([]);
  if (grant === 'refresh_token') {
    const row = await env.IDENTITY.prepare('SELECT resources FROM oauthRefreshToken WHERE token=?')
      .bind(stored)
      .first();
    return list.parse(parseJson(row?.resources));
  }
  const row = await peopleDatabase(env)
    .prepare('SELECT value FROM verification WHERE identifier=?')
    .bind(stored)
    .first();
  const code = /** @type {{resource?:unknown, query?:{resource?:unknown}}|null} */ (
    parseJson(row?.value)
  );
  const resource = code?.resource ?? code?.query?.resource;
  return list.parse(typeof resource === 'string' ? [resource] : resource);
}

/** @param {unknown} value */
function parseJson(value) {
  try {
    return typeof value === 'string' ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

/** A finished sign-in (a code redeemed for a token here): remember this host's brand for the
 * person's emails (worker/cloud/sign-in-hosts.js). Refreshes don't count: they aren't a sign-in.
 * @param {Env} env @param {Host} host @param {ArrayBuffer|Uint8Array|undefined} body @param {Response} answer */
async function rememberSignInHost(env, host, body, answer) {
  if (answer.status !== 200 || !body) return;
  if (
    new URLSearchParams(new TextDecoder().decode(body)).get('grant_type') !== 'authorization_code'
  )
    return;
  const issued = /** @type {{access_token?:unknown}|null} */ (
    await answer
      .clone()
      .json()
      .catch(() => null)
  );
  if (typeof issued?.access_token !== 'string') return;
  let sub;
  try {
    sub = decodeJwt(issued.access_token).sub;
  } catch {
    return;
  }
  if (typeof sub === 'string' && sub)
    await recordSignInHost(env, `${env.ACCOUNT_NAMESPACE}|${sub}`, host.brand, Date.now());
}

/** The token endpoint's answer, or invalid_target when the access token in it isn't this host's
 * own (its issuer, its resources). Catches what grantResources can't see; the refresh token that
 * came with such an answer is deleted, since nobody receives it.
 * @param {Env} env @param {Host} host @param {Response} response */
async function onlyForHost(env, host, response) {
  if (response.status !== 200) return response;
  const issued = /** @type {{access_token?:unknown, refresh_token?:unknown}|null} */ (
    await response
      .clone()
      .json()
      .catch(() => null)
  );
  if (typeof issued?.access_token !== 'string') return response;
  let payload;
  try {
    payload = decodeJwt(issued.access_token);
  } catch {
    // Opaque access tokens name no audience; our clients get signed ones.
    return response;
  }
  if (tokenFits(env, host, payload)) return response;
  if (typeof issued.refresh_token === 'string')
    await env.IDENTITY.prepare('DELETE FROM oauthRefreshToken WHERE token=?')
      .bind(createHash('sha256').update(issued.refresh_token).digest('base64url'))
      .run();
  return invalidTarget();
}

/** Revoke a web Sign in with Apple grant. The account doesn't record which Services ID issued it
 * (myself.md's, or Health.md's on cloud.healthmd.app), so each configured one is tried in turn.
 * @param {Env} env @param {string} firstSecret the first host's client secret @param {string} token */
async function revokeWebAppleToken(env, firstSecret, token) {
  const healthmd = hostTable(env).find((host) => host.brand === 'healthmd');
  const other = healthmd ? webClients(env, healthmd).apple : null;
  try {
    await revokeAppleToken({
      clientId: env.APPLE_AUTH_CLIENT_ID,
      clientSecret: firstSecret,
      token,
      hint: 'refresh_token',
    });
  } catch (error) {
    if (!other || other === env.APPLE_AUTH_CLIENT_ID) throw error;
    await revokeAppleToken({
      clientId: other,
      clientSecret: await appleSecret(env, other),
      token,
      hint: 'refresh_token',
    });
  }
}
/** Read only provider names for the authenticated account; never expose credentials or provider subjects.
 * @param {Env} env @param {string} subject */
export async function identityLogins(env, subject) {
  if (env.IDENTITY_ENABLED !== '1')
    throw new PairingError(503, 'Connected logins require the hosted identity service.');
  const namespace = env.ACCOUNT_NAMESPACE || env.OAUTH_ISSUER;
  // The connected-logins page of the host the dashboard is on (account.js passes linkEnv()).
  const host = hostFor(env, linkOrigin(env));
  if (!subject.startsWith(`${namespace}|`)) throw new PairingError(403, 'Invalid account.');
  const userId = subject.slice(namespace.length + 1);
  const people = peopleDatabase(env);
  const user = await people.prepare('SELECT id FROM user WHERE id=?').bind(userId).first();
  if (!user) throw new PairingError(410, 'Account no longer exists.');
  const rows = await people
    .prepare('SELECT providerId FROM account WHERE userId=?')
    .bind(userId)
    .all();
  if (userId === reviewerUserId)
    return {
      ...accountLogins(host.issuer, subject, [], []),
      kind: 'reviewer',
      socialLinkingAllowed: false,
    };
  return accountLogins(
    host.issuer,
    subject,
    rows.results.map((row) => String(row.providerId)),
    availableLogins(env, host),
  );
}

/** Revocation is checked at the resource boundary, including already-issued JWTs.
 * @param {Env} env @param {number} [issuedAt] */
export async function reviewerActive(env, issuedAt) {
  if (env.REVIEWER_LOGIN_ENABLED !== '1') return false;
  const row = await env.IDENTITY.prepare(
    'SELECT enabled, token_valid_after FROM reviewer_access WHERE user_id=?',
  )
    .bind(reviewerUserId)
    .first();
  return (
    row?.enabled === 1 && (issuedAt === undefined || issuedAt >= Number(row.token_valid_after))
  );
}

/** Create synthetic tester `number` on first sign-in (after an account deletion, a new user with a
 * new id), and return its email. Inserted directly, as the staging reviewer is: Better Auth's own
 * sign-up stays refused for these emails. Synthetic staging Worker only.
 * @param {Env} env @param {Awaited<ReturnType<typeof identity>>} auth @param {number} number */
async function ensureSyntheticTester(env, auth, number) {
  const email = `tester-${number}@staging.invalid`;
  const people = peopleDatabase(env);
  const existing = await people.prepare('SELECT id FROM "user" WHERE email=?').bind(email).first();
  if (existing) return email;
  const context = await auth.$context;
  const id = `synthetic-tester-${number}-${randomBytes(12).toString('base64url')}`;
  const hash = await context.password.hash(
    /** @type {string} */ (/** @type {{SYNTHETIC_PASSWORD?:string}} */ (env).SYNTHETIC_PASSWORD),
  );
  const now = Date.now();
  // A concurrent first sign-in may win the email; its user is then the one signed in.
  await people.batch([
    people
      .prepare(
        'INSERT OR IGNORE INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)',
      )
      .bind(id, `Synthetic tester ${number}`, email, now, now),
    people
      .prepare(
        `INSERT OR IGNORE INTO account (id,accountId,providerId,userId,password,createdAt,updatedAt)
       SELECT ?,?,'credential',id,?,?,? FROM "user" WHERE id=?`,
      )
      .bind(`${id}-credential`, id, hash, now, now, id),
  ]);
  if (people !== env.IDENTITY) {
    // The global stand-in of whichever user won the email (identity-split.js).
    const winner = await people
      .prepare('SELECT id FROM "user" WHERE email=?')
      .bind(email)
      .first('id');
    if (typeof winner === 'string')
      await env.IDENTITY.prepare(
        `INSERT OR IGNORE INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?1,'',?1,1,?2,?2)`,
      )
        .bind(winner, now)
        .run();
  }
  return email;
}
