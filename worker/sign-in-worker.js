// The sign-in Worker (docs/cloud/sign-in-worker.md): the same sign-in server as worker/identity.js,
// deployed as its own Worker with a placement next to the identity databases (WEUR, EEUR), so a
// sign-in step's 3–11 sequential database round trips are local instead of transatlantic. It has
// no route and no workers.dev address. The main Worker reaches it only through its AUTH_SERVICE
// service binding, by RPC (`SignIn.signIn`), and hands it, per request, only the secrets that
// request needs (identity.js `signInSecrets`). It holds no secret of its own, never
// CLOUD_MASTER_KEY, and only the three sign-in databases.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { identityRequest } from './identity.js';
import { hostFor, withLinkOrigin } from '../server/hosts.js';
import { acceptedSecrets, noStore, redacted, signInGate, unavailable } from './sign-in-service.js';

/** The RPC entrypoint the main Worker's AUTH_SERVICE binding names. */
export class SignIn extends WorkerEntrypoint {
  /** @param {Request} request @param {Record<string, string>} handed */
  async signIn(request, handed) {
    const configured = /** @type {any} */ (this.env);
    const url = new URL(request.url);
    const refused = signInGate(url, configured);
    if (refused) return refused;
    if (configured.IDENTITY_ENABLED !== '1')
      return Response.json({ error: 'Not found.' }, { status: 404, headers: noStore });
    const secrets = acceptedSecrets(handed);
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
  }
}

export default {
  /** Nothing reaches sign-in by fetch: only the main Worker's RPC carries its secrets. */
  async fetch() {
    return Response.json({ error: 'Not found.' }, { status: 404, headers: noStore });
  },
};
