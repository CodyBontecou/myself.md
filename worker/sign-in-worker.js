// The sign-in Worker (docs/cloud/sign-in-worker.md): the same sign-in server as worker/identity.js,
// deployed as its own Worker with a placement next to the identity databases (WEUR, EEUR), so a
// sign-in step's 3–11 sequential database round trips are local instead of transatlantic. It has
// no route and no workers.dev address: the main Worker reaches it only through its AUTH_SERVICE
// service binding, and it holds only the bindings and secrets sign-in needs (never
// CLOUD_MASTER_KEY or any Cloud store).
import { identityRequest } from './identity.js';
import { hostFor, withLinkOrigin } from '../server/hosts.js';

/** @typedef {{fetch(request: Request): Promise<Response>}} SignInService */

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
const noStore = { 'Cache-Control': 'no-store' };

/**
 * A sign-in request, from the main Worker: through the sign-in Worker when AUTH_SERVICE is bound,
 * else in this Worker as before (staging, local tests). When the binding is there but can't be
 * reached, sign-in fails closed with a 503: it never falls back to running it here, so there is
 * one sign-in server per deployment.
 * @param {Request} request @param {any} env @returns {Promise<Response>}
 */
export async function signInRequest(request, env) {
  const service = /** @type {SignInService|undefined} */ (env.AUTH_SERVICE);
  if (!service) return identityRequest(request, env);
  try {
    return await service.fetch(request);
  } catch {
    return Response.json(
      { error: 'Sign-in is unavailable. Retry shortly.' },
      { status: 503, headers: noStore },
    );
  }
}

export default {
  /** @param {Request} request @param {any} configured */
  async fetch(request, configured) {
    const url = new URL(request.url);
    // RFC 8414 discovery reaches /auth/realms/myselfmd/.well-known/* through the main Worker too.
    const refused = signInGate(url, configured);
    if (refused) return refused;
    if (configured.IDENTITY_ENABLED !== '1')
      return Response.json({ error: 'Not found.' }, { status: 404, headers: noStore });
    // Links follow the host the request came to, as in the main Worker (worker/index.js).
    const host = hostFor(configured, request);
    return identityRequest(request, withLinkOrigin(configured, host.origin));
  },
};
