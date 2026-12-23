// Refusals carry the documented status (docs/cloud/sharing-api.md), so an app or page can tell
// "not allowed" from "try again later". Whether access is denied is checked by the other cases.
import assert from 'node:assert/strict';
import { records } from './world.js';

const what = { type: 'some', categories: ['sleep'], metric_ids: [] };

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function refusalCases({ test, people }, { kid }) {
  const { ana, eve } = people;
  test('refusals: a cursor that is not valid answers 400', async () => {
    const answer = await ana.query(null, records('common'), { cursor: 'AAAA.AAAA' });
    assert.equal(answer.status, 400, answer.text);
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
