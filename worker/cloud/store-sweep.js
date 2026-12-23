// Store sweep (docs/cloud/series-index.md, "Migration"): a store runs its migrations, and starts any
// backfill, only when it wakes. Before reads switch to the series index, every account's store must
// have finished, inactive ones included, so an operator wakes them page by page. Off unless
// STORE_SWEEP_ENABLED=1 and the request carries STORE_SWEEP_SECRET; a 404 otherwise.
import { z } from 'zod';
import { storeIn } from './accounts.js';

/** @param {string} given @param {string} expected */
function same(given, expected) {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  return a.length === b.length && crypto.subtle.timingSafeEqual(a, b);
}

/**
 * POST /v1/ops/store-sweep {after: account id or null, limit ≤ 100}: wakes the next stores in
 * account id order. Returns how many of them still have a backfill to finish (their alarms run it)
 * and the cursor for the next page (null at the end). Account ids only, no data.
 * @param {Request} request @param {Env} env
 */
export async function storeSweep(request, env) {
  const { STORE_SWEEP_ENABLED: enabled, STORE_SWEEP_SECRET: secret } =
    /** @type {{STORE_SWEEP_ENABLED?:string, STORE_SWEEP_SECRET?:string}} */ (env);
  const given = request.headers.get('authorization')?.replace(/^Sweep /, '') ?? '';
  if (enabled !== '1' || !secret || secret.length < 32 || !same(given, secret))
    return Response.json({ error: 'not_found' }, { status: 404 });
  const input = z
    .object({ after: z.string().max(200).nullable(), limit: z.number().int().min(1).max(100) })
    .safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: 'invalid_request' }, { status: 400 });
  const { after, limit } = input.data;
  const rows = await env.DIRECTORY.withSession('first-primary')
    .prepare(
      'SELECT account_id, region FROM cloud_accounts WHERE account_id > ? ORDER BY account_id LIMIT ?',
    )
    .bind(after ?? '', limit)
    .all();
  const accounts = rows.results.map((row) => ({
    accountId: String(row.account_id),
    region: /** @type {'us'|'eu'} */ (row.region === 'eu' ? 'eu' : 'us'),
  }));
  const states = await Promise.all(
    accounts.map(async ({ accountId, region }) =>
      /** @type {{seriesBackfill:()=>Promise<{pending:boolean}>}} */ (
        /** @type {unknown} */ (storeIn(env, accountId, region))
      ).seriesBackfill(),
    ),
  );
  return Response.json({
    woken: accounts.length,
    pending: states.filter((state) => state.pending).length,
    next: accounts.length === limit ? (accounts.at(-1)?.accountId ?? null) : null,
  });
}
