// Two hostnames, one sign-in database (docs/cloud/two-host-sign-in.md). Compares the two ways to run
// Better Auth on myself.md and cloud.healthmd.app, in process, on one SQLite database:
//
//   A  one instance per host, each built with its own issuer (what worker/identity.js does today
//      for its single host: it builds the instance on every request);
//   B  one instance whose base URL comes from the request (Better Auth's `allowedHosts`).
//
// It signs a synthetic user in on both hosts, tries the cross-host paths (a code or a refresh
// token taken to the other host, a resource of the other host), and times the parts that change.
// Synthetic data only; nothing leaves this computer. Results: .perf/two-host-sign-in.json.
//
//   node scripts/spike-two-host-sign-in.js
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { betterAuth } from 'better-auth';
import { jwt } from 'better-auth/plugins';
import { createLocalJWKSet, decodeJwt, jwtVerify } from 'jose';
import { createIdentity, identityOptions } from '../server/identity.js';

const myself = 'https://myself.md';
const cloud = 'https://cloud.healthmd.app';
const realm = '/auth/realms/myselfmd';
/** @param {string} origin */
const issuerOf = (origin) => `${origin}${realm}`;
const secret = randomBytes(32).toString('hex');
/** @param {string} origin */
const resourcesOf = (origin) => [`${origin}/mcp`, `${origin}/mcp/chatgpt`, `${origin}/v1`];
/** @param {string} origin @returns {import('../server/identity.js').IdentityConfig} */
const configOf = (origin) => ({
  issuer: issuerOf(origin),
  secret,
  resource: `${origin}/mcp`,
  resources: resourcesOf(origin),
  githubId: `fixture-github-${new URL(origin).hostname}`,
  githubSecret: 'fixture',
  appleId: `fixture.apple.${new URL(origin).hostname}`,
  appleSecret: 'fixture',
  // Many sign-ins from one address in a few seconds; the limits are shared by both hosts.
  rateLimitMax: 60_000,
});

const db = new DatabaseSync(':memory:');
db.exec(readFileSync('worker/identity.sql', 'utf8'));
db.exec('PRAGMA foreign_keys = ON');
const now = new Date().toISOString();
/** @param {string} value */
const quote = (value) => `'${value.replaceAll("'", "''")}'`;
// Resources and the two clients the spike uses, on both hosts (B3 writes the real SQL).
for (const [index, resource] of [...resourcesOf(myself), ...resourcesOf(cloud)].entries())
  db.exec(
    `INSERT INTO "oauthResource" ("id","identifier","name","customClaims","dpopBoundAccessTokensRequired","disabled","createdAt","updatedAt","policyVersion") VALUES ('r${index}',${quote(resource)},${quote(resource)},'null',0,0,${quote(now)},${quote(now)},1);`,
  );
/** @param {string} id @param {string} scopes @param {string[]} redirects @param {string} type @param {string[]} grants @param {string[]} resources */
function client(id, scopes, redirects, type, grants, resources) {
  db.exec(
    `INSERT INTO "oauthClient" ("id","clientId","name","disabled","skipConsent","subjectType","scopes","clientCredentialsScopes","redirectUris","tokenEndpointAuthMethod","applicationType","grantTypes","responseTypes","requirePKCE","dpopBoundAccessTokens","createdAt","updatedAt") VALUES (${quote(id)},${quote(id)},${quote(id)},0,1,'public',${quote(scopes)},'[]',${quote(JSON.stringify(redirects))},'none',${quote(type)},${quote(JSON.stringify(grants))},'["code"]',1,0,${quote(now)},${quote(now)});`,
  );
  for (const resource of resources)
    db.exec(
      `INSERT INTO "oauthClientResource" ("id","clientId","resourceId","createdAt") VALUES (${quote(`${id}-${resource}`)},${quote(id)},${quote(resource)},${quote(now)});`,
    );
}
client(
  'healthmd-phone',
  '["myselfmd.connect"]',
  ['healthmd://myself-md/oauth'],
  'native',
  ['authorization_code'],
  [`${myself}/v1`, `${cloud}/v1`],
);
client(
  'myselfmd-dashboard',
  '["openid","profile","email","myselfmd","offline_access"]',
  [`${myself}/dashboard/callback`, `${cloud}/dashboard/callback`],
  'web',
  ['authorization_code', 'refresh_token'],
  [`${myself}/mcp`, `${cloud}/mcp`],
);

/** @type {Record<string, unknown>} */
const results = {};
/** @param {number[]} values */
const median = (values) => {
  // oxlint-disable-next-line no-array-sort -- The typed copy is owned here; ES2022 types do not include toSorted.
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};
/** @param {number} value */
const round = (value) => Math.round(value * 1000) / 1000;

