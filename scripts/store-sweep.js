// Wake every account's store until no series backfill is pending (worker/cloud/store-sweep.js,
// docs/cloud/series-index.md). Prints counts and timings only. Staging: `node scripts/staging.js
// sweep`. Production is an owner step: STORE_SWEEP_ENABLED=1 and STORE_SWEEP_SECRET on the Worker,
// then `STORE_SWEEP_ORIGIN=https://myself.md STORE_SWEEP_SECRET=… node scripts/store-sweep.js`.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

/** @param {string} origin @param {string} secret @param {{page?:number, rounds?:number, pauseMs?:number}} [options] */
export async function sweepStores(origin, secret, { page = 50, rounds = 30, pauseMs = 5000 } = {}) {
  const started = performance.now();
  /** @param {string|null} after @param {{woken:number, pending:number}} total @returns {Promise<{woken:number, pending:number}>} */
  const pass = async (after, total) => {
    const response = await fetch(`${origin}/v1/ops/store-sweep`, {
      method: 'POST',
      headers: { Authorization: `Sweep ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ after, limit: page }),
    });
    const body = /** @type {{woken:number, pending:number, next:string|null}} */ (
      await response.json()
    );
    assert.equal(response.status, 200, JSON.stringify(body));
    const sum = { woken: total.woken + body.woken, pending: total.pending + body.pending };
    return body.next === null ? sum : pass(body.next, sum);
  };
  /** @param {number} round @returns {Promise<number>} */
  const until = async (round) => {
    const { woken, pending } = await pass(null, { woken: 0, pending: 0 });
    console.log(JSON.stringify({ round, stores: woken, backfilling: pending }));
    if (pending === 0) return round;
    assert.ok(round < rounds, `${pending} stores still backfilling after ${rounds} rounds`);
    await new Promise((done) => setTimeout(done, pauseMs));
    return until(round + 1);
  };
  const finished = await until(1);
  console.log(
    JSON.stringify({ rounds: finished, seconds: Math.round((performance.now() - started) / 1000) }),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const origin = process.env.STORE_SWEEP_ORIGIN;
  const secret = process.env.STORE_SWEEP_SECRET;
  assert.ok(origin && secret, 'set STORE_SWEEP_ORIGIN and STORE_SWEEP_SECRET');
  await sweepStores(origin, secret);
}
