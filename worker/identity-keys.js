// The sign-in server's public keys for verifying access tokens, kept per isolate for five minutes
// instead of read from the IDENTITY database on every request (about 90 ms each on staging). Only
// the parsed key list is shared between requests; every fetch belongs to the request that makes
// it. A token signed with a key not in the list refetches once, so key rotation needs no wait.
// Trade-off: a signing key withdrawn from the JWKS stays trusted for up to five minutes in each
// isolate (access tokens live five minutes too). To drop a compromised key at once, redeploy.
import { createLocalJWKSet, jwtVerify } from 'jose';
import { identityJwks } from './identity.js';

const maxAgeMs = 5 * 60_000;
/** @type {{issuer:string, keys:import('jose').JSONWebKeySet, at:number}|null} */
let cached = null;

/** @param {Env} env @returns {Promise<import('jose').JSONWebKeySet>} */
async function fetchKeys(env) {
  const response =
    env.IDENTITY_ENABLED === '1'
      ? await identityJwks(env)
      : await fetch(`${env.OAUTH_ISSUER}/protocol/openid-connect/certs`);
  if (!response.ok) throw new Error(`jwks ${response.status}`);
  return /** @type {import('jose').JSONWebKeySet} */ (await response.json());
}

/** @param {Env} env @param {boolean} fresh */
async function keysFor(env, fresh) {
  if (!fresh && cached?.issuer === env.OAUTH_ISSUER && Date.now() - cached.at < maxAgeMs)
    return cached.keys;
  const keys = await fetchKeys(env);
  cached = { issuer: env.OAUTH_ISSUER, keys, at: Date.now() };
  return keys;
}

/** Verify an access token from the sign-in server.
 * @param {Env} env @param {string} token @param {import('jose').JWTVerifyOptions} options */
export async function verifyAccessToken(env, token, options) {
  try {
    return await jwtVerify(token, createLocalJWKSet(await keysFor(env, false)), options);
  } catch (error) {
    if (/** @type {{code?:string}} */ (error)?.code !== 'ERR_JWKS_NO_MATCHING_KEY') throw error;
    return jwtVerify(token, createLocalJWKSet(await keysFor(env, true)), options);
  }
}