// ---- Option A: one instance per host ------------------------------------------------------------
const begin = performance.now();
const hostA = createIdentity(db, configOf(myself));
const contextA = await hostA.$context;
const firstBuildMs = performance.now() - begin;
const hostB = createIdentity(db, configOf(cloud));
await hostB.$context;
/** @type {Record<string, ReturnType<typeof createIdentity>>} */
const auths = { [myself]: hostA, [cloud]: hostB };

await contextA.adapter.create({
  model: 'user',
  forceAllowId: true,
  data: {
    id: 'synthetic-two-host',
    name: 'Synthetic',
    email: 'synthetic-two-host@example.test',
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
});
const session = await contextA.internalAdapter.createSession('synthetic-two-host');
assert.ok(session);
// Cookies are host-only in a browser; each host gets its own session row in the shared table.
// The spike sends the same signed cookie to both, which both accept (same secret, same table).
const cookie = `${contextA.authCookies.sessionToken.name}=${encodeURIComponent(
  `${session.token}.${createHmac('sha256', secret).update(session.token).digest('base64')}`,
)}`;

/** @param {string} origin */
async function jwksOf(origin) {
  const auth = /** @type {ReturnType<typeof createIdentity>} */ (auths[origin]);
  return /** @type {import('jose').JSONWebKeySet} */ (
    await (await auth.handler(new Request(`${issuerOf(origin)}/jwks`))).json()
  );
}

/** @param {string} origin @param {Record<string,string>} params */
async function authorize(origin, params) {
  const auth = /** @type {ReturnType<typeof createIdentity>} */ (auths[origin]);
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state: 'synthetic-state',
    ...params,
  });
  const response = await auth.handler(
    new Request(`${issuerOf(origin)}/oauth2/authorize?${query}`, {
      headers: { Accept: 'application/json', Cookie: cookie },
    }),
  );
  const body = /** @type {{url?:string,redirect_uri?:string}} */ (
    await response.json().catch(() => ({}))
  );
  const location = body.url ?? body.redirect_uri ?? response.headers.get('location');
  const url = location ? new URL(location) : null;
  return {
    code: url?.searchParams.get('code') ?? null,
    error: url?.searchParams.get('error') ?? null,
    verifier,
  };
}

