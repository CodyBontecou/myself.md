// Sign-in rows staging adds for its first host (scripts/staging.js); also used by the local
// rehearsal of staging:e2e (scripts/verify-staging-two-host.js).

/** @param {string} value */
function quote(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

/** The first-party clients production registered before the Cloud work (the phone app and the web
 * dashboard), as verify-identity registers them, for the staging origin.
 * @param {string} origin @returns {string} */
export function firstPartyClientsSql(origin) {
  const now = new Date().toISOString();
  const resource = `${origin}/mcp`;
  /** @type {{clientId:string,name:string,redirect:string,type:string}[]} */
  const clients = [
    { clientId: 'myselfmd-phone', name: 'myself.md', redirect: 'myselfmd://oauth', type: 'native' },
    {
      clientId: 'myselfmd-dashboard',
      name: 'myself.md Dashboard',
      redirect: `${origin}/dashboard/callback`,
      type: 'web',
    },
  ];
  return [
    `INSERT OR IGNORE INTO "oauthResource" ("id","identifier","name","customClaims","dpopBoundAccessTokensRequired","disabled","createdAt","updatedAt","policyVersion") VALUES ('staging-resource-mcp',${quote(resource)},${quote(resource)},'null',0,0,${quote(now)},${quote(now)},1);`,
    ...clients.flatMap((client) => [
      `INSERT OR IGNORE INTO "oauthClient" ("id","clientId","name","disabled","skipConsent","enableEndSession","subjectType","scopes","clientCredentialsScopes","redirectUris","postLogoutRedirectUris","tokenEndpointAuthMethod","applicationType","grantTypes","responseTypes","requirePKCE","dpopBoundAccessTokens","createdAt","updatedAt") VALUES (${[
        quote(`staging-${client.clientId}`),
        quote(client.clientId),
        quote(client.name),
        '0',
        '1',
        '1',
        quote('public'),
        quote('["openid","profile","email","myselfmd","offline_access"]'),
        quote('[]'),
        quote(JSON.stringify([client.redirect])),
        quote(JSON.stringify([`${origin}/dashboard`])),
        quote('none'),
        quote(client.type),
        quote('["authorization_code","refresh_token"]'),
        quote('["code"]'),
        '1',
        '0',
        quote(now),
        quote(now),
      ].join(',')});`,
      `INSERT OR IGNORE INTO "oauthClientResource" ("id","clientId","resourceId","createdAt") VALUES (${quote(`staging-${client.clientId}-mcp`)},${quote(client.clientId)},${quote(resource)},${quote(now)});`,
    ]),
  ].join('\n');
}
