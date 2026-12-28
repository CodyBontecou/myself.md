// Two hostnames on one Worker (docs/cloud/hosts.md): links follow the host a request came to, the
// first host keeps its own, and hosts without usage analytics record none. A local Worker with the
// production entry point answers as its first host (127.0.0.1) and as `cloud.test`, an extra host
// with the Health.md brand. Also checks that every `https://myself.md` literal is sorted.
// Synthetic data only; nothing leaves this computer.
//
//   npm run verify:hosts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { localTarget } from './isolation/local.js';
import { literalFiles } from './host-literals.js';
import { foreignResources, hostTable, tokenCheck, tokenFits } from '../server/hosts.js';
import { hostClientsSql } from '../server/host-clients.js';
import { cloudAppClientsSql } from '../server/cloud-app-clients.js';
import { brandOf } from '../core/brands.js';
import { chatgptDocumentation } from '../server/chatgpt-tools.js';
import { createEmailSender } from '../server/email.js';
import {
  explorerToolNames,
  healthmdDocumentationTool,
  healthmdWithheldTools,
  hostToolName,
} from '../server/host-tools.js';
import { accountDeletionNoticeFor } from '../core/account-deletion.js';
import { noticeFor } from '../core/parental-notice.js';
import { parseProfile } from '../core/profiles.js';

const started = performance.now();
/** @param {string[]} list */
// oxlint-disable-next-line no-array-sort -- Sorts a fresh copy.
const sorted = (list) => [...list].sort();

// Every file with an `https://myself.md` literal is in host-literals.js, with its count and the
// reason it stays (a new one has to be sorted before it lands).
const found = new Map(
  execFileSync(
    'git',
    ['grep', '-c', '-F', 'https://myself.md', '--', 'core', 'server', 'dashboard', 'worker'],
    {
      encoding: 'utf8',
    },
  )
    .trim()
    .split('\n')
    .map((line) => {
      const at = line.lastIndexOf(':');
      return /** @type {[string, number]} */ ([line.slice(0, at), Number(line.slice(at + 1))]);
    }),
);
// Key order doesn't matter to deepEqual.
assert.deepEqual(
  Object.fromEntries(found),
  Object.fromEntries(Object.entries(literalFiles).map(([file, { count }]) => [file, count])),
  'sort the new https://myself.md literals into scripts/host-literals.js',
);
const literals = [...found.values()].reduce((sum, count) => sum + count, 0);
assert.deepEqual(
  Object.entries(literalFiles)
    .filter(([, literal]) => literal.keep === 'per host')
    .map(([file]) => file),
  [],
  'a literal shown on both hosts follows the host (core/brands.js)',
);

// The paired rule (docs/cloud/hosts.md, "Sign-in"): on host H, only H's issuer and H's resources.
const productionEnv = {
  PUBLIC_URL: 'https://myself.md',
  OAUTH_ISSUER: 'https://myself.md/auth/realms/myselfmd',
  PUBLIC_URL_ALIASES: '',
  HOSTS: 'healthmd https://cloud.healthmd.app',
};
const [myself, health] = hostTable(productionEnv);
assert.ok(myself && health);
assert.deepEqual(tokenCheck(productionEnv, health, '/v1'), {
  issuer: 'https://cloud.healthmd.app/auth/realms/myselfmd',
  audience: ['https://cloud.healthmd.app/v1'],
});
assert.deepEqual(tokenCheck(productionEnv, myself, '/mcp'), {
  issuer: 'https://myself.md/auth/realms/myselfmd',
  audience: ['https://myself.md/mcp'],
});
assert.deepEqual(
  foreignResources(productionEnv, health, [
    'https://cloud.healthmd.app/v1',
    'https://myself.md/v1',
    'https://cloud.healthmd.app/mcp/chatgpt',
  ]),
  ['https://myself.md/v1'],
);
assert.deepEqual(foreignResources(productionEnv, myself, ['https://cloud.healthmd.app/mcp']), [
  'https://cloud.healthmd.app/mcp',
]);
// What the sign-in server issued in the B1 spike: each mixed token is refused on both hosts.
/** @type {Array<[{iss?:string, aud?:string|string[]}, boolean, boolean]>} */
const issued = [
  [{ iss: myself.issuer, aud: 'https://myself.md/v1' }, true, false],
  [
    {
      iss: health.issuer,
      aud: ['https://cloud.healthmd.app/mcp', `${health.issuer}/oauth2/userinfo`],
    },
    false,
    true,
  ],
  [{ iss: myself.issuer, aud: 'https://cloud.healthmd.app/v1' }, false, false],
  [{ iss: health.issuer, aud: 'https://myself.md/v1' }, false, false],
  [
    { iss: health.issuer, aud: ['https://myself.md/mcp', `${health.issuer}/oauth2/userinfo`] },
    false,
    false,
  ],
  [
    { iss: myself.issuer, aud: ['https://myself.md/mcp', `${health.issuer}/oauth2/userinfo`] },
    false,
    false,
  ],
  [{ iss: myself.issuer }, false, false],
];
for (const [payload, fitsMyself, fitsHealth] of issued)
  assert.deepEqual(
    [tokenFits(productionEnv, myself, payload), tokenFits(productionEnv, health, payload)],
    [fitsMyself, fitsHealth],
    JSON.stringify(payload),
  );

