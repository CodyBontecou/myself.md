// The hostnames one Worker answers on (docs/cloud/hosts.md). `PUBLIC_URL` is the first host, with
// `OAUTH_ISSUER`; `PUBLIC_URL_ALIASES` are older names for it, with the same issuer; `HOSTS` adds
// hosts with their own name and issuer, on the same sign-in database and accounts:
//
//   "HOSTS": "healthmd https://cloud.healthmd.app"      brand, a space, the origin; comma-separated
//
// Links a person follows (invites, manage_url, the deletion status page, sign-in callbacks) use the
// host the request came to, so a Health.md user stays on cloud.healthmd.app. The production checks
// (test purchases, synthetic testers, the model guard, the staging isolation check) refuse any
// configuration that names a production host, whichever field names it.

import { chatgptMcpPath } from './chatgpt-tools.js';

/** Hosts that are production, whatever the configuration says. A subdomain counts too. */
export const productionHostnames = /** @type {const} */ (['myself.md', 'cloud.healthmd.app']);

/** The name each host shows (B5 of the two-host plan fills in the per-brand text). */
const brands = /** @type {const} */ (['myselfmd', 'healthmd']);

/** @typedef {typeof brands[number]} Brand */
/** `analytics`: whether the product analytics of docs/product-analytics.md record anything on this
 * host. Off for Health.md (owner, 2026-12-26: no usage analytics on cloud.healthmd.app at launch).
 * @typedef {{origin:string, issuer:string, brand:Brand, analytics:boolean}} Host */
/** @typedef {{PUBLIC_URL:string, OAUTH_ISSUER?:string, PUBLIC_URL_ALIASES?:string, HOSTS?:string}} HostEnv */

/** Parse `HOSTS`. Entries that aren't `<brand> <origin>` with a known brand and an exact origin are
 * left out and reported, so a typo can't add a host (verify:cloud-staging checks both configs).
 * @param {string|undefined} value @param {string} realmPath e.g. /auth/realms/myselfmd */
export function parseHosts(value, realmPath) {
  /** @type {Host[]} */
  const hosts = [];
  /** @type {string[]} */
  const errors = [];
  for (const entry of (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)) {
    const [brand, origin, ...rest] = entry.split(/\s+/);
    const known = brands.find((name) => name === brand);
    let exact = false;
    try {
      const url = new URL(origin ?? '');
      exact = url.origin === origin && ['https:', 'http:'].includes(url.protocol);
    } catch {
      exact = false;
    }
    if (!known || !origin || !exact || rest.length) errors.push(entry);
    else
      hosts.push({
        origin,
        issuer: `${origin}${realmPath}`,
        brand: known,
        analytics: known === 'myselfmd',
      });
  }
  return { hosts, errors };
}

/** Every host, the first one first.
 * @param {HostEnv} env @returns {Host[]} */
export function hostTable(env) {
  const issuer = env.OAUTH_ISSUER || `${env.PUBLIC_URL}/auth/realms/myselfmd`;
  const realmPath = new URL(issuer).pathname;
  /** @type {Host[]} */
  const table = [{ origin: env.PUBLIC_URL, issuer, brand: 'myselfmd', analytics: true }];
  for (const origin of (env.PUBLIC_URL_ALIASES ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean))
    table.push({ origin, issuer, brand: 'myselfmd', analytics: true });
  for (const host of parseHosts(env.HOSTS, realmPath).hosts)
    if (!table.some((known) => known.origin === host.origin)) table.push(host);
  return table;
}

/** The host a request came to; the first host for any other name.
 * @param {HostEnv} env @param {Request|URL|string} request */
export function hostFor(env, request) {
  const url = new URL(
    typeof request === 'string' || request instanceof URL ? request : request.url,
  );
  const table = hostTable(env);
  return (
    table.find((host) => new URL(host.origin).host === url.host) ?? /** @type {Host} */ (table[0])
  );
}

