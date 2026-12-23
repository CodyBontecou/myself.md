// Sign-in data split by region (docs/cloud/identity-eu-plan.md, option B). The tables that name a
// person live in the people database (EU): `user` (name, email, picture), `account` (provider
// subjects and tokens), `session` (IP address, browser) and `verification` (which can hold an email
// while two sign-in methods are being linked). The sign-in machinery (apps, consents, tokens, keys,
// rate limits) stays in the global database and names people only by id.
//
// The global database enforces foreign keys from tokens and consents to `user` and `session`, and
// relies on their cascades (an account deletion removes its tokens; an ended session detaches
// them). So it keeps an id-only stand-in of every user and session, written alongside the real row:
// the user's name and email are replaced by its id, a session's IP address and browser are dropped.
// Better Auth reads people only from the people database.
import { getAdapter } from 'better-auth/db/adapter';

/** Models stored in the people database. Every other model stays global. */
export const personalModels = /** @type {const} */ (['user', 'account', 'session', 'verification']);
/** Models that also keep an id-only stand-in in the global database. */
const mirrored = new Set(['user', 'session']);

/** The stand-in written to the global database: no name, email, picture, IP address or browser.
 * @param {string} model @param {Record<string, unknown>} data */
export function standIn(model, data) {
  if (model === 'user') {
    const copy = { ...data };
    if ('name' in copy) copy.name = '';
    if ('email' in copy) copy.email = copy.id ?? '';
    if ('image' in copy) copy.image = null;
    return copy;
  }
  const copy = { ...data };
  delete copy.ipAddress;
  delete copy.userAgent;
  return copy;
}

/** @param {string} model */
const isPersonal = (model) => /** @type {readonly string[]} */ (personalModels).includes(model);
/** @param {string} model @param {string[]} ids */
const byIds = (model, ids) => ({ model, where: [{ field: 'id', operator: 'in', value: ids }] });

/** @typedef {{model:string, where?:any[], join?:Record<string, unknown>, [key:string]:any}} Query */

/**
 * A Better Auth database that routes each model to its database.
 * @param {object} people The people database (D1, or node:sqlite in tests).
 * @param {object} global The global database.
 * @returns {(options: import('better-auth').BetterAuthOptions) => any}
 */
