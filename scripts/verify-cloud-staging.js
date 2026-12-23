// The staging Worker can't reach production, and test purchases can't be accepted on myself.md
// (docs/cloud/staging.md).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { oauthRateLimits, signInBurstRule } from '../server/identity.js';
import { readFileSync } from 'node:fs';
import {
  signInRateLimit,
  syntheticLoginAllowed,
  syntheticTester,
  testPurchasesAllowed,
} from '../worker/cloud/test-purchases.js';

execFileSync('node', ['scripts/staging.js', 'check'], { stdio: 'inherit' });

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
console.log('staging isolation, test-purchase and synthetic-tester gates passed');
