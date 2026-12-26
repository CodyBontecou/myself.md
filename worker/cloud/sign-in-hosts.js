// Which host a person last signed in on (docs/cloud/hosts.md, "Brand per host"): emails that go out
// without a request, such as access-ended notices, use that host's brand (lead decision,
// 2026-12-26). One row per sign-in subject in DIRECTORY: the brand and when. Written when the token
// endpoint issues a token for an authorization code, read when an email is written. Neither may
// break sign-in or a sweep: a failure is logged and the brand falls back to the first host's.
import { brandOf } from '../../core/brands.js';
import { hostTable } from '../../server/hosts.js';

/** @param {Env} env @param {string} subject @param {string} brand @param {number} now */
export async function recordSignInHost(env, subject, brand, now) {
  try {
    await env.DIRECTORY.prepare(
      `INSERT INTO sign_in_hosts(subject, brand, at) VALUES(?,?,?)
       ON CONFLICT(subject) DO UPDATE SET brand=excluded.brand, at=excluded.at`,
    )
      .bind(subject, brand, now)
      .run();
  } catch (error) {
    console.error('sign-in host not recorded', String(error).slice(0, 200));
  }
}

/**
 * The brand an email to `subject` goes out under, with the link to that host's apps page.
 * @param {Env} env @param {string} subject
 * @returns {Promise<{brand:import('../../core/brands.js').Brand, origin:string}>}
 */
export async function emailBrandOf(env, subject) {
  /** @type {unknown} */
  let key = null;
  try {
    const row = await env.DIRECTORY.prepare('SELECT brand FROM sign_in_hosts WHERE subject=?')
      .bind(subject)
      .first();
    key = row?.brand ?? null;
  } catch (error) {
    console.error('sign-in host not read', String(error).slice(0, 200));
  }
  const hosts = hostTable(/** @type {any} */ (env));
  const host = hosts.find((one) => one.brand === key) ?? hosts[0];
  return { brand: brandOf(host?.brand), origin: host?.origin ?? String(env.PUBLIC_URL) };
}