// The second host's sign-in rows: the file is the generator's, it runs twice cleanly, and it
// touches only Health.md's app client and the web dashboard.
let begin = performance.now();
const hostSql = readFileSync('worker/migrations/host-cloud-healthmd.sql', 'utf8');
assert.equal(
  hostSql,
  hostClientsSql('https://cloud.healthmd.app'),
  'regenerate worker/migrations/host-cloud-healthmd.sql from server/host-clients.js',
);
const db = new DatabaseSync(':memory:');
db.exec(readFileSync('worker/identity.sql', 'utf8'));
db.exec('PRAGMA foreign_keys = ON');
db.exec(cloudAppClientsSql('https://myself.md'));
db.exec(
  `INSERT INTO "oauthClient" ("id","clientId","name","disabled","skipConsent","enableEndSession","subjectType","scopes","clientCredentialsScopes","redirectUris","postLogoutRedirectUris","tokenEndpointAuthMethod","applicationType","grantTypes","responseTypes","requirePKCE","dpopBoundAccessTokens","createdAt","updatedAt") VALUES ('dashboard','myselfmd-dashboard','myself.md Dashboard',0,1,1,'public','["openid"]','[]','["https://myself.md/dashboard/callback"]','["https://myself.md/"]','none','web','["authorization_code","refresh_token"]','["code"]',1,0,'now','now')`,
);
const before = db.prepare('SELECT clientId, redirectUris FROM oauthClient ORDER BY clientId').all();
db.exec(hostSql);
db.exec(hostSql);
const dashboard = db
  .prepare(
    "SELECT redirectUris, postLogoutRedirectUris FROM oauthClient WHERE clientId='myselfmd-dashboard'",
  )
  .get();
assert.deepEqual(JSON.parse(String(dashboard?.redirectUris)), [
  'https://myself.md/dashboard/callback',
  'https://cloud.healthmd.app/dashboard/callback',
]);
assert.deepEqual(JSON.parse(String(dashboard?.postLogoutRedirectUris)), [
  'https://myself.md/',
  'https://cloud.healthmd.app/dashboard',
]);
assert.deepEqual(
  db
    .prepare('SELECT clientId, redirectUris FROM oauthClient WHERE clientId<>? ORDER BY clientId')
    .all('myselfmd-dashboard'),
  before.filter((row) => row.clientId !== 'myselfmd-dashboard'),
  'no other client changes',
);
assert.deepEqual(
  db
    .prepare(
      "SELECT clientId, resourceId FROM oauthClientResource WHERE resourceId LIKE 'https://cloud.healthmd.app/%' ORDER BY clientId",
    )
    .all()
    .map((row) => `${row.clientId} ${row.resourceId}`),
  [
    'healthmd-phone https://cloud.healthmd.app/v1',
    'myselfmd-dashboard https://cloud.healthmd.app/mcp',
  ],
  'Whereday and screentime.md stay on myself.md',
);
assert.equal(
  Number(
    db
      .prepare(
        "SELECT COUNT(*) n FROM oauthResource WHERE identifier LIKE 'https://cloud.healthmd.app/%'",
      )
      .get()?.n,
  ),
  3,
);
/** @type {Record<string, number>} */
const timings = { sql: performance.now() - begin };

// Brand per host (core/brands.js): myself.md's words stay as they were; Health.md gets its own.
begin = performance.now();
const myselfDocs = chatgptDocumentation('https://myself.md', brandOf('myselfmd'));
for (const text of [
  '# myself.md for ChatGPT',
  'Connect https://myself.md/mcp/chatgpt through OAuth',
  'review https://myself.md/privacy before sharing',
  'For myself.md Cloud (data that',
  'at https://myself.md/cloud.',
  'Terms: https://myself.md/terms. Support: https://myself.md/contact.',
])
  assert.ok(myselfDocs.includes(text), `myself.md's ChatGPT text keeps: ${text}`);
const healthDocs = chatgptDocumentation('https://cloud.healthmd.app', brandOf('healthmd'));
for (const text of [
  '# Health.md for ChatGPT',
  'Connect https://cloud.healthmd.app/mcp/chatgpt through OAuth',
  'review https://healthmd.app/privacy-policy.html before sharing',
  'For Health.md Cloud (data that',
  'Terms: https://healthmd.app/terms-of-service.html. Support: mailto:support@healthmd.app.',
])
  assert.ok(healthDocs.includes(text), `Health.md's ChatGPT text: ${text}`);
assert.ok(
  !/myself\.md\/(privacy|terms|contact|mcp)/.test(healthDocs),
  'no myself.md links for Health.md',
);
for (const name of healthmdWithheldTools)
  assert.ok(!healthDocs.includes(name), `Health.md's ChatGPT text doesn't send anyone to ${name}`);
/** @type {Array<{from:{email:string,name:string}, replyTo:string}>} */
const sent = [];
const binding = {
  /** @param {any} message */
  send: async (message) => {
    sent.push(message);
    return { messageId: 'synthetic' };
  },
};
const mail = { to: 'synthetic@example.test', subject: 'Synthetic', text: 'x', html: '<p>x</p>' };
await createEmailSender({ EMAIL: binding }).send(mail);
await createEmailSender({ EMAIL: binding }, brandOf('healthmd')).send(mail);
assert.deepEqual(
  sent.map((message) => [message.from, message.replyTo]),
  [
    [{ email: 'support@myself.md', name: 'myself.md' }, 'support@myself.md'],
    [{ email: 'support@healthmd.app', name: 'Health.md' }, 'support@healthmd.app'],
  ],
);
timings.brand = performance.now() - begin;

