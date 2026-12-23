// Refusals carry the documented status (docs/cloud/sharing-api.md), so an app or page can tell
// "not allowed" from "try again later". Whether access is denied is checked by the other cases.
import assert from 'node:assert/strict';
import { records } from './world.js';

const what = { type: 'some', categories: ['sleep'], metric_ids: [] };

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function refusalCases({ test, people, connections }, { kid }) {
  const { ana, eve } = people;
  test('refusals: a cursor that is not valid answers 400', async () => {
    const answer = await ana.query(null, records('common'), { cursor: 'AAAA.AAAA' });
    assert.equal(answer.status, 400, answer.text);
  });
  // It wakes every account's store. Documented to answer 404 without the operator's secret.
  test('refusals: the store sweep answers 404 to everyone but the operator', async () => {
    const signedIn = await ana.call('/v1/ops/store-sweep', { body: {} });
    const app = await ana.call('/v1/ops/store-sweep', { as: 'health_md', body: {} });
    const answers = await Promise.all(
      [
        null,
        'Sweep ',
        'Sweep undefined',
        'Sweep null',
        'Sweep wrong',
        'sweep',
        `Sweep ${'0'.repeat(64)}`,
        `Bearer ${connections.anaHealth.credential}`,
        `Sweep ${connections.anaHealth.credential}`,
      ].map((authorization) =>
        ana.call('/v1/ops/store-sweep', { authorization, body: { after: null, limit: 1 } }),
      ),
    );
    for (const answer of [signedIn, app, ...answers]) {
      assert.equal(answer.status, 404, answer.text.slice(0, 200));
      assert.deepEqual(answer.value, { error: 'not_found' }, 'nothing about any store');
    }
  });
  test('refusals: a child widening their own sharing answers 403', async () => {
    const answer = await kid.share({ audience: { type: 'family' }, what });
    assert.equal(answer.status, 403, answer.text);
  });
  test('refusals: an invite the contract forbids answers 403', async () => {
    const { accepted } = await eve.invite(kid, { what });
    assert.equal(accepted.status, 403, accepted.text);
    await eve.stopAll();
  });
}
