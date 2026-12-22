/** Test purchases: local fixtures, or the synthetic staging Worker. Refused on the production
 * origin whatever the flags say, so a copied staging variable can't grant real access.
 * @param {{PUBLIC_URL:string,PUBLIC_URL_ALIASES:string,ALLOW_HTTP_DEV?:string,CLOUD_TEST_PURCHASES?:string}} env */
export function testPurchasesAllowed(env) {
  const origins = [env.PUBLIC_URL, ...env.PUBLIC_URL_ALIASES.split(',')].filter(Boolean);
  if (origins.some((origin) => new URL(origin).hostname === 'myself.md')) return false;
  return env.ALLOW_HTTP_DEV === '1' || env.CLOUD_TEST_PURCHASES === '1';
}
