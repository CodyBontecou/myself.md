/** Test purchases: local fixtures, or the synthetic staging Worker. Refused on the production
 * origin whatever the flags say, so a copied staging variable can't grant real access.
 * @param {{PUBLIC_URL:string,PUBLIC_URL_ALIASES?:string,ALLOW_HTTP_DEV?:string,CLOUD_TEST_PURCHASES?:string}} env */
export function testPurchasesAllowed(env) {
  const origins = [env.PUBLIC_URL, ...(env.PUBLIC_URL_ALIASES ?? '').split(',')].filter(Boolean);
  if (origins.some((origin) => new URL(origin).hostname === 'myself.md')) return false;
  return env.ALLOW_HTTP_DEV === '1' || env.CLOUD_TEST_PURCHASES === '1';
}

/** Synthetic staging testers (docs/cloud/staging.md): usernames tester-1 … tester-12 sign in at
 * /reviewer-login with their own password, created on first sign-in. Only on the synthetic staging
 * Worker: refused on the production origin or issuer whatever the flags say.
 * @param {{PUBLIC_URL?:string,PUBLIC_URL_ALIASES?:string,OAUTH_ISSUER?:string,SYNTHETIC_LOGIN_ENABLED?:string,SYNTHETIC_PASSWORD?:string}} env */
export function syntheticLoginAllowed(env) {
  const origins = [
    env.PUBLIC_URL ?? '',
    env.OAUTH_ISSUER ?? '',
    ...(env.PUBLIC_URL_ALIASES ?? '').split(','),
  ];
  if (origins.filter(Boolean).some((origin) => new URL(origin).hostname === 'myself.md'))
    return false;
  return (
    env.SYNTHETIC_LOGIN_ENABLED === '1' &&
    typeof env.SYNTHETIC_PASSWORD === 'string' &&
    env.SYNTHETIC_PASSWORD.length >= 24
  );
}

/** Sign-in requests per IP per minute. Production keeps Better Auth's 60; the synthetic staging
 * Worker may raise it (SIGN_IN_RATE_LIMIT), because every test session on the dev host shares one
 * IP. Ignored wherever synthetic sign-in is refused, so it can't loosen myself.md.
 * @param {Parameters<typeof syntheticLoginAllowed>[0] & {SIGN_IN_RATE_LIMIT?:string}} env */
export function signInRateLimit(env) {
  const raised = Number(env.SIGN_IN_RATE_LIMIT);
  return syntheticLoginAllowed(env) && Number.isInteger(raised) && raised > 60
    ? Math.min(raised, 1000)
    : 60;
}

/** Testers 1–12; 10–12 hold their data in the EU. */
const syntheticTesterCount = 12;

/** The tester number and fixed region of a synthetic user id (`synthetic-tester-<n>-<random>`),
 * else null. @param {string} userId */
export function syntheticTester(userId) {
  const match = /^synthetic-tester-(\d{1,2})-[A-Za-z0-9_-]{8,}$/.exec(userId);
  const number = match ? Number(match[1]) : 0;
  if (number < 1 || number > syntheticTesterCount) return null;
  return { number, region: /** @type {'us'|'eu'} */ (number >= 10 ? 'eu' : 'us') };
}

/** History days the included plan accepts (core includedHistoryDays). Synthetic staging and local
 * fixtures may widen it with CLOUD_TEST_HISTORY_DAYS so their reserved old test dates keep working;
 * never on myself.md. @param {{PUBLIC_URL:string,PUBLIC_URL_ALIASES?:string,ALLOW_HTTP_DEV?:string,CLOUD_TEST_PURCHASES?:string,CLOUD_TEST_HISTORY_DAYS?:string}} env @param {number} included */
export function historyDays(env, included) {
  const test = Number(env.CLOUD_TEST_HISTORY_DAYS);
  return testPurchasesAllowed(env) && Number.isInteger(test) && test > 0 ? test : included;
}