/** The environment for one request: links (`linkOrigin`) follow the request's host. Bindings and
 * every other value are the same objects. @template {HostEnv} E @param {E} env @param {string} origin
 * @returns {E} */
export function withLinkOrigin(env, origin) {
  return { ...env, LINK_ORIGIN: origin };
}

/** Where links in this response point: the request's host (`withLinkOrigin`), else the first host.
 * Not for token audiences, sign-in resources or callbacks registered with a store: those name
 * the first host until the sign-in server is host-aware.
 * @param {{PUBLIC_URL:string}} env */
export function linkOrigin(env) {
  const origin = /** @type {{LINK_ORIGIN?:unknown}} */ (env).LINK_ORIGIN;
  return typeof origin === 'string' && origin ? origin : env.PUBLIC_URL;
}

/** @param {string} hostname */
export function isProductionHostname(hostname) {
  const name = hostname.toLowerCase().replace(/\.$/, '');
  return productionHostnames.some((host) => name === host || name.endsWith(`.${host}`));
}

/** Whether this configuration names a production host anywhere: the public URL, an alias, an extra
 * host or the issuer. The test-only switches are refused when it does.
 * @param {{PUBLIC_URL?:string, PUBLIC_URL_ALIASES?:string, HOSTS?:string, OAUTH_ISSUER?:string}} env */
export function namesProductionHost(env) {
  const extra = (env.HOSTS ?? '')
    .split(',')
    .flatMap((entry) => entry.trim().split(/\s+/).slice(1, 2));
  return [
    env.PUBLIC_URL ?? '',
    env.OAUTH_ISSUER ?? '',
    ...(env.PUBLIC_URL_ALIASES ?? '').split(','),
    ...extra,
  ]
    .map((value) => value.trim())
    .filter(Boolean)
    .some((value) => {
      try {
        return isProductionHostname(new URL(value).hostname);
      } catch {
        // Not a URL: refuse rather than guess.
        return true;
      }
    });
}

/** The OAuth resources of a host: MCP, the ChatGPT connection and the app API. */
const resourcePaths = ['/mcp', chatgptMcpPath, '/v1'];

/** @param {Host} host */
export function resourcesOf(host) {
  return resourcePaths.map((path) => `${host.origin}${path}`);
}

/** The hosts that share this host's issuer: the first host and its aliases, or one `HOSTS` entry.
 * @param {HostEnv} env @param {Host} host */
function issuerGroup(env, host) {
  return hostTable(env).filter((other) => other.issuer === host.issuer);
}

/** What a token must carry on this host (docs/cloud/hosts.md, "Sign-in", "paired"): this host's
 * issuer, and an audience of a host with that same issuer. A token issued for the other host, or
 * mixing the two, is refused.
 * @param {HostEnv} env @param {Host} host @param {string} path e.g. /mcp, /mcp/chatgpt, /v1 */
export function tokenCheck(env, host, path) {
  return {
    issuer: host.issuer,
    audience: issuerGroup(env, host).map((one) => `${one.origin}${path}`),
  };
}

/** The `resource` values a sign-in request on this host may not ask for: any that isn't one of
 * this host's (or its aliases'). @param {HostEnv} env @param {Host} host @param {string[]} values */
export function foreignResources(env, host, values) {
  const own = new Set(issuerGroup(env, host).flatMap(resourcesOf));
  return values.filter((value) => !own.has(value));
}

/** Whether an access token this host's sign-in server just issued belongs to this host: its
 * issuer, and audiences of this host only (plus its own userinfo endpoint). A code or refresh
 * token from the other host would otherwise come back with a mixed token.
 * @param {HostEnv} env @param {Host} host @param {{iss?:unknown, aud?:unknown}} payload */
export function tokenFits(env, host, payload) {
  const own = new Set([
    ...issuerGroup(env, host).flatMap(resourcesOf),
    `${host.issuer}/oauth2/userinfo`,
  ]);
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  return (
    payload.iss === host.issuer &&
    audiences.length > 0 &&
    audiences.every((value) => typeof value === 'string' && own.has(value))
  );
}
