// OAuth clients of the apps that upload to myself.md Cloud (docs/cloud/app-api.md §1). Each may
// only ask for `myselfmd.connect` on the `/v1` resource: a short-lived token that can create a
// connection and nothing else (no refresh token, no MCP, no /api/*).
// worker/migrations/cloud-app-clients.sql is cloudAppClientsSql('https://myself.md');
// scripts/verify-cloud-app-clients.js checks that it stays so.

/** @typedef {{clientId:string,name:string,redirectUri:string}} CloudAppClient */

/** @type {readonly CloudAppClient[]} */
export const cloudAppClients = [
  { clientId: 'healthmd-phone', name: 'Health.md', redirectUri: 'healthmd://myself-md/oauth' },
  { clientId: 'whereday-phone', name: 'Whereday', redirectUri: 'whereday://myself-md/oauth' },
  {
    clientId: 'screentime-phone',
    name: 'screentime.md',
    redirectUri: 'screentimemd://myself-md/oauth',
  },
  // RFC 8252 loopback: the provider ignores the port when matching http://127.0.0.1 redirects.
  { clientId: 'screentime-desktop', name: 'screentime.md', redirectUri: 'http://127.0.0.1/oauth' },
];

export const cloudAppClientIds = new Set(cloudAppClients.map((client) => client.clientId));

/** @param {string} value */
function quote(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

/** Idempotent SQL that registers the app clients for one deployment origin.
 * @param {string} origin e.g. https://myself.md */
export function cloudAppClientsSql(origin) {
  const now = '2026-12-22T00:00:00.000Z';
  return [
    '-- myself.md Cloud app OAuth clients (server/cloud-app-clients.js). Apply to the identity database.',
    // The /v1 resource row: the sign-in server creates it on its first request, but the client links
    // below need it first (D1 enforces foreign keys).
    `INSERT OR IGNORE INTO "oauthResource" ("id","identifier","name","customClaims","dpopBoundAccessTokensRequired","disabled","createdAt","updatedAt","policyVersion") VALUES (${[
      quote('cloud-resource-v1'),
      quote(`${origin}/v1`),
      quote(`${origin}/v1`),
      quote('null'),
      '0',
      '0',
      quote(now),
      quote(now),
      '1',
    ].join(',')});`,
    ...cloudAppClients.flatMap((client) => [
      `INSERT OR IGNORE INTO "oauthClient" ("id","clientId","name","disabled","skipConsent","subjectType","scopes","clientCredentialsScopes","redirectUris","tokenEndpointAuthMethod","applicationType","grantTypes","responseTypes","requirePKCE","dpopBoundAccessTokens","createdAt","updatedAt") VALUES (${[
        quote(`cloud-${client.clientId}`),
        quote(client.clientId),
        quote(client.name),
        '0',
        '1',
        quote('public'),
        quote('["myselfmd.connect"]'),
        quote('[]'),
        quote(JSON.stringify([client.redirectUri])),
        quote('none'),
        quote('native'),
        quote('["authorization_code"]'),
        quote('["code"]'),
        '1',
        '0',
        quote(now),
        quote(now),
      ].join(',')});`,
      `INSERT OR IGNORE INTO "oauthClientResource" ("id","clientId","resourceId","createdAt") VALUES (${[
        quote(`cloud-${client.clientId}-v1`),
        quote(client.clientId),
        quote(`${origin}/v1`),
        quote(now),
      ].join(',')});`,
    ]),
    '',
  ].join('\n');
}
