// One error shape for the Cloud API (worker/cloud/error-shape.js, docs/cloud/api-routes.md#errors):
// `{"error": code, "message": text, "retry_after"?: seconds}`, other fields kept. Unit checks of
// the reshaping and of which paths take it; the HTTP suites check real answers.
import assert from 'node:assert/strict';
import { cloudShaped, shapedError, withErrorShape } from '../worker/cloud/error-shape.js';

// A sentence in `error` becomes the message, with a code from the status.
assert.deepEqual(shapedError(405, { error: 'Use POST.' }, null), {
  error: 'method_not_allowed',
  message: 'Use POST.',
});
assert.deepEqual(shapedError(404, { error: 'Nothing is stored.' }, null), {
  error: 'not_found',
  message: 'Nothing is stored.',
});
// A code stays; its message stays, or a default is added; other fields stay.
assert.deepEqual(
  shapedError(403, { error: 'handoff_required', message: 'Needs you.', manage_url: 'u' }, null),
  { error: 'handoff_required', message: 'Needs you.', manage_url: 'u' },
);
assert.deepEqual(shapedError(404, { account: null, error: 'not_found' }, null), {
  account: null,
  error: 'not_found',
  message: 'Not found.',
});
// No body, or not JSON: the status decides.
assert.deepEqual(shapedError(503, null, '5'), {
  error: 'unavailable',
  message: 'Not available right now. Retry later.',
  retry_after: 5,
});
assert.deepEqual(shapedError(429, {}, null), {
  error: 'rate_limited',
  message: 'Too many requests. Retry later.',
});
assert.equal(shapedError(418, { error: 'Odd.' }, null).error, 'invalid_request');
assert.equal(shapedError(502, null, null).error, 'unavailable');
// An HTTP date in Retry-After isn't a number of seconds: left out of the body.
assert.equal(shapedError(503, null, 'Wed, 21 Oct 2015 07:28:00 GMT').retry_after, undefined);

// Which paths: Cloud routes yes, the hosted service's routes and other paths no.
for (const path of [
  '/api/cloud/apps',
  '/api/cloud/delete',
  '/api/cloud/shares/abc',
  '/api/cloud/exports/us/acct/job_1/part-1.zip',
  // The old phone export list and delete are gone; nothing there answers in the old shape.
  '/api/cloud/exports',
  '/api/cloud/exports/123',
])
  assert.equal(cloudShaped(path), true, path);
for (const path of [
  '/api/cloud/status',
  '/api/cloud/uploads',
  '/api/cloud/uploads/0f0f',
  '/api/cloud/credential/renew',
  '/api/account',
  '/v1/ingest',
])
  assert.equal(cloudShaped(path), false, path);

// The boundary: a Cloud error is rewritten with headers kept; success and other paths pass.
{
  const request = new Request('https://cloud.test/api/cloud/delete', { method: 'GET' });
  const answer = await withErrorShape(
    request,
    Response.json(
      { error: 'Use POST.' },
      { status: 405, headers: { 'cache-control': 'no-store' } },
    ),
  );
  assert.equal(answer.status, 405);
  assert.equal(answer.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await answer.json(), { error: 'method_not_allowed', message: 'Use POST.' });
  const busy = await withErrorShape(
    request,
    new Response('busy', { status: 503, headers: { 'retry-after': '3' } }),
  );
  assert.deepEqual(await busy.json(), {
    error: 'unavailable',
    message: 'Not available right now. Retry later.',
    retry_after: 3,
  });
  assert.equal(busy.headers.get('content-type'), 'application/json');
  const ok = Response.json({ fine: true });
  assert.equal(await withErrorShape(request, ok), ok);
  const legacy = Response.json({ error: 'Sentence.' }, { status: 400 });
  assert.equal(
    await withErrorShape(new Request('https://cloud.test/api/cloud/status'), legacy),
    legacy,
  );
}
console.log('error shape: codes, messages, retry_after and paths pass');
