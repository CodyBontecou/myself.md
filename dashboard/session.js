import { connectWebAnalytics, resetWebAnalytics, trackWebAnalytics } from './analytics.js';
import { readJSONResponse } from '../packages/support-chat/errors.js';
/** @type {{issuer:string,clientId:string}|null} */ let config = null;
/** @type {{access_token:string,refresh_token?:string,id_token?:string,expires_in:number}|null} */ let tokens =
  null;
let expires = 0;
/** @type {Promise<void>|null} */ let refreshing = null;
let continuedProviderQuery = '';
function reset() {
  resetWebAnalytics();
  tokens = null;
}
export function hasSession() {
  return tokens !== null;
}
const loginKey = 'myselfmd-dashboard-login';
/** The same-origin /cloud path and query `value` resolves to, or null. Resolved first, so
 * `/cloud/..//x`, `//x`, `https://x` and `/cloudy` are refused. @param {string} value */
function cloudPath(value) {
  try {
    const url = new URL(value, location.origin);
    return url.origin === location.origin &&
      (url.pathname === '/cloud' || url.pathname.startsWith('/cloud/'))
      ? `${url.pathname}${url.search}`
      : null;
  } catch {
    return null;
  }
}
/** The /cloud page a sign-in under way in this tab returns to, or null when there is none, it is
 * older than `maxAge` ms, or it returns elsewhere. The callback uses the code exchange's 10 minutes.
 * A provider's fallback to /dashboard can come later: the server's signed login query lasts 15
 * minutes, and when it has expired the provider lands on /dashboard with only a cookie session.
 * Both stay on /cloud instead of showing the old dashboard. @param {number} [maxAge] */
export function cloudReturn(maxAge = 600000) {
  try {
    const login = /** @type {{created?:unknown,returnTo?:unknown}|null} */ (
      JSON.parse(sessionStorage.getItem(loginKey) ?? 'null')
    );
    return typeof login?.returnTo === 'string' &&
      typeof login.created === 'number' &&
      Date.now() - login.created <= maxAge
      ? cloudPath(login.returnTo)
      : null;
  } catch {
    return null;
  }
}
/** A provider's fallback to /dashboard used up the pending sign-in: /cloud restores the session
 * from the cookie with a fresh one, so a later /dashboard visit in this tab stays there. */
