// A short-lived, per-isolate cache for two read-only configuration lookups the sign-in server
// repeats on every request: the OAuth resource rows
// (`oauthResource` by identifier: three when the provider seeds its configured resources, then
// one per resource it checks) and the signing keys (`jwks`). The identity database is in western
// Europe, so each lookup is a ~130 ms round trip from a US colo, and an authorize or token
// request made 7–10 of them before this.
//
// What is cached: only the results of those exact SELECTs, matched by their SQL text, for
// CACHE_MS. Everything else, including every security-relevant read (sessions, users, codes,
// refresh tokens, clients, client-resource links, rate limits), goes to the database as before.
// A SQL change in a library upgrade only stops the cache from matching; nothing breaks.
// A write to either table through this binding clears the cache in this isolate. Rows changed
// elsewhere (a release's SQL) are seen within CACHE_MS; both tables change only in releases.
// Only settled results are kept, never a pending promise, so a canceled request can't leave a
// later one waiting (worker/identity.js `identity`).

/** The parts of a D1 binding used here (structural, so plain Node scripts can type-check it).
 * @typedef {{prepare(sql:string):any, batch(statements:any[]):Promise<any>, exec(sql:string):Promise<any>}} Database */

/** How long a cached result is used. */
export const CACHE_MS = 5 * 60 * 1000;

/** The cached SELECTs, as Kysely writes them for Better Auth's adapter. */
const cacheable = [
  /^select "primary"\.\* from \(select \* from "oauthResource" where "oauthResource"\."identifier" = \?( limit \?)?\) as "primary"$/,
  /^select "primary"\.\* from \(select \* from "jwks"( limit \?)?\) as "primary"$/,
];
/** A statement that may change a cached table. */
const touches =
  /\b(?:insert|update|delete|replace|drop|alter)\b[\s\S]*"?(?:oauthResource|jwks)"?\b/i;

/** @type {Map<string, {at:number, value:unknown}>} */
const results = new Map();

/** Forget everything (tests, and any write to a cached table). */
export function clearIdentityConfigCache() {
  results.clear();
}

/** @param {string} sql */
const isCacheable = (sql) => cacheable.some((pattern) => pattern.test(sql.trim()));

/**
 * The identity database binding with the cache in front of the two lookups. Every other method
 * and statement is the binding's own.
 * @template {Database} T @param {T} database @returns {T}
 */
export function withIdentityConfigCache(database) {
  return new Proxy(database, {
    get(target, property) {
      if (property === 'prepare')
        return (/** @type {string} */ sql) => {
          const statement = target.prepare(sql);
          if (touches.test(sql)) return writing(statement);
          return isCacheable(sql) ? cached(statement, sql, []) : statement;
        };
      if (property === 'batch')
        return (/** @type {any[]} */ statements) =>
          // A batch may write; clear after it, whatever it holds.
          target.batch(statements).finally(clearIdentityConfigCache);
      if (property === 'exec')
        return (/** @type {string} */ sql) =>
          target.exec(sql).finally(() => {
            if (touches.test(sql)) clearIdentityConfigCache();
          });
      const value = /** @type {unknown} */ (Reflect.get(target, property, target));
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** A statement that clears the cache once it has run. @param {any} statement */
function writing(statement) {
  return new Proxy(statement, {
    get(target, property) {
      if (property === 'bind')
        return (/** @type {unknown[]} */ ...values) => writing(target.bind(...values));
      const value = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      if (['all', 'first', 'raw', 'run'].includes(String(property)))
        return (/** @type {unknown[]} */ ...args) =>
          value.apply(target, args).finally(clearIdentityConfigCache);
      return value.bind(target);
    },
  });
}

/** @param {any} statement @param {string} sql @param {unknown[]} values */
function cached(statement, sql, values) {
  return new Proxy(statement, {
    get(target, property) {
      if (property === 'bind')
        return (/** @type {unknown[]} */ ...next) => cached(target.bind(...next), sql, next);
      const value = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      if (['all', 'first', 'raw'].includes(String(property)))
        return async (/** @type {unknown[]} */ ...args) => {
          const key = JSON.stringify([sql, values, String(property), args]);
          const hit = results.get(key);
          if (hit && Date.now() - hit.at < CACHE_MS) return structuredClone(hit.value);
          const answer = await value.apply(target, args);
          // An empty answer isn't kept: a row added next (a seed) is read at once.
          const empty =
            answer === null ||
            (Array.isArray(answer) && answer.length === 0) ||
            (typeof answer === 'object' &&
              Array.isArray(/** @type {{results?:unknown}} */ (answer).results) &&
              /** @type {{results:unknown[]}} */ (answer).results.length === 0);
          if (!empty) results.set(key, { at: Date.now(), value: structuredClone(answer) });
          return answer;
        };
      return value.bind(target);
    },
  });
}
