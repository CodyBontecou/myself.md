// The staging Worker can't reach production, and test purchases can't be accepted on myself.md
// (docs/cloud/staging.md).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { oauthRateLimits, signInBurstRule } from '../server/identity.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  signInRateLimit,
  syntheticLoginAllowed,
  syntheticTester,
  testPurchasesAllowed,
} from '../worker/cloud/test-purchases.js';
import {
  hostFor,
  isProductionHostname,
  linkOrigin,
  namesProductionHost,
  parseHosts,
  productionHostnames,
  withLinkOrigin,
} from '../server/hosts.js';

execFileSync('node', ['scripts/staging.js', 'check'], { stdio: 'inherit' });

// The isolation check refuses a staging route to a production host, a route that isn't one of its
// HOSTS, a HOSTS entry without its route, and a route that isn't a custom domain.
{
  const text = readFileSync('wrangler.staging.jsonc', 'utf8');
  const scratch = mkdtempSync(join(tmpdir(), 'staging-check-'));
  const route = '"routes": [{ "pattern": "staging-cloud.healthmd.app", "custom_domain": true }]';
  const hosts = '"HOSTS": "healthmd https://staging-cloud.healthmd.app"';
  assert.ok(text.includes(route) && text.includes(hosts), 'the staging second host');
  /** @type {Array<[string, string]>} */
  const refused = [
    ['a production route', text.replace(route, route.replace('staging-cloud', 'cloud'))],
    [
      'a production host',
      text
        .replace(route, route.replace('staging-cloud', 'cloud'))
        .replace(hosts, hosts.replace('staging-cloud', 'cloud')),
    ],
    ['a route not in HOSTS', text.replace(hosts, '"HOSTS": ""')],
    ['a host without its route', text.replace(route, '"routes": []')],
    ['a zone route', text.replace('"custom_domain": true', '"zone_name": "healthmd.app"')],
    [
      'myself.md',
      text.replace(route, '"routes": [{ "pattern": "myself.md", "custom_domain": true }]'),
    ],
  ];
  for (const [why, edited] of refused) {
    assert.notEqual(edited, text, why);
    const path = join(scratch, 'wrangler.staging.jsonc');
    writeFileSync(path, edited);
    assert.throws(
      () =>
        execFileSync('node', ['scripts/staging.js', 'check'], {
          env: { ...process.env, STAGING_CONFIG: path },
          stdio: 'ignore',
        }),
      `refused: ${why}`,
    );
  }
  rmSync(scratch, { recursive: true });
}

/** @param {string} path */
function vars(path) {
  return JSON.parse(
    readFileSync(path, 'utf8')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,\s*([}\]])/g, '$1'),
  ).vars;
}
const production = vars('wrangler.jsonc');
assert.equal(production.MODEL_STAND_IN, undefined, 'production config has no stand-in model');
const staging = vars('wrangler.staging.jsonc');
for (const config of [production, staging])
  assert.equal(config.ANTHROPIC_API_KEY, undefined, 'the Claude key is a secret, never config');
/** @param {Record<string,string>} value */
const env = (value) => ({ PUBLIC_URL: '', PUBLIC_URL_ALIASES: '', ...value });