const cloud = 'cloud.test';
const target = await localTarget(false, {
  HOSTS: `healthmd http://${cloud}`,
  // The person whose tools are listed below is an operator, so operator tools are registered too.
  ANALYTICS_OPERATORS: 'https://myself.example/auth/realms/test|synthetic-hosts-tools',
});
const first = new URL(target.origin).host;
/** How the cloud host's sign-in server would sign (local.js `token`). */
const cloudSigner = { origin: `http://${cloud}`, issuer: `http://${cloud}/auth/realms/myselfmd` };
/** @param {string} host */
const signerOf = (host) => (host === cloud ? cloudSigner : undefined);

/** A request to the local Worker as `host`. @param {string} host @param {string} path
 * @param {{method?:string, body?:string, token?:string, headers?:Record<string,string>}} [options] */
function ask(host, path, options = {}) {
  const url = new URL(target.origin);
  return /** @type {Promise<{status:number, headers:import('node:http').IncomingHttpHeaders, value:any}>} */ (
    new Promise((resolve, reject) => {
      const outgoing = request(
        {
          host: url.hostname,
          port: url.port,
          path,
          method: options.method ?? 'GET',
          headers: {
            Host: host,
            ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
            ...options.headers,
          },
        },
        (response) => {
          let text = '';
          response.on('data', (chunk) => {
            text += chunk;
          });
          response.on('end', () => {
            let value = null;
            try {
              value = JSON.parse(text);
            } catch {
              value = text;
            }
            resolve({ status: response.statusCode ?? 0, headers: response.headers, value });
          });
        },
      );
      outgoing.on('error', reject);
      outgoing.end(options.body);
    })
  );
}

