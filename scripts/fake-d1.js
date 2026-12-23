// A D1 binding over node:sqlite for the Node checks: prepare/bind/first/all/run, sessions and
// batch, shaped like D1's answers. A batch answers a query with its rows and a write with its
// changes. Unlike D1, it isn't one transaction.
/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */

/** @param {DatabaseSync} db */
export function d1Of(db) {
  const d1 = {
    /** @param {string} query */
    prepare(query) {
      const statement = db.prepare(query);
      return {
        /** @param {any[]} values */
        bind: (...values) => ({
          first: async () => /** @type {any} */ (statement.get(...values)) ?? null,
          all: async () => ({ results: /** @type {any[]} */ (statement.all(...values)) }),
          // Shaped like D1's result: { meta: { changes } }.
          run: async () => {
            const result = statement.run(...values);
            return { success: true, meta: { changes: Number(result.changes) } };
          },
          batched: async () =>
            statement.columns().length > 0
              ? { success: true, results: statement.all(...values), meta: { changes: 0 } }
              : {
                  success: true,
                  results: [],
                  meta: { changes: Number(statement.run(...values).changes) },
                },
        }),
      };
    },
    withSession: () => d1,
    /** @param {any[]} statements */
    batch: async (statements) => Promise.all(statements.map((s) => s.batched())),
  };
  return d1;
}