export function splitIdentityDatabase(people, global) {
  return (options) => {
    /** @param {object} database */
    const open = (database) => {
      /** @type {Promise<any> | undefined} */
      let adapter;
      return () =>
        (adapter ??= getAdapter({ ...options, database: /** @type {any} */ (database) }));
    };
    const personal = open(people);
    const machinery = open(global);
    /** @param {Query} query */
    const of = (query) => {
      // Better Auth joins with separate queries on the base model's database; a join across the
      // two databases would silently read the wrong one, so refuse it.
      for (const joined of Object.keys(query.join ?? {}))
        if (isPersonal(joined) !== isPersonal(query.model))
          throw new Error(`identity split: ${query.model} cannot join ${joined} across databases`);
      return isPersonal(query.model) ? personal() : machinery();
    };
    /** Ids of the people rows a write targets, read before it runs. @param {Query} query */
    const idsOf = async (query) =>
      /** @type {{id:string}[]} */ (
        await (
          await personal()
        ).findMany({ model: query.model, where: query.where, select: ['id'], limit: 100_000 })
      ).map((row) => row.id);

    const router = {
      id: 'identity-split',
      /** @param {Query & {data: Record<string, unknown>}} query */
      async create(query) {
        const row = await (await of(query)).create(query);
        if (mirrored.has(query.model))
          await (
            await machinery()
          ).create({ model: query.model, data: standIn(query.model, row), forceAllowId: true });
        return row;
      },
      /** @param {Query} query */
      findOne: async (query) => (await of(query)).findOne(query),
      /** @param {Query} query */
      findMany: async (query) => (await of(query)).findMany(query),
      /** @param {Query} query */
      count: async (query) => (await of(query)).count(query),
      /** @param {Query} query */
      incrementOne: async (query) => (await of(query)).incrementOne(query),
      /** @param {Query & {update: Record<string, unknown>}} query */
      async update(query) {
        if (query.model !== 'session') return (await of(query)).update(query);
        const ids = await idsOf(query);
        const row = await (await personal()).update(query);
        if (ids.length)
          await (
            await machinery()
          ).updateMany({ ...byIds('session', ids), update: standIn('session', query.update) });
        return row;
      },
      /** @param {Query & {update: Record<string, unknown>}} query */
      async updateMany(query) {
        if (query.model !== 'session') return (await of(query)).updateMany(query);
        const ids = await idsOf(query);
        const count = await (await personal()).updateMany(query);
        if (ids.length)
          await (
            await machinery()
          ).updateMany({ ...byIds('session', ids), update: standIn('session', query.update) });
        return count;
      },
      /** @param {Query} query */
      async delete(query) {
        if (!mirrored.has(query.model)) return (await of(query)).delete(query);
        const ids = await idsOf(query);
        // The stand-in first: its cascades remove or detach the person's tokens and consents.
        if (ids.length) await (await machinery()).deleteMany(byIds(query.model, ids));
        return (await personal()).delete(query);
      },
      /** Find and delete one row atomically (authorization codes, sign-in state).
       * @param {Query} query */
      async consumeOne(query) {
        const row = await (await of(query)).consumeOne(query);
        if (row && mirrored.has(query.model))
          await (await machinery()).deleteMany(byIds(query.model, [row.id]));
        return row;
      },
      /** @param {Query} query */
      async deleteMany(query) {
        if (!mirrored.has(query.model)) return (await of(query)).deleteMany(query);
        const ids = await idsOf(query);
        if (ids.length) await (await machinery()).deleteMany(byIds(query.model, ids));
        return (await personal()).deleteMany(query);
      },
      /** D1 has no interactive transactions; Better Auth runs the callback as is.
       * @template T @param {(adapter: any) => Promise<T>} callback */
      transaction: (callback) => callback(router),
    };
    return router;
  };
}

/** Rate-limit storage that keeps only a keyed hash of each client's IP address and path, and
 * counts a request in one statement (Better Auth's database storage reads, then writes).
 * @param {object} database D1 or node:sqlite @param {(key: string) => string} hashKey */
export function hashedRateLimitStorage(database, hashKey) {
  const db = /** @type {any} */ (database);
  /** One row or nothing, from D1 or node:sqlite. @param {string} sql @param {unknown[]} params */
  const one = async (sql, params) => {
    const statement = db.prepare(sql);
    return typeof statement.bind === 'function' && typeof statement.first === 'function'
      ? await statement.bind(...params).first()
      : statement.get(...params);
  };
  return {
    /** @param {string} rawKey @param {{window:number, max:number}} rule */
    async consume(rawKey, rule) {
      const now = Date.now();
      const windowMs = rule.window * 1000;
      // A counted request upserts and returns its row; a refused one matches the WHERE of no
      // update, so nothing changes and nothing returns.
      const counted = `INSERT INTO rateLimit (id,key,count,lastRequest) VALUES (?1,?1,1,?2)
        ON CONFLICT(key) DO UPDATE SET
          count = CASE WHEN ?2 - lastRequest >= ?3 THEN 1 ELSE count + 1 END, lastRequest = ?2
        WHERE ?2 - lastRequest >= ?3 OR count < ?4
        RETURNING count`;
      const key = hashKey(rawKey);
      if (await one(counted, [key, now, windowMs, rule.max]))
        return { allowed: true, retryAfter: null };
      const row = await one('SELECT lastRequest FROM rateLimit WHERE key=?1', [key]);
      const last = Number(row?.lastRequest ?? now);
      return { allowed: false, retryAfter: Math.max(1, Math.ceil((last + windowMs - now) / 1000)) };
    },
  };
}
