// An outside assistant keeps its access only while the person's permission for it still exists
// (docs/cloud/agents.md, "Disconnecting").
import { createHash } from 'node:crypto';
import { decodeJwt } from 'jose';
import { appOfClient } from '../core/cloud-apps.js';

/** Clients of ours that never ask the person for permission. */
const ownClients = new Set(['myselfmd-phone', 'myselfmd-dashboard']);

/** Whether a client is somebody's assistant: not one of myself.md's own or an app that uploads.
 * @param {string} client */
export const isAssistantClient = (client) => !ownClients.has(client) && !appOfClient(client);

/** The client a signed access token was issued to, if it is one. @param {unknown} token */
function issuedTo(token) {
  try {
    return String(decodeJwt(String(token)).azp ?? '');
  } catch {
    return '';
  }
}

/**
 * The token endpoint's answer, or a refusal when the person disconnected the assistant while its
 * code or renewal was running. The auth library writes the new token in a write of its own, so it
 * can land after the disconnect deleted the old ones. A disconnect deletes the permission and the
 * tokens in one transaction: either this sees the permission gone, or that transaction is still to
 * come and deletes the new token too. Sign-in codes still unused need no delete here (they are in
 * the people database, in the EU): redeeming one passes this same check.
 * @param {Env} env @param {Response} response
 * @param {string|null} claimed the client id in the request, which anyone can write: it only decides
 *   when the token can't be found, so that our own sign-ins never depend on how tokens are stored
 */
export async function onlyWithConsent(env, response, claimed) {
  if (response.status !== 200) return response;
  const issued = /** @type {{access_token?:unknown,refresh_token?:unknown}} */ (
    await response.clone().json()
  );
  // Without a token to renew with, access ends within 5 minutes anyway.
  if (typeof issued.refresh_token !== 'string') return response;
  const client = issuedTo(issued.access_token);
  if (client && !isAssistantClient(client)) return response;
  // Stored as the library stores it.
  const stored = createHash('sha256').update(issued.refresh_token).digest('base64url');
  const token = await env.IDENTITY.prepare(
    // The library writes no consent row for a client that skips the question.
    `SELECT userId, clientId, EXISTS(SELECT 1 FROM oauthConsent c
         WHERE c.userId=r.userId AND c.clientId=r.clientId)
       OR EXISTS(SELECT 1 FROM oauthClient k WHERE k.clientId=r.clientId AND k.skipConsent=1) allowed
     FROM oauthRefreshToken r WHERE token=?`,
  )
    .bind(stored)
    .first();
  if (token && (token.allowed || !isAssistantClient(String(token.clientId)))) return response;
  if (!token && claimed && !isAssistantClient(claimed)) return response;
  if (token)
    await env.IDENTITY.batch(
      ['oauthAccessToken', 'oauthRefreshToken'].map((table) =>
        env.IDENTITY.prepare(`DELETE FROM ${table} WHERE userId=? AND clientId=?`).bind(
          token.userId,
          token.clientId,
        ),
      ),
    );
  return Response.json(
    { error: 'invalid_grant', error_description: 'This connection was removed. Connect again.' },
    { status: 400, headers: { 'Cache-Control': 'no-store' } },
  );
}
