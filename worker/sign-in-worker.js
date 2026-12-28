// The sign-in Worker (docs/cloud/sign-in-worker.md): the same sign-in server as worker/identity.js,
// deployed as its own Worker with a placement next to the identity databases (WEUR, EEUR), so a
// sign-in step's 3–11 sequential database round trips are local instead of transatlantic. It has
// no route and no workers.dev address. The main Worker reaches it only through its AUTH_SERVICE
// service binding (a POST whose body carries the request and, per request, only the secrets it
// needs: identity.js `signInSecrets`; an RPC method would run unplaced, next to the caller). It holds no secret of its own, never
// CLOUD_MASTER_KEY, and only the three sign-in databases.
import { identityRequest } from './identity.js';
import { hostFor, withLinkOrigin } from '../server/hosts.js';
import {
  acceptedSecrets,
  noStore,
  openEnvelope,
  redacted,
  signInGate,
  unavailable,
} from './sign-in-service.js';

export default {
  /** The main Worker's call (sign-in-service.js): the request and its secrets in the body.
   * @param {Request} call @param {any} configured */
  async fetch(call, configured) {
    const opened = await openEnvelope(call);
    if (!opened) return Response.json({ error: 'Not found.' }, { status: 404, headers: noStore });
    const { request } = opened;
    const url = new URL(request.url);
    const refused = signInGate(url, configured);
    if (refused) return refused;
    if (configured.IDENTITY_ENABLED !== '1')
      return Response.json({ error: 'Not found.' }, { status: 404, headers: noStore });
    const secrets = acceptedSecrets(opened.secrets);
    if (!secrets) return unavailable();
    // Links follow the host the request came to, as in the main Worker (worker/index.js).
    const host = hostFor(configured, request);
    try {
      return await identityRequest(
        request,
        withLinkOrigin({ ...configured, ...secrets }, host.origin),
      );
    } catch (error) {
      console.error('sign-in failed', redacted(error, secrets));
      return Response.json(
        { error: 'Sign-in could not finish. Retry shortly.' },
        { status: 500, headers: noStore },
      );
    }
  },
};