assert.equal(testPurchasesAllowed(env(production)), false);
assert.equal(
  testPurchasesAllowed(env({ ...production, CLOUD_TEST_PURCHASES: '1', ALLOW_HTTP_DEV: '1' })),
  false,
  'never on myself.md, whatever the flags',
);
assert.equal(
  testPurchasesAllowed(
    env({ ...staging, PUBLIC_URL_ALIASES: 'https://myself.md', CLOUD_TEST_PURCHASES: '1' }),
  ),
  false,
  'not when myself.md is an alias',
);
assert.equal(testPurchasesAllowed(env(staging)), true);
assert.equal(testPurchasesAllowed(env({ ...staging, CLOUD_TEST_PURCHASES: '0' })), false);
assert.equal(production.CLOUD_TEST_PURCHASES, undefined, 'production config has no test flag');
const password = { SYNTHETIC_PASSWORD: 'x'.repeat(32) };
assert.equal(syntheticLoginAllowed(env({ ...staging, ...password })), true);
assert.equal(syntheticLoginAllowed(env(staging)), false, 'needs its own password');
assert.equal(
  syntheticLoginAllowed(env({ ...staging, ...password, SYNTHETIC_PASSWORD: 'short' })),
  false,
);
assert.equal(
  syntheticLoginAllowed(env({ ...production, ...password, SYNTHETIC_LOGIN_ENABLED: '1' })),
  false,
  'never on myself.md, whatever the flags',
);
assert.equal(
  syntheticLoginAllowed(env({ ...staging, ...password, PUBLIC_URL_ALIASES: 'https://myself.md' })),
  false,
  'not when myself.md is an alias',
);
assert.equal(
  syntheticLoginAllowed(
    env({ ...staging, ...password, OAUTH_ISSUER: 'https://myself.md/auth/realms/myselfmd' }),
  ),
  false,
  'not with the production issuer',
);
assert.equal(production.SYNTHETIC_LOGIN_ENABLED, undefined, 'production config has no tester flag');
assert.equal(signInRateLimit(env({ ...staging, ...password })), 600, 'raised on staging');
assert.equal(signInRateLimit(env(production)), 60, 'production keeps 60 a minute');
assert.equal(
  signInRateLimit(
    env({ ...production, ...password, SYNTHETIC_LOGIN_ENABLED: '1', SIGN_IN_RATE_LIMIT: '600' }),
  ),
  60,
  'never raised on myself.md, whatever the flags',
);
assert.equal(signInRateLimit(env({ ...staging, ...password, SIGN_IN_RATE_LIMIT: 'x' })), 60);
assert.equal(production.SIGN_IN_RATE_LIMIT, undefined, 'production config has no sign-in limit');
assert.equal(
  production.STORE_SWEEP_ENABLED,
  undefined,
  'production enables the sweep by hand only',
);
assert.deepEqual(oauthRateLimits(60), {}, 'production keeps the OAuth defaults');
assert.deepEqual(oauthRateLimits(undefined), {});
assert.deepEqual(signInBurstRule(60), {}, 'production keeps the sign-in burst default');
assert.deepEqual(signInBurstRule(600), {
  customRules: { '/sign-in/*': { window: 10, max: 30 } },
});
assert.deepEqual(oauthRateLimits(600).rateLimit?.token, { window: 60, max: 200 });
assert.deepEqual(oauthRateLimits(600).rateLimit?.register, { window: 60, max: 50 });
// staging.js applies these on every deploy, so every statement must be safe to repeat.
for (const file of ['worker/directory.sql', 'worker/sharing-directory.sql'])
  for (const statement of readFileSync(file, 'utf8')
    .replace(/^--.*$/gm, '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean))
    assert.match(
      statement,
      /^CREATE (UNIQUE )?(TABLE|INDEX) IF NOT EXISTS /,
      `${file}: ${statement.slice(0, 60)}`,
    );
assert.deepEqual(syntheticTester('synthetic-tester-10-abcdefgh12'), { number: 10, region: 'eu' });
assert.deepEqual(syntheticTester('synthetic-tester-1-abcdefgh12'), { number: 1, region: 'us' });
assert.equal(syntheticTester('synthetic-tester-13-abcdefgh12'), null);
assert.equal(syntheticTester('myselfmd-directory-reviewer-v1'), null);
// The production checks use the list of production hosts (server/hosts.js), not one name.
assert.deepEqual([...productionHostnames], ['myself.md', 'cloud.healthmd.app']);
for (const config of [production, staging])
  assert.deepEqual(
    parseHosts(config.HOSTS, new URL(config.OAUTH_ISSUER).pathname).errors,
    [],
    'HOSTS parses',
  );
assert.equal(namesProductionHost(production), true);
assert.equal(namesProductionHost(staging), false);
for (const hostname of ['myself.md', 'www.myself.md', 'cloud.healthmd.app', 'CLOUD.healthmd.app.'])
  assert.equal(isProductionHostname(hostname), true, hostname);
// The owner-approved second staging host (2026-12-25) is a sibling, not a subdomain.
for (const hostname of ['staging-cloud.healthmd.app', 'healthmd.app', 'notmyself.md'])
  assert.equal(isProductionHostname(hostname), false, hostname);
const cloudHost = { HOSTS: 'healthmd https://cloud.healthmd.app' };
/** @type {Array<[string, Record<string, string>]>} */
const cloudNames = [
  ['an extra host', cloudHost],
  ['an alias', { PUBLIC_URL_ALIASES: 'https://cloud.healthmd.app' }],
  ['the issuer', { OAUTH_ISSUER: 'https://cloud.healthmd.app/auth/realms/myselfmd' }],
  ['a malformed extra host', { HOSTS: 'healthmd cloud.healthmd.app' }],
];
for (const [label, value] of cloudNames) {
  const flags = { CLOUD_TEST_PURCHASES: '1', SYNTHETIC_LOGIN_ENABLED: '1', ...password };
  assert.equal(
    testPurchasesAllowed(env({ ...staging, ...flags, ...value })),
    false,
    `no test purchases with cloud.healthmd.app as ${label}`,
  );
  assert.equal(
    syntheticLoginAllowed(env({ ...staging, ...flags, ...value })),
    false,
    `no synthetic testers with cloud.healthmd.app as ${label}`,
  );
  assert.equal(
    signInRateLimit(env({ ...staging, ...flags, SIGN_IN_RATE_LIMIT: '600', ...value })),
    60,
    `sign-in limit not raised with cloud.healthmd.app as ${label}`,
  );
}
// Every production host has a Cloudflare rule that keeps Web Analytics off it or excludes internal
// traffic (myself.md's zone, and the healthmd.app zone: no analytics at all, owner 2026-12-26).
const exclusions = ['analytics-exclusions.json', 'analytics-exclusions-healthmd.json']
  .map((file) => readFileSync(`deploy/cloudflare/${file}`, 'utf8'))
  .join('\n');
for (const hostname of productionHostnames)
  assert.ok(exclusions.includes(`\\"${hostname}\\"`), `an analytics exclusion covers ${hostname}`);
// Links follow the request's host; an unknown host gets the first one.
const twoHosts = {
  PUBLIC_URL: 'https://myself.md',
  OAUTH_ISSUER: 'https://myself.md/auth/realms/myselfmd',
  PUBLIC_URL_ALIASES: '',
  ...cloudHost,
};
assert.deepEqual(hostFor(twoHosts, 'https://cloud.healthmd.app/v1/connection'), {
  origin: 'https://cloud.healthmd.app',
  issuer: 'https://cloud.healthmd.app/auth/realms/myselfmd',
  brand: 'healthmd',
  analytics: false,
});
assert.equal(hostFor(twoHosts, 'https://myself.md/').analytics, true);
assert.equal(hostFor(twoHosts, 'https://myself.md/mcp').brand, 'myselfmd');
assert.equal(hostFor(twoHosts, 'https://other.example/mcp').origin, 'https://myself.md');
assert.equal(
  linkOrigin(withLinkOrigin(twoHosts, 'https://cloud.healthmd.app')),
  'https://cloud.healthmd.app',
);
assert.equal(linkOrigin(twoHosts), 'https://myself.md');
assert.deepEqual(parseHosts('healthmd https://cloud.healthmd.app/', '/r').errors, [
  'healthmd https://cloud.healthmd.app/',
]);
assert.deepEqual(parseHosts('other https://cloud.healthmd.app', '/r').errors, [
  'other https://cloud.healthmd.app',
]);
console.log('staging isolation, test-purchase and synthetic-tester gates passed');
