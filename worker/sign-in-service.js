// Both sides of the sign-in Worker's binding (docs/cloud/sign-in-worker.md): the main Worker's
// signInRequest, and the checks the sign-in Worker (worker/sign-in-worker.js) applies to what it
// is handed. No Workers-only imports, so plain Node tests can load it.
import { identityRequest, signInSecretNames, signInSecrets } from './identity.js';
import { Buffer } from 'node:buffer';
import { hostFor } from '../server/hosts.js';

/** @typedef {{fetch(url: string, init: RequestInit): Promise<Response>}} SignInService */

/** The internal address the binding is called at (it has no route; the host is a label). */
export const signInAddress = 'https://sign-in.internal/';
/** The largest sign-in request body passed on (identity.js reads at most 32 KiB of any). */
const maxBody = 64 * 1024;

/** One sign-in request and its secrets as the body of the binding's call: never a URL or header
 * (those can reach logs), and never logged. @param {Request} request
 * @param {Record<string, string>} secrets */
async function envelope(request, secrets) {
  const bytes =
    request.method === 'GET' || request.method === 'HEAD'
      ? null
      : new Uint8Array(await request.arrayBuffer());
  if (bytes && bytes.byteLength > maxBody) throw new Error('sign-in request too large');
  return JSON.stringify({
    url: request.url,
    method: request.method,
    headers: [...request.headers],
    body: bytes ? Buffer.from(bytes).toString('base64') : null,
    secrets,
  });
}

/** The request and secrets back out of the binding's call, or null when it isn't one.
 * @param {Request} call @returns {Promise<{request: Request, secrets: unknown}|null>} */
export async function openEnvelope(call) {
  if (call.method !== 'POST' || call.url !== signInAddress) return null;
  const text = await call.text();
  if (text.length > maxBody * 2) return null;
  /** @type {any} */
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    typeof value?.url !== 'string' ||
    typeof value.method !== 'string' ||
    !Array.isArray(value.headers) ||
    (value.body !== null && typeof value.body !== 'string')
  )
    return null;
  const request = new Request(value.url, {
    method: value.method,
    headers: value.headers,
    body: value.body === null ? null : Buffer.from(value.body, 'base64'),
  });
  return { request, secrets: value.secrets };
}

export const noStore = { 'Cache-Control': 'no-store' };
export const unavailable = () =>
  Response.json(
    { error: 'Sign-in is unavailable. Retry shortly.' },
    { status: 503, headers: noStore },
  );

/** The answer for a sign-in path the server doesn't serve, or while sign-in is frozen; null when
 * the request may go on. The main Worker and the sign-in Worker apply the same gate.
 * @param {URL} url @param {{IDENTITY_ENABLED?: string}} env @returns {Response|null} */
export function signInGate(url, env) {
  if (
    (!url.pathname.startsWith('/auth/realms/myselfmd/') &&
      !url.pathname.startsWith('/auth/resources/')) ||
    /[%\\;]/.test(url.pathname)
  )
    return Response.json({ error: 'Not found.' }, { status: 404, headers: noStore });
  if (
    env.IDENTITY_ENABLED === 'freeze' &&
    !url.pathname.endsWith('/certs') &&
    !url.pathname.endsWith('/.well-known/openid-configuration')
  )
    return Response.json(
      { error: 'Sign-in migration in progress. Retry shortly.' },
      { status: 503, headers: noStore },
    );
  return null;
}

/** The path under the realm, as identity.js routes it. @param {any} env @param {Request} request */
function realmPath(env, request) {
  const host = hostFor(env, request);
  return new URL(request.url).pathname.slice(new URL(host.issuer).pathname.length);
}

/**
 * A sign-in request, from the main Worker: through the sign-in Worker when AUTH_SERVICE is bound,
 * with only the secrets this request needs, else in this Worker as before (staging, local tests).
 * When the binding is there but fails, or a secret sign-in always needs is missing, sign-in fails
 * closed with a 503: it never falls back to running it here.
 * @param {Request} request @param {any} env @returns {Promise<Response>}
 */
export async function signInRequest(request, env) {
  const service = /** @type {SignInService|undefined} */ (env.AUTH_SERVICE);
  if (!service) return identityRequest(request, env);
  try {
    const secrets = await signInSecrets(env, hostFor(env, request), realmPath(env, request));
    if (!secrets.IDENTITY_SECRET) return unavailable();
    // A POST to the binding's fetch, which (unlike an RPC method) runs where the sign-in Worker is
    // placed; the request and its secrets travel in the body.
    return await service.fetch(signInAddress, {
      method: 'POST',
      // Sign-in answers with redirects (authorize, callbacks): they go back to the browser.
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json' },
      body: await envelope(request, secrets),
    });
  } catch {
    return unavailable();
  }
}

/** `secrets` as handed over: only known sign-in names with string values, IDENTITY_SECRET set.
 * @param {unknown} secrets @returns {Record<string, string>|null} */
export function acceptedSecrets(secrets) {
  if (!secrets || typeof secrets !== 'object') return null;
  const allowed = new Set(/** @type {readonly string[]} */ (signInSecretNames));
  const entries = Object.entries(secrets);
  if (entries.some(([name, value]) => !allowed.has(name) || typeof value !== 'string')) return null;
  const value = /** @type {Record<string, string>} */ (Object.fromEntries(entries));
  return value.IDENTITY_SECRET ? value : null;
}

/** An error message with every handed-over secret value blanked, for the log.
 * @param {unknown} error @param {Record<string, string>} secrets */
export function redacted(error, secrets) {
  let text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  for (const value of Object.values(secrets))
    if (value.length >= 8) text = text.split(value).join('[redacted]');
  return text.slice(0, 500);
}