export function forgetPendingLogin() {
  sessionStorage.removeItem(loginKey);
}
/** @param {Record<string,string>} parameters */
async function exchange(parameters) {
  if (!config) throw new Error('Sign-in is not ready.');
  const response = await fetch(`${config.issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.clientId, ...parameters }),
  });
  if (response.status === 400 || response.status === 401) {
    reset();
  }
  tokens = /** @type {NonNullable<typeof tokens>} */ (await readJSONResponse(response));
  if (!tokens?.access_token || !Number.isFinite(tokens.expires_in)) {
    reset();
    throw new Error('Invalid sign-in response.');
  }
  expires = Date.now() + tokens.expires_in * 1000;
}
async function ensureToken(force = false) {
  if (!tokens) throw new Error('Sign in to continue.');
  if (!force && expires > Date.now() + 30000) return;
  if (!refreshing) {
    if (!tokens.refresh_token) {
      reset();
      throw new Error('Your session expired. Please sign in again.');
    }
    refreshing = exchange({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
    }).finally(() => {
      refreshing = null;
    });
  }
  await refreshing;
}
/** @template T @param {string} path @param {string} [method] @param {unknown} [body] @returns {Promise<T>} */
export async function api(path, method = 'GET', body) {
  await ensureToken();
  const rejectedToken = tokens?.access_token;
  const send = () =>
    fetch(path, {
      method,
      headers: {
        Authorization: `Bearer ${tokens?.access_token}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
    });
  let response = await send();
  if (response.status === 401 && tokens?.refresh_token) {
    await response.body?.cancel();
    if (tokens.access_token === rejectedToken) await ensureToken(true);
    response = await send();
  }
  if (response.status === 401) reset();
  const data = /** @type {T} */ (await readJSONResponse(response));
  return data;
}
function random() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}
async function authorizationUrl() {
  if (!config) throw new Error('Sign-in is not ready.');
  const verifier = random(),
    state = random();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
  sessionStorage.setItem(
    loginKey,
    JSON.stringify({
      verifier,
      state,
      created: Date.now(),
      returnTo: `${location.pathname === '/login' || location.pathname === '/login/' ? '/dashboard' : location.pathname}${location.search}`,
    }),
  );
  const url = new URL(`${config.issuer}/protocol/openid-connect/auth`);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: 'code',
    scope: 'openid profile email myselfmd offline_access',
    redirect_uri: `${location.origin}/dashboard/callback`,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  }).toString();
  return url;
}
/** @param {'apple'|'github'|'google'|'reviewer'} provider */
export async function signIn(provider) {
  trackWebAnalytics('sign_in_started', provider === 'reviewer' ? 'other' : provider);
  if (!config) throw new Error('Sign-in is not ready.');
  const query = new URLSearchParams(location.search);
  if (['/login', '/login/'].includes(location.pathname) && query.has('client_id')) {
    if (provider === 'reviewer') {
      location.assign(`${config.issuer}/reviewer-login${location.search}`);
      return;
    }
    // Continue the provider-signed authorization without replacing the client's PKCE or callback.
    const response = await fetch(`${config.issuer}/sign-in/social`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider,
        oauth_query: location.search.slice(1),
        callbackURL: `${location.origin}/dashboard`,
      }),
    });
    const result = /** @type {{url?:string}} */ (await readJSONResponse(response));
    if (!result.url) throw new Error('Sign-in could not continue. Please start again.');
    location.assign(new URL(result.url));
    return;
  }
  const url = await authorizationUrl();
  if (provider === 'reviewer') sessionStorage.setItem('myselfmd-reviewer-login', '1');
  url.searchParams.set('kc_idp_hint', provider);
  location.assign(url);
}
/** sessionStorage key: when this tab last started a silent restore (prompt=none). */
const restoreKey = 'myselfmd-silent-restore';
/** A silent restore isn't started again within this time: if the last one came back without a
 * session, the page shows signed out instead of looping (owner, 2026-12-25). */
const restorePause = 30000;
/** @type {{at:string,promise:Promise<boolean>}|null} */ let initializing = null;
/** Start or finish sign-in for this page. Concurrent callers on the same address share one run,
 * so a page never has two sign-ins in flight that overwrite each other's state and PKCE verifier.
 * The callback is another address and gets its own run. */
