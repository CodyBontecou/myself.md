// Sign-in rows a second host (server/hosts.js `HOSTS`) needs in the shared identity database
// (docs/cloud/hosts.md, "Sign-in"): its resources, the Health.md app's /v1 on it, and the web
// dashboard's callback and /mcp on it. Whereday and screentime.md stay on the first host only.
// worker/migrations/host-cloud-healthmd.sql is hostClientsSql('https://cloud.healthmd.app');
// scripts/verify-hosts.js checks that it stays so and that it runs twice cleanly.
// The release applies it (scripts/beta-release.js `schema`) once production HOSTS lists the host.

import { chatgptMcpPath } from './chatgpt-tools.js';

/** @param {string} value */
function quote(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

/** Idempotent SQL for one extra host. Ids carry the hostname, so they never collide with the
 * first host's rows (cloud-app-clients.sql's `cloud-resource-v1` and friends).
 * @param {string} origin e.g. https://cloud.healthmd.app */
export function hostClientsSql(origin) {
  const now = '2026-12-26T00:00:00.000Z';
  const name = new URL(origin).hostname;
  const resources = /** @type {const} */ ([
    ['mcp', `${origin}/mcp`],
    ['chatgpt', `${origin}${chatgptMcpPath}`],
    ['v1', `${origin}/v1`],
  ]);
  const callback = `${origin}/dashboard/callback`;
  // Where the web app goes after signing out (dashboard/session.js signOut): /dashboard, as on
  // myself.md. Before 2026-12-28 this was `${origin}/`, which the app never sends.
  const signedOut = `${origin}/dashboard`;
  /** Append a value to a JSON array column once. @param {string} column @param {string} value */
  const append = (column, value) =>
    `UPDATE "oauthClient" SET "${column}"=json_insert(COALESCE("${column}",'[]'),'$[#]',${quote(value)}) WHERE "clientId"='myselfmd-dashboard' AND NOT EXISTS (SELECT 1 FROM json_each(COALESCE("${column}",'[]')) WHERE value=${quote(value)});`;
  return [
    `-- Sign-in rows for ${origin} (server/host-clients.js). Apply to the identity database.`,
    ...resources.map(
      ([key, identifier]) =>
        `INSERT OR IGNORE INTO "oauthResource" ("id","identifier","name","customClaims","dpopBoundAccessTokensRequired","disabled","createdAt","updatedAt","policyVersion") VALUES (${[
          quote(`host-${name}-${key}`),
          quote(identifier),
          quote(identifier),
          quote('null'),
          '0',
          '0',
          quote(now),
          quote(now),
          '1',
        ].join(',')});`,
    ),
    // The Health.md app connects on its own host too (same client, same healthmd:// callback).
    `INSERT OR IGNORE INTO "oauthClientResource" ("id","clientId","resourceId","createdAt") SELECT ${[
      quote(`host-${name}-healthmd-phone-v1`),
      quote('healthmd-phone'),
      quote(`${origin}/v1`),
      quote(now),
    ].join(',')} WHERE EXISTS (SELECT 1 FROM "oauthClient" WHERE "clientId"='healthmd-phone');`,
    // The web dashboard signs in on this host and comes back to it.
    append('redirectUris', callback),
    append('postLogoutRedirectUris', signedOut),
    `INSERT OR IGNORE INTO "oauthClientResource" ("id","clientId","resourceId","createdAt") SELECT ${[
      quote(`host-${name}-myselfmd-dashboard-mcp`),
      quote('myselfmd-dashboard'),
      quote(`${origin}/mcp`),
      quote(now),
    ].join(',')} WHERE EXISTS (SELECT 1 FROM "oauthClient" WHERE "clientId"='myselfmd-dashboard');`,
    '',
  ].join('\n');
}