try {
  begin = performance.now();
  // The 401 that starts an assistant's sign-in names the request's own host.
  for (const host of [first, cloud]) {
    // oxlint-disable-next-line no-await-in-loop -- two hosts, in order
    const answer = await ask(host, '/mcp');
    assert.equal(answer.status, 401);
    assert.equal(
      answer.headers['www-authenticate'],
      `Bearer resource_metadata="http://${host}/.well-known/oauth-protected-resource/mcp"`,
    );
  }
  timings.unauthorized = performance.now() - begin;

  // A person's manage_url (Apps and storage) stays on the host they used.
  begin = performance.now();
  for (const host of [first, cloud]) {
    // oxlint-disable-next-line no-await-in-loop -- two hosts, in order
    const token = await target.token('synthetic-hosts-person', 'web', signerOf(host));
    // oxlint-disable-next-line no-await-in-loop -- two hosts, in order
    const apps = await ask(host, '/api/cloud/apps', { token });
    assert.equal(apps.status, 200, JSON.stringify(apps.value));
    assert.equal(apps.value.manage_url, `http://${host}/dashboard/apps`);
  }
  // A handoff from the sharing routes (an assistant can't create a family).
  for (const host of [first, cloud]) {
    // oxlint-disable-next-line no-await-in-loop -- two hosts, in order
    const assistant = await target.token('synthetic-hosts-person', 'assistant', signerOf(host));
    // oxlint-disable-next-line no-await-in-loop -- two hosts, in order
    const handoff = await ask(host, '/api/cloud/family', {
      method: 'POST',
      body: JSON.stringify({ name: 'Synthetic' }),
      token: assistant,
    });
    assert.equal(handoff.status, 403, JSON.stringify(handoff.value));
    assert.equal(handoff.value.manage_url, `http://${host}/dashboard/family`);
  }
  timings.links = performance.now() - begin;

  // No usage analytics on the Health.md host; the first host keeps its own.
  begin = performance.now();
  const anonymous = JSON.stringify({ anonymousId: 'f'.repeat(32), events: [] });
  const off = await ask(cloud, '/api/analytics/anonymous', { method: 'POST', body: anonymous });
  assert.deepEqual([off.status, off.value], [200, { enabled: false }]);
  const signedIn = await ask(cloud, '/api/analytics/events', {
    method: 'POST',
    body: '{}',
    token: await target.token('synthetic-hosts-person', 'web', cloudSigner),
  });
  assert.deepEqual([signedIn.status, signedIn.value], [200, { enabled: false }]);
  const on = await ask(first, '/api/analytics/anonymous', { method: 'POST', body: anonymous });
  assert.notDeepEqual(on.value, { enabled: false }, 'the first host still records');
  // Nor its pages and reads (owner, 2026-12-27): the operator report is myself.md's.
  const operatorToken = await target.token('synthetic-hosts-person', 'web', cloudSigner);
  for (const path of [
    '/operator/analytics',
    '/api/analytics/access',
    '/api/analytics/preferences',
    '/api/analytics/report',
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one path at a time
    const gone = await ask(cloud, path, { token: operatorToken });
    assert.equal(gone.status, 404, `${cloud}${path}`);
  }
  const report = await ask(first, '/operator/analytics');
  assert.equal(report.status, 200, 'myself.md keeps its operator report page');
  timings.analytics = performance.now() - begin;

  // Sign-in metadata names the request's host and its issuer.
  begin = performance.now();
  const firstConfig = await ask(first, '/config');
  const firstSigner = { origin: `http://${first}`, issuer: String(firstConfig.value.issuer) };
  for (const signer of [firstSigner, cloudSigner]) {
    const host = new URL(signer.origin).host;
    // oxlint-disable-next-line no-await-in-loop -- in order
    const config = await ask(host, '/config');
    assert.deepEqual(config.value, {
      issuer: signer.issuer,
      clientId: 'myselfmd-phone',
      resource: `${signer.origin}/mcp`,
    });
    // oxlint-disable-next-line no-await-in-loop -- in order
    const dashboardConfig = await ask(host, '/dashboard/config');
    assert.deepEqual(dashboardConfig.value, {
      issuer: signer.issuer,
      clientId: 'myselfmd-dashboard',
      // The Health.md host lists the web providers that work there: none here, no clients set.
      ...(host === cloud ? { providers: [] } : {}),
    });
    // oxlint-disable-next-line no-await-in-loop -- in order
    const metadata = await ask(host, '/.well-known/oauth-protected-resource/mcp');
    assert.equal(metadata.value.resource, `${signer.origin}/mcp`);
    assert.deepEqual(metadata.value.authorization_servers, [signer.issuer]);
  }
  assert.notEqual(firstSigner.issuer, cloudSigner.issuer);

  // Paired: a token works only on the host whose sign-in server issued it. Each kind of token
  // (MCP, ChatGPT, the app API) from one host is refused on the other, and a token mixing one
  // host's issuer with the other's resource is refused on both.
  /** @param {string} host @param {'web'|'chatgpt'|'health_md'} kind @param {string} token */
  const tryOn = (host, kind, token) =>
    kind === 'health_md'
      ? ask(host, '/v1/connections', { method: 'POST', body: '{}', token })
      : ask(host, kind === 'chatgpt' ? '/mcp/chatgpt' : '/mcp', {
          method: 'POST',
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
          token,
        });
  let refused = 0;
  for (const kind of /** @type {const} */ (['web', 'chatgpt', 'health_md']))
    for (const [own, other] of /** @type {const} */ ([
      [firstSigner, cloudSigner],
      [cloudSigner, firstSigner],
    ])) {
      const host = new URL(own.origin).host;
      const person = `synthetic-paired-${kind}`;
      // oxlint-disable-next-line no-await-in-loop -- in order
      const accepted = await tryOn(host, kind, await target.token(person, kind, own));
      assert.notEqual(accepted.status, 401, `${kind} on its own host ${host}`);
      for (const signer of [
        other,
        { origin: other.origin, issuer: own.issuer },
        { origin: own.origin, issuer: other.issuer },
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        const answer = await tryOn(host, kind, await target.token(person, kind, signer));
        assert.equal(answer.status, 401, `${kind} from ${JSON.stringify(signer)} on ${host}`);
        refused += 1;
      }
    }
  timings.paired = performance.now() - begin;

  // The web app and the MCP server say which product they are.
  begin = performance.now();
  for (const [host, brand] of /** @type {const} */ ([
    [first, null],
    [cloud, 'healthmd'],
  ])) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    const page = await ask(host, '/dashboard/apps');
    assert.equal(page.status, 200);
    const policy = String(page.headers['content-security-policy']);
    assert.equal(policy.includes('cloudflareinsights.com'), !brand, `${host}: beacon in CSP`);
    if (brand) {
      assert.match(page.value, /<html lang="en" data-brand="healthmd">/);
      assert.match(page.value, /<title>Health\.md Cloud<\/title>/);
    } else assert.doesNotMatch(page.value, /data-brand/);
    // myself.md's public site shows only on myself.md; on cloud.healthmd.app it goes elsewhere.
    for (const [path, to] of /** @type {const} */ ([
      ['/', '/dashboard'],
      ['/privacy', 'https://healthmd.app/privacy-policy.html'],
      ['/terms', 'https://healthmd.app/terms-of-service.html'],
      ['/pricing', 'https://healthmd.app/'],
      ['/faq', 'https://healthmd.app/'],
      ['/docs/reference', 'https://healthmd.app/'],
      ['/blog', 'https://healthmd.app/'],
      ['/pricing.md', 'https://healthmd.app/'],
      ['/llms.txt', 'https://healthmd.app/'],
    ])) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      const answer = await ask(host, path);
      if (brand) {
        assert.equal(answer.status, 302, `${host}${path}`);
        assert.equal(answer.headers.location, to, `${host}${path}`);
      } else
        assert.ok(
          answer.status === 200 || answer.status === 308,
          `${host}${path}: ${answer.status}`,
        );
    }
    // Health.md-only (owner, 2026-12-26): the Health.md host's web app names no other app and
    // carries none of myself.md's description, structured data or public content.
    if (brand)
      assert.doesNotMatch(
        page.value,
        /Whereday|screentime|Across apps|myself\.md/i,
        `${host}: Health.md-only page`,
      );
    else assert.match(page.value, /myself\.md/, `${host}: myself.md's page is myself.md's`);
    // Icons: Health.md's app icon on cloud.healthmd.app, myself.md's own (unchanged) on myself.md.
    if (brand) {
      assert.ok(page.value.includes('href="/favicon-32.png"'), `${host}: Health.md favicon link`);
      assert.ok(!page.value.includes('/favicon.svg'), `${host}: no myself.md SVG mark`);
    } else assert.ok(page.value.includes('href="/favicon.svg"'), `${host}: myself.md favicon`);
    for (const [path, mine, theirs] of /** @type {const} */ ([
      ['/favicon.ico', 'icons/favicon.ico', 'healthmd-icons/favicon.ico'],
      [
        '/apple-touch-icon.png',
        'icons/apple-touch-icon.png',
        'healthmd-icons/apple-touch-icon.png',
      ],
      ['/dashboard/icon-192.png', 'icons/icon-192.png', 'healthmd-icons/icon-192.png'],
      ['/site.webmanifest', 'icons/site.webmanifest', 'healthmd-icons/site.webmanifest'],
    ])) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      const icon = await ask(host, path);
      assert.equal(icon.status, 200, `${host}${path}`);
      assert.equal(
        Number(icon.headers['content-length']),
        statSync(`dashboard/dist/${brand ? theirs : mine}`).size,
        `${host}${path}: ${brand ? 'Health.md' : 'myself.md'} icon`,
      );
    }
    // The apps' sign-in page (/login, the same web app) carries the host's brand too.
    // oxlint-disable-next-line no-await-in-loop -- in order
    const login = await ask(host, '/login?client_id=healthmd-phone');
    assert.equal(login.status, 200);
    if (brand)
      assert.match(login.value, /<html lang="en" data-brand="healthmd">/, `${host}: /login`);
    else assert.doesNotMatch(login.value, /data-brand/, `${host}: /login`);
    if (brand)
      assert.doesNotMatch(login.value, /Whereday|screentime|myself\.md/i, `${host}: /login`);
    // Load speed on Health.md (scripts/measure-cloud-web.mjs): its own hashed script and
    // stylesheet, cached for a year, and the sign-in config with whether a sign-in cookie came
    // (never its value), so the page asks neither /dashboard/config nor /get-session first.
    // myself.md keeps the shared files, as before.
    const files = [...page.value.matchAll(/(?:src|href)="(\/dashboard\/healthmd\/[^"]+)"/g)].map(
      (match) => String(match[1]),
    );
    const session = /<meta name="cloud-session" content="([^"]+)"/.exec(page.value)?.[1];
    if (brand) {
      assert.equal(files.length, 2, `${host}: Health.md script and stylesheet`);
      assert.doesNotMatch(page.value, /"\/dashboard\/(?:app\.js|style\.css|analytics\.css)"/);
      for (const file of files) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        const asset = await ask(host, file);
        assert.equal(asset.status, 200, `${host}${file}`);
        assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable');
      }
      const hint = JSON.parse(String(session).replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
      assert.equal(hint.clientId, 'myselfmd-dashboard', `${host}: sign-in config in the page`);
      assert.equal(hint.cookie, false, `${host}: no sign-in cookie sent`);
      for (const cookie of [
        '__Secure-better-auth.session_token=fixture.value',
        'other=1; better-auth.session_token=fixture.value',
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        const withCookie = await ask(host, '/dashboard', { headers: { Cookie: cookie } });
        assert.match(withCookie.value, /&quot;cookie&quot;:true/, `${host}: ${cookie}`);
        assert.doesNotMatch(withCookie.value, /fixture\.value/, `${host}: cookie value not echoed`);
      }
      // oxlint-disable-next-line no-await-in-loop -- in order
      const empty = await ask(host, '/dashboard', {
        headers: { Cookie: 'better-auth.session_token=; x=better-auth.session_token=1' },
      });
      assert.match(empty.value, /&quot;cookie&quot;:false/, `${host}: empty or foreign cookie`);
    }
    // Fonts: a week in the browser on Health.md; myself.md keeps no-store.
    // oxlint-disable-next-line no-await-in-loop -- in order
    const font = await ask(host, '/dashboard/geist-semibold.ttf');
    assert.equal(font.status, 200, `${host}: font`);
    assert.equal(
      font.headers['cache-control'],
      brand ? 'public, max-age=604800, stale-while-revalidate=2592000' : 'no-store',
      `${host}: font caching`,
    );
    if (!brand) {
      assert.equal(files.length, 0, `${host}: shared files only`);
      assert.equal(session, undefined, `${host}: no page sign-in config`);
      assert.match(page.value, /src="\/dashboard\/app\.js"/);
      // oxlint-disable-next-line no-await-in-loop -- in order
      const other = await ask(
        host,
        JSON.parse(readFileSync('dashboard/dist/healthmd/manifest.json', 'utf8')).script,
      );
      assert.notEqual(other.status, 200, `${host}: no Health.md files on myself.md`);
    }
    // oxlint-disable-next-line no-await-in-loop -- in order
    const token = await target.token('synthetic-hosts-person', 'assistant', signerOf(host));
    // oxlint-disable-next-line no-await-in-loop -- in order
    const hello = await ask(host, '/mcp', {
      method: 'POST',
      token,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'verify-hosts', version: '1' },
        },
      }),
      headers: { Accept: 'application/json, text/event-stream' },
    });
    const text = typeof hello.value === 'string' ? hello.value : JSON.stringify(hello.value);
    const info = brandOf(brand);
    assert.match(text, new RegExp(`"name":"${info.name.replace('.', '\\.')}"`), text.slice(0, 300));
    assert.ok(text.includes(`"websiteUrl":"${info.site}"`), text.slice(0, 400));
  }
  timings.brandPages = performance.now() - begin;

  // Assistant tools per host (owner, 2026-12-27; server/host-tools.js): myself.md lists every tool;
  // a Health.md host lists the same set without the withheld ones, and a call to one of those
  // fails as for any unknown tool. The ChatGPT connection never had them.
  begin = performance.now();
  /** @param {string} host @param {string} path @param {string} token @param {unknown} message */
  const mcpCall = async (host, path, token, message) => {
    const answer = await ask(host, path, {
      method: 'POST',
      token,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, .../** @type {object} */ (message) }),
      headers: { Accept: 'application/json, text/event-stream' },
    });
    assert.equal(answer.status, 200, `${host}${path}`);
    const text = typeof answer.value === 'string' ? answer.value : JSON.stringify(answer.value);
    return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  };
  /** @type {Record<string, Record<string, string[]>>} */
  const toolsOn = {};
  for (const host of [first, cloud])
    for (const path of ['/mcp', '/mcp/chatgpt']) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      const token = await target.token(
        'synthetic-hosts-tools',
        path === '/mcp' ? 'assistant' : 'chatgpt',
        signerOf(host),
      );
      // oxlint-disable-next-line no-await-in-loop -- in order
      const listed = await mcpCall(host, path, token, { method: 'tools/list' });
      ((toolsOn[host] ??= {})[path] = listed.result.tools.map(
        (/** @type {{name:string}} */ tool) => tool.name,
      )).sort();
      // In the host's words: Health.md names the service, and "open myself.md" stays the app.
      for (const tool of listed.result.tools)
        for (const text of [tool.title, tool.annotations?.title, tool.description])
          if (host === cloud)
            assert.doesNotMatch(
              text ?? '',
              /myself\.md (?:Cloud|cloud|account|data|family|website)\b/,
              `${host}${path}: ${tool.name}`,
            );
      const apps = listed.result.tools.find(
        (/** @type {{name:string}} */ tool) => tool.name === 'get_cloud_apps',
      );
      assert.equal(
        apps.title,
        `Check ${host === cloud ? 'Health.md' : 'myself.md'} Cloud apps and storage`,
      );
      assert.equal(apps.annotations.title, apps.title);
      // Nowhere in what an assistant reads: names, descriptions or input hints.
      if (host === cloud)
        assert.doesNotMatch(JSON.stringify(listed.result.tools), /myselfmd_[a-z]/);
      if (host !== cloud) continue;
      for (const name of [
        ...healthmdWithheldTools,
        ...(path === '/mcp' ? [healthmdDocumentationTool] : []),
        'no_such_tool',
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        const called = await mcpCall(host, path, token, {
          method: 'tools/call',
          params: { name, arguments: {} },
        });
        assert.deepEqual(
          called.error,
          { code: -32602, message: `Tool ${name} not found` },
          `${host}${path}: ${name} is unknown`,
        );
      }
      // Health.md's own policy, and nothing that names the other apps.
      // oxlint-disable-next-line no-await-in-loop -- in order
      const policy = await mcpCall(host, path, token, {
        method: 'tools/call',
        params: { name: 'get_privacy_policy', arguments: {} },
      });
      assert.equal(
        policy.result.structuredContent.url,
        'https://healthmd.app/privacy-policy.html',
        `${host}${path}: Health.md's policy`,
      );
      assert.doesNotMatch(JSON.stringify(policy.result), /myself\.md/);
      assert.doesNotMatch(apps.description, /Whereday|screentime\.md/);
      if (path === '/mcp/chatgpt') {
        // oxlint-disable-next-line no-await-in-loop -- in order
        const help = await mcpCall(host, path, token, {
          method: 'tools/call',
          params: { name: healthmdDocumentationTool, arguments: {} },
        });
        assert.match(help.result.content[0].text, /^# Health\.md for ChatGPT/);
        assert.doesNotMatch(help.result.content[0].text, /myself\.md/);
      }
      // myself.md's assistants may propose where exports go.
      if (path === '/mcp') {
        const profile = {
          schema: 'myself.md.profile.v1',
          name: 'Synthetic',
          selection: { health: ['native:stepCount'], time: [], location: [] },
        };
        for (const exportTo of [
          { destination: 'http', httpUrl: 'https://receiver.example/upload' },
          { destination: 'cloud' },
        ]) {
          // oxlint-disable-next-line no-await-in-loop -- in order
          const created = await mcpCall(
            first,
            path,
            // oxlint-disable-next-line no-await-in-loop -- in order
            await target.token('synthetic-hosts-tools', 'assistant', signerOf(first)),
            {
              method: 'tools/call',
              params: {
                name: 'create_phone_export_profile',
                arguments: { profile: { ...profile, export: exportTo } },
              },
            },
          );
          assert.notEqual(
            created.result.isError,
            true,
            `${first}: ${exportTo.destination} destination allowed`,
          );
        }
      }
    }
  // myself.md's assistants may propose a synced profile's destination (manage_phone_profiles).
  const person = 'synthetic-hosts-profiles';
  /** @param {string} host @param {string} name @param {Record<string, unknown>} args */
  const tool = async (host, name, args) =>
    (
      await mcpCall(host, '/mcp', await target.token(person, 'assistant', signerOf(host)), {
        method: 'tools/call',
        params: { name, arguments: args },
      })
    ).result;
  const phone = await target.token(person, 'web', undefined, 'myselfmd-phone');
  const pairingUrl = String(
    (await tool(first, 'create_phone_pairing', {})).structuredContent.pairingUrl,
  );
  const claimed = await ask(first, '/api/claim', {
    method: 'POST',
    token: phone,
    body: JSON.stringify({ ticket: new URL(pairingUrl).hash.slice(1), name: 'Synthetic phone' }),
  });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.value));
  const deviceId = String(claimed.value.id);
  const synced = Object.assign(
    parseProfile({
      schema: 'myself.md.profile.v1',
      name: 'Synthetic',
      selection: { health: ['native:sleep'], time: [], location: [] },
    }),
    { id: randomBytes(16).toString('hex'), agentAccess: true },
  );
  const polled = await ask(first, `/api/phones/${deviceId}/poll`, {
    method: 'POST',
    token: phone,
    body: JSON.stringify({
      profileSync: { base: null },
      profiles: [synced],
      domains: ['health', 'time', 'location'].map((domain) => ({
        domain,
        enabled: domain === 'health',
        types: domain === 'health' ? ['native:sleep'] : [],
        availableTypes: domain === 'health' ? ['native:sleep'] : [],
        notes: [],
      })),
    }),
  });
  assert.equal(polled.status, 200, JSON.stringify(polled.value));
  const current = JSON.parse(
    (await tool(first, 'manage_phone_profiles', { action: 'list', deviceId })).content[0].text,
  ).state.profiles[0];
  for (const exportTo of [
    { destination: 'http', httpUrl: 'https://receiver.example/upload' },
    { destination: 'cloud' },
    { localFolderId: 'synthetic-folder' },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    const moved = await tool(first, 'manage_phone_profiles', {
      action: 'propose',
      deviceId,
      profileId: current.id,
      profile: { ...current, export: { ...current.export, ...exportTo } },
    });
    assert.notEqual(moved.isError, true, `${first}: ${JSON.stringify(exportTo)}`);
  }
  const renamed = await tool(first, 'manage_phone_profiles', {
    action: 'propose',
    deviceId,
    profileId: current.id,
    profile: { ...current, name: 'Renamed' },
  });
  assert.notEqual(renamed.isError, true, `${first}: other settings can still be proposed`);
  const withheld = new Set(/** @type {readonly string[]} */ (healthmdWithheldTools));
  const firstTools = toolsOn[first]?.['/mcp'] ?? [];
  for (const name of explorerToolNames)
    assert.ok(!firstTools.includes(name), `${first} doesn't offer ${name}`);
  for (const name of withheld) assert.ok(firstTools.includes(name), `${first} keeps ${name}`);
  assert.ok(firstTools.includes('get_product_analytics_report'), `${first}: listed as an operator`);
  // A Health.md host is for its users: an operator is offered exactly what anyone else is.
  for (const path of ['/mcp', '/mcp/chatgpt']) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    const token = await target.token(
      'synthetic-hosts-user',
      path === '/mcp' ? 'assistant' : 'chatgpt',
      cloudSigner,
    );
    // oxlint-disable-next-line no-await-in-loop -- in order
    const listed = await mcpCall(cloud, path, token, { method: 'tools/list' });
    assert.deepEqual(
      toolsOn[cloud]?.[path],
      sorted(listed.result.tools.map((/** @type {{name:string}} */ entry) => entry.name)),
      `${cloud}${path}: an operator's tools are a user's`,
    );
  }
  // What reads Health.md's own data stays, on both connections.
  for (const path of ['/mcp', '/mcp/chatgpt'])
    for (const name of ['get_cloud_apps', 'healthmd_read_shared_data', 'healthmd_daily_series'])
      assert.ok(toolsOn[cloud]?.[path]?.includes(name), `${cloud}${path} keeps ${name}`);
  // The REST query API reads the myself.md app's phones, so only myself.md answers it (here: a phone
  // nobody paired, refused by the tool).
  for (const [host, status] of /** @type {const} */ ([
    [first, 422],
    [cloud, 404],
  ])) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    const asked = await ask(host, '/api/v1/queries', {
      method: 'POST',
      // oxlint-disable-next-line no-await-in-loop -- in order
      token: await target.token(person, 'assistant', signerOf(host)),
      headers: { 'Idempotency-Key': 'synthetic-hosts-query' },
      body: JSON.stringify({
        deviceId: '00000000-0000-4000-8000-000000000000',
        profileId: 'synthetic',
        domain: 'health',
        type: 'sleep',
        start: '2026-12-01T00:00:00Z',
        end: '2026-12-02T00:00:00Z',
      }),
    });
    assert.equal(asked.status, status, `${host}: ${JSON.stringify(asked.value)}`);
  }
  assert.deepEqual(
    toolsOn[cloud]?.['/mcp'],
    sorted(
      [...firstTools, ...explorerToolNames]
        .filter((name) => !withheld.has(name) && name !== healthmdDocumentationTool)
        .map((name) => hostToolName(name, 'healthmd')),
    ),
    `${cloud}: myself.md's tools without the withheld ones, and the explorer's`,
  );
  assert.deepEqual(
    toolsOn[cloud]?.['/mcp/chatgpt'],
    sorted(
      [...(toolsOn[first]?.['/mcp/chatgpt'] ?? []), ...explorerToolNames]
        .filter((name) => !withheld.has(name))
        .map((name) => hostToolName(name, 'healthmd')),
    ),
  );
  // One tool under each host's name, with the same answer; the other host's name is unknown.
  for (const [host, path, kind] of /** @type {const} */ ([
    [first, '/mcp', 'assistant'],
    [cloud, '/mcp', 'assistant'],
    [cloud, '/mcp/chatgpt', 'chatgpt'],
  ])) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    const token = await target.token('synthetic-hosts-names', kind, signerOf(host));
    const [mine, other] = host === cloud ? ['healthmd', 'myselfmd'] : ['myselfmd', 'healthmd'];
    /** @param {string} name @param {object} [args] */
    const run = (name, args = {}) =>
      mcpCall(host, path, token, { method: 'tools/call', params: { name, arguments: args } });
    // oxlint-disable-next-line no-await-in-loop -- in order
    const shared = await run(`${mine}_shared_with_me`);
    assert.ok(
      shared.result && !shared.result.isError,
      `${host}${path}: ${JSON.stringify(shared).slice(0, 300)}`,
    );
    // The input is still checked: an unknown field is refused, never ignored.
    // oxlint-disable-next-line no-await-in-loop -- in order
    const wrong = await run(`${mine}_shared_with_me`, { extra: true });
    assert.ok(wrong.error || wrong.result.isError, `${host}${path}: extra input refused`);
    // oxlint-disable-next-line no-await-in-loop -- in order
    const unknown = await run(`${other}_shared_with_me`);
    assert.equal(unknown.error?.message, `Tool ${other}_shared_with_me not found`);
    // oxlint-disable-next-line no-await-in-loop -- in order
    const guide = path === '/mcp/chatgpt' ? await run('get_public_documentation') : null;
    if (guide) {
      assert.match(guide.result.content[0].text, /healthmd_read_shared_data/);
      assert.doesNotMatch(guide.result.content[0].text, /myselfmd_[a-z]/);
    }
    if (path !== '/mcp') continue;
    // oxlint-disable-next-line no-await-in-loop -- in order
    const deletion = (await run('get_account_deletion')).result.structuredContent;
    assert.equal(deletion.notice, accountDeletionNoticeFor(mine), `${host}: deletion notice`);
  }
  // Account deletion, where those tools send the person, is the host's own page.
  assert.match(
    (await ask(cloud, '/delete-account')).value,
    /<html lang="en" data-brand="healthmd">/,
  );
  assert.doesNotMatch((await ask(cloud, '/delete-account')).value, /myself\.md/);
  assert.doesNotMatch((await ask(first, '/delete-account')).value, /data-brand/);
  timings.tools = performance.now() - begin;

  // The parental notice in each host's words (core/parental-notice.js); a consent names the
  // version of the text its host shows.
  begin = performance.now();
  for (const [host, brand] of /** @type {const} */ ([
    [first, 'myselfmd'],
    [cloud, 'healthmd'],
  ])) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    const web = await target.token(`synthetic-hosts-notice-${brand}`, 'web', signerOf(host));
    // oxlint-disable-next-line no-await-in-loop -- in order
    const notice = await ask(host, '/api/cloud/family/consent-notice', { token: web });
    assert.equal(notice.status, 200, JSON.stringify(notice.value));
    assert.deepEqual(notice.value, noticeFor(brand), `${host}: ${brand}'s notice`);
    const text = JSON.stringify(notice.value);
    if (brand === 'healthmd') {
      assert.doesNotMatch(text, /myself\.md/, `${host}: no myself.md in the notice`);
      // Only Health.md among the apps (owner, 2026-12-27).
      assert.doesNotMatch(text, /whereday|screentime|screen time/i, `${host}: only Health.md`);
      for (const words of [
        'Health.md Cloud is run by Isotech LLC',
        'support@healthmd.app',
        'https://healthmd.app/privacy-policy.html',
      ])
        assert.ok(text.includes(words), `${host}: ${words}`);
    } else {
      assert.match(text, /myself\.md is run by Isotech LLC.*myself\.md\/privacy/);
      assert.ok(text.includes('(Health.md, Whereday, screentime.md)'), `${host}: every app`);
    }
    // oxlint-disable-next-line no-await-in-loop -- in order
    const family = await ask(host, '/api/cloud/family', {
      method: 'POST',
      token: web,
      body: JSON.stringify({ name: 'Synthetic' }),
    });
    assert.equal(family.status, 200, JSON.stringify(family.value));
    // oxlint-disable-next-line no-await-in-loop -- in order
    const other = await ask(host, '/api/cloud/family/consents', {
      method: 'POST',
      token: web,
      body: JSON.stringify({
        child: 'a'.repeat(22),
        purpose: 'collection',
        notice_version: noticeFor(brand === 'healthmd' ? 'myselfmd' : 'healthmd').version,
      }),
    });
    assert.deepEqual(
      [other.status, other.value.notice_version],
      [400, noticeFor(brand).version],
      `${host}: the other host's notice version is refused`,
    );
  }
  timings.notice = performance.now() - begin;
  console.log(`paired: ${refused} cross-host tokens refused`);
} finally {
  await target.close();
}
console.log(
  `hosts passed: links on ${first} and ${cloud}, analytics off on ${cloud}, ${literals} myself.md literals in ${found.size} files sorted (${Math.round(performance.now() - started)} ms; ${Object.entries(
    timings,
  )
    .map(([name, ms]) => `${name} ${Math.round(ms)} ms`)
    .join(', ')})`,
);