/** @param {string} origin @param {Record<string,string>} body */
async function token(origin, body) {
  const auth = /** @type {ReturnType<typeof createIdentity>} */ (auths[origin]);
  const response = await auth.handler(
    new Request(`${issuerOf(origin)}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    }),
  );
  return {
    status: response.status,
    value: /** @type {Record<string,unknown>} */ (await response.json()),
  };
}

/** The Health.md app's sign-in on one host, for one resource.
 * @param {string} at where the code is issued @param {string} resource @param {string} [redeemAt] */
async function phoneSignIn(at, resource, redeemAt = at) {
  const start = await authorize(at, {
    client_id: 'healthmd-phone',
    redirect_uri: 'healthmd://myself-md/oauth',
    scope: 'myselfmd.connect',
    resource,
  });
  if (!start.code) return { status: 0, error: start.error, value: { error: start.error } };
  const issued = await token(redeemAt, {
    grant_type: 'authorization_code',
    client_id: 'healthmd-phone',
    code: start.code,
    code_verifier: start.verifier,
    redirect_uri: 'healthmd://myself-md/oauth',
    resource,
  });
  return { ...issued, error: issued.status === 200 ? null : String(issued.value.error) };
}

// One after the other: on an empty database, two first requests at once each create a key (a race
// that also exists with one host; production and staging already have their key).
const keysA = await jwksOf(myself);
const keysB = await jwksOf(cloud);
assert.deepEqual(keysA, keysB, 'both hosts publish the same signing keys');
const jwks = createLocalJWKSet(keysA);

/** @type {Record<string, number[]>} */
const signInMs = { [myself]: [], [cloud]: [] };
/** @type {Record<string, import('jose').JWTPayload>} */
const payloads = {};
for (const origin of [myself, cloud])
  for (let run = 0; run < 10; run += 1) {
    const started = performance.now();
    // oxlint-disable-next-line no-await-in-loop -- timed one at a time
    const issued = await phoneSignIn(origin, `${origin}/v1`);
    signInMs[origin]?.push(performance.now() - started);
    assert.equal(issued.status, 200, `${origin}: ${JSON.stringify(issued.value)}`);
    // oxlint-disable-next-line no-await-in-loop -- one token at a time
    const { payload } = await jwtVerify(String(issued.value.access_token), jwks, {
      issuer: issuerOf(origin),
      audience: `${origin}/v1`,
    });
    payloads[origin] = payload;
  }
assert.equal(payloads[myself]?.sub, payloads[cloud]?.sub, 'one person, one subject on both hosts');
results.optionA = {
  sameSigningKeys: true,
  sameSubject: payloads[myself]?.sub === payloads[cloud]?.sub,
  issuers: [payloads[myself]?.iss, payloads[cloud]?.iss],
  audiences: [payloads[myself]?.aud, payloads[cloud]?.aud],
  phoneSignInMedianMs: {
    [myself]: round(median(signInMs[myself] ?? [])),
    [cloud]: round(median(signInMs[cloud] ?? [])),
  },
};

// Cross-host paths.
const otherResource = await phoneSignIn(myself, `${cloud}/v1`);
const codeToOtherHost = await phoneSignIn(myself, `${myself}/v1`, cloud);
const codeToOtherHostAndResource = await (async () => {
  const start = await authorize(myself, {
    client_id: 'healthmd-phone',
    redirect_uri: 'healthmd://myself-md/oauth',
    scope: 'myselfmd.connect',
    resource: `${myself}/v1`,
  });
  assert.ok(start.code);
  return token(cloud, {
    grant_type: 'authorization_code',
    client_id: 'healthmd-phone',
    code: start.code,
    code_verifier: start.verifier,
    redirect_uri: 'healthmd://myself-md/oauth',
    resource: `${cloud}/v1`,
  });
})();
/** @param {{status:number,value:Record<string,unknown>}} issued */
const describe = (issued) =>
  issued.status === 200
    ? {
        status: 200,
        iss: decodeJwt(String(issued.value.access_token)).iss,
        aud: decodeJwt(String(issued.value.access_token)).aud,
      }
    : { status: issued.status, error: issued.value.error ?? null };

// The dashboard's refresh token, taken to the other host.
const web = await authorize(myself, {
  client_id: 'myselfmd-dashboard',
  redirect_uri: `${myself}/dashboard/callback`,
  scope: 'openid myselfmd offline_access',
  resource: `${myself}/mcp`,
});
assert.ok(web.code, String(web.error));
const webIssued = await token(myself, {
  grant_type: 'authorization_code',
  client_id: 'myselfmd-dashboard',
  code: web.code,
  code_verifier: web.verifier,
  redirect_uri: `${myself}/dashboard/callback`,
  resource: `${myself}/mcp`,
});
assert.equal(webIssued.status, 200, JSON.stringify(webIssued.value));
const refresh = String(webIssued.value.refresh_token);
const refreshAtOtherHost = await token(cloud, {
  grant_type: 'refresh_token',
  client_id: 'myselfmd-dashboard',
  refresh_token: refresh,
});
const refreshAtOtherHostOwnResource = await token(cloud, {
  grant_type: 'refresh_token',
  client_id: 'myselfmd-dashboard',
  refresh_token: String(
    refreshAtOtherHost.status === 200 ? refreshAtOtherHost.value.refresh_token : refresh,
  ),
  resource: `${cloud}/mcp`,
});
/** Which hosts accept a token, under two verifier rules: any issuer of the set with this host's
 * audience ("set"), or only this host's issuer with this host's audience ("paired").
 * @param {{status:number,value:Record<string,unknown>}} issued */
async function acceptedBy(issued) {
  if (issued.status !== 200) return null;
  const value = String(issued.value.access_token);
  /** @param {string} origin @param {string|string[]} issuer */
  const ok = (origin, issuer) =>
    jwtVerify(value, jwks, { issuer, audience: resourcesOf(origin) }).then(
      () => new URL(origin).host,
      () => null,
    );
  const set = [issuerOf(myself), issuerOf(cloud)];
  return {
    set: (await Promise.all([ok(myself, set), ok(cloud, set)])).filter(Boolean),
    paired: (await Promise.all([ok(myself, issuerOf(myself)), ok(cloud, issuerOf(cloud))])).filter(
      Boolean,
    ),
  };
}
/** @param {{status:number,value:Record<string,unknown>}} issued */
const outcome = async (issued) => ({ ...describe(issued), acceptedBy: await acceptedBy(issued) });
const fromMyself = await phoneSignIn(myself, `${myself}/v1`);
const fromCloud = await phoneSignIn(cloud, `${cloud}/v1`);
results.crossHost = {
  'myself.md, own resource': await outcome(fromMyself),
  'cloud.healthmd.app, own resource': await outcome(fromCloud),
  'myself.md asked for cloud.healthmd.app/v1': await outcome(otherResource),
  'code from myself.md redeemed at cloud.healthmd.app (resource myself.md/v1)':
    await outcome(codeToOtherHost),
  'code from myself.md redeemed at cloud.healthmd.app (resource cloud.healthmd.app/v1)':
    await outcome(codeToOtherHostAndResource),
  'myself.md refresh token at cloud.healthmd.app (no resource)': await outcome(refreshAtOtherHost),
  'myself.md refresh token at cloud.healthmd.app (resource cloud.healthmd.app/mcp)': await outcome(
    refreshAtOtherHostOwnResource,
  ),
};

// ---- Option B: one instance, base URL from the request -----------------------------------------
const base = identityOptions(db, configOf(myself));
const dynamic = betterAuth({
  ...base,
  baseURL: {
    allowedHosts: [new URL(myself).host, new URL(cloud).host],
    protocol: 'https',
  },
  // The JWT issuer must be left unset, or every token names one host.
  plugins: [jwt(), ...(base.plugins ?? []).slice(1)],
});
await dynamic.$context;
const discovery = /** @type {{issuer?:string,authorization_endpoint?:string}} */ (
  await (
    await dynamic.handler(
      new Request(`${issuerOf(cloud)}/.well-known/openid-configuration`, {
        headers: { Host: new URL(cloud).host },
      }),
    )
  )
    .json()
    .catch(() => ({}))
);
const social = await dynamic.handler(
  new Request(`${issuerOf(cloud)}/sign-in/social`, {
    method: 'POST',
    headers: {
      Host: new URL(cloud).host,
      Origin: cloud,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ provider: 'github', callbackURL: `${cloud}/dashboard` }),
  }),
);
const socialBody = /** @type {{url?:string,message?:string}} */ (
  await social.json().catch(() => ({}))
);
const githubRedirect = socialBody.url
  ? new URL(socialBody.url).searchParams.get('redirect_uri')
  : null;
const dynamicPhone = await (async () => {
  const saved = auths[cloud];
  auths[cloud] = /** @type {ReturnType<typeof createIdentity>} */ (
    /** @type {unknown} */ (dynamic)
  );
  try {
    return await phoneSignIn(cloud, `${cloud}/v1`);
  } finally {
    auths[cloud] = /** @type {ReturnType<typeof createIdentity>} */ (saved);
  }
})();
results.optionB = {
  discoveryIssuerOnCloudHost: discovery.issuer ?? null,
  githubSignInOnCloudHost:
    social.status === 200
      ? { status: 200, redirect_uri: githubRedirect }
      : { status: social.status, message: socialBody.message ?? null },
  githubClientIdOnCloudHost: socialBody.url
    ? new URL(socialBody.url).searchParams.get('client_id')
    : null,
  phoneSignInOnCloudHost:
    dynamicPhone.status === 200
      ? describe({ status: 200, value: dynamicPhone.value })
      : dynamicPhone.error,
};

// ---- Timings -----------------------------------------------------------------------------------
// Building an instance: worker/identity.js does this once per request.
/** @param {string} origin */
async function build(origin) {
  const started = performance.now();
  const auth = createIdentity(db, configOf(origin));
  await auth.$context;
  return performance.now() - started;
}
/** @type {number[]} */
const buildMs = [];
for (let run = 0; run < 40; run += 1)
  // oxlint-disable-next-line no-await-in-loop -- timed one at a time
  buildMs.push(await build(run % 2 ? cloud : myself));

// The token check: one issuer (today) against the set of two.
const sample = String(
  (await phoneSignIn(cloud, `${cloud}/v1`)).value.access_token ?? assert.fail('no token'),
);
/** @param {string|string[]} issuer */
async function verifyMs(issuer) {
  const rounds = 4000;
  const started = performance.now();
  for (let run = 0; run < rounds; run += 1)
    // oxlint-disable-next-line no-await-in-loop -- timed one at a time
    await jwtVerify(sample, jwks, { issuer, audience: `${cloud}/v1` });
  return ((performance.now() - started) / rounds) * 1000;
}
await verifyMs(issuerOf(cloud)); // warm up
const oneIssuerUs = await verifyMs(issuerOf(cloud));
const twoIssuersUs = await verifyMs([issuerOf(myself), issuerOf(cloud)]);
const oneAgainUs = await verifyMs(issuerOf(cloud));
results.timings = {
  firstInstanceBuildMs: round(firstBuildMs),
  instanceBuildMedianMs: round(median(buildMs)),
  instanceBuildRuns: buildMs.length,
  tokenCheckOneIssuerUs: round((oneIssuerUs + oneAgainUs) / 2),
  tokenCheckTwoIssuersUs: round(twoIssuersUs),
  node: process.version,
};

mkdirSync('.perf', { recursive: true });
writeFileSync('.perf/two-host-sign-in.json', `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results, null, 2));