export function initializeSession() {
  const at = `${location.pathname}${location.search}`;
  if (initializing?.at === at) return initializing.promise;
  const run = {
    at,
    promise: startSession().finally(() => {
      if (initializing === run) initializing = null;
    }),
  };
  initializing = run;
  return run.promise;
}
async function startSession() {
  const response = await fetch('/dashboard/config', { cache: 'no-store' });
  config = /** @type {NonNullable<typeof config>} */ (await readJSONResponse(response));
  const loginQuery = new URLSearchParams(location.search);
  const selectedProvider = loginQuery.get('kc_idp_hint');
  if (
    ['/login', '/login/'].includes(location.pathname) &&
    ['myselfmd-phone', 'myselfmd-dashboard'].includes(loginQuery.get('client_id') ?? '') &&
    loginQuery.has('sig') &&
    loginQuery.has('exp') &&
    (selectedProvider === 'apple' || selectedProvider === 'github' || selectedProvider === 'google')
  ) {
    // Submit the original signed query; the server verifies it before starting the provider.
    // Initialization can run twice; a failure leaves the ordinary picker available for retry.
    if (continuedProviderQuery !== location.search) {
      continuedProviderQuery = location.search;
      await signIn(selectedProvider);
    }
    return false;
  }
  if (
    location.pathname === '/login' &&
    new URLSearchParams(location.search).has('client_id') &&
    sessionStorage.getItem('myselfmd-reviewer-login') === '1'
  ) {
    sessionStorage.removeItem('myselfmd-reviewer-login');
    location.assign(`${config.issuer}/reviewer-login${location.search}`);
    return false;
  }
  if (location.pathname !== '/dashboard/callback') {
    if (hasSession() || new URLSearchParams(location.search).has('client_id')) return hasSession();
    // Restore from the HttpOnly identity cookie after reload or reopening the browser.
    // PKCE and state protect the fresh exchange; no tokens enter browser storage.
    const identity = await fetch(`${config.issuer}/get-session`, { cache: 'no-store' });
    // Legacy identity providers may not expose this optional cookie-session endpoint.
    if (identity.status === 404) return false;
    const saved = /** @type {{session?:unknown}|null} */ (await readJSONResponse(identity));
    if (saved?.session) {
      const last = Number(sessionStorage.getItem(restoreKey) ?? 0);
      if (Date.now() - last < restorePause) {
        // The last restore in this tab came back without a session: stop, don't loop.
        sessionStorage.removeItem(restoreKey);
        return false;
      }
      sessionStorage.setItem(restoreKey, String(Date.now()));
      const url = await authorizationUrl();
      url.searchParams.set('prompt', 'none');
      location.assign(url);
      // Keep the page on "Signing in…" while the browser leaves; nothing else starts meanwhile.
      // If the navigation was stopped, it shows signed out after 10 s.
      return new Promise((done) => {
        setTimeout(() => done(false), 10000);
      });
    }
    return false;
  }
  const query = new URLSearchParams(location.search),
    stored = sessionStorage.getItem(loginKey),
    toCloud = cloudReturn();
  sessionStorage.removeItem(loginKey);
  // Take the code out of the address bar. A sign-in from /cloud waits on its own page.
  history.replaceState(null, '', toCloud ?? '/dashboard');
  if (toCloud) window.dispatchEvent(new Event('popstate'));
  if (query.has('error'))
    throw Object.assign(
      new Error(query.get('error_description') ?? query.get('error') ?? 'Sign-in failed.'),
      { code: query.get('error') ?? 'oauth_error' },
    );
  const login = stored
    ? /** @type {{verifier:string,state:string,created:number,returnTo?:string}} */ (
        JSON.parse(stored)
      )
    : null;
  if (
    !login ||
    query.get('state') !== login.state ||
    !query.get('code') ||
    Date.now() - login.created > 600000
  )
    throw new Error('Sign-in could not be verified. Please start again.');
  // A failed callback (an error, a state that doesn't match) throws above and starts nothing:
  // the restore marker stays, so a reload right after it doesn't restart sign-in either.
  await exchange({
    grant_type: 'authorization_code',
    code: query.get('code') ?? '',
    code_verifier: login.verifier,
    redirect_uri: `${location.origin}/dashboard/callback`,
  });
  sessionStorage.removeItem(restoreKey);
  const destination = new URL(login.returnTo ?? '/dashboard', location.origin);
  if (
    destination.origin === location.origin &&
    (['/dashboard', '/claim', '/delete-account', '/operator/analytics'].includes(
      destination.pathname,
    ) ||
      destination.pathname === '/cloud' ||
      destination.pathname.startsWith('/cloud/'))
  ) {
    history.replaceState(null, '', `${destination.pathname}${destination.search}`);
    window.dispatchEvent(new Event('popstate'));
  }
  await connectWebAnalytics(api).catch(() => {});
  return true;
}
export function signOut() {
  if (!config) return;
  const hint = tokens?.id_token;
  reset();
  sessionStorage.removeItem(loginKey);
  const logout = new URL(`${config.issuer}/protocol/openid-connect/logout`);
  logout.search = new URLSearchParams({
    client_id: config.clientId,
    post_logout_redirect_uri: `${location.origin}/dashboard`,
    ...(hint ? { id_token_hint: hint } : {}),
  }).toString();
  location.assign(logout);
}
