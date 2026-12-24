// One error shape for the Cloud API (docs/cloud/api-routes.md#errors): every non-2xx answer under
// /api/cloud/ is `{"error": code, "message": text, "retry_after"?: seconds, ...details}`. Routes
// that answer a sentence in `error` (`{"error":"Use POST."}`) are reshaped here, at the boundary,
// so each route keeps its own wording. The hosted service's routes (before Cloud) keep their
// shape: shipped phone apps read them.

/** Codes by status, for an answer that has no code of its own. */
const codeByStatus = /** @type {Record<number, string>} */ ({
  400: 'invalid_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  409: 'conflict',
  410: 'gone',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  429: 'rate_limited',
  503: 'unavailable',
});

/** A message for a code answered without one. */
const messageByCode = /** @type {Record<string, string>} */ ({
  invalid_request: 'The request is not valid.',
  unauthorized: 'Sign in again.',
  forbidden: 'Not allowed.',
  not_found: 'Not found.',
  not_allowed: 'Not allowed.',
  method_not_allowed: 'Method not allowed.',
  conflict: 'This changed meanwhile. Read it again and retry.',
  gone: 'This is no longer available.',
  rate_limited: 'Too many requests. Retry later.',
  unavailable: 'Not available right now. Retry later.',
  handoff_required: 'This needs you on the myself.md website.',
});

/** The hosted service's routes under /api/cloud/ (api-routes.md, caller "before Cloud"). */
export const beforeCloudPaths = /** @type {const} */ ([
  '/api/cloud/status',
  '/api/cloud/purchase-account',
  '/api/cloud/subscription',
  '/api/cloud/credential',
  '/api/cloud/credential/renew',
  '/api/cloud/access',
  '/api/cloud/exports',
  '/api/cloud/uploads',
]);

/** Whether a path's errors take the Cloud shape. The export download links
 * (/api/cloud/exports/<region>/<account>/<job>/part-N.zip) are Cloud; /api/cloud/exports/:id
 * (DELETE) and /api/cloud/uploads/:id are the hosted service's. @param {string} pathname */
export function cloudShaped(pathname) {
  if (!pathname.startsWith('/api/cloud/')) return false;
  if (/^\/api\/cloud\/exports\/[^/]+\/[^/]+\/[^/]+\/part-\d+\.zip$/.test(pathname)) return true;
  return !beforeCloudPaths.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

const code = /^[a-z][a-z0-9_]*$/;

/**
 * The shaped body for an error answer: `error` a code, `message` a sentence, `retry_after` from a
 * Retry-After header in seconds; other fields (manage_url, account, …) stay.
 * @param {number} status @param {unknown} body @param {string|null} retryAfter
 * @returns {Record<string, unknown>}
 */
export function shapedError(status, body, retryAfter) {
  const fields =
    body && typeof body === 'object' && !Array.isArray(body)
      ? /** @type {Record<string, unknown>} */ ({ ...body })
      : {};
  const given = typeof fields.error === 'string' ? fields.error.trim() : '';
  const isCode = code.test(given);
  const error = isCode
    ? given
    : (codeByStatus[status] ?? (status >= 500 ? 'unavailable' : 'invalid_request'));
  const message =
    typeof fields.message === 'string' && fields.message.trim()
      ? fields.message
      : !isCode && given
        ? given
        : (messageByCode[error] ?? messageByCode[codeByStatus[status] ?? ''] ?? 'Request failed.');
  const seconds = retryAfter !== null && /^\d+$/.test(retryAfter) ? Number(retryAfter) : null;
  return {
    ...fields,
    error,
    message,
    ...(seconds !== null && fields.retry_after === undefined ? { retry_after: seconds } : {}),
  };
}

/** Reshape an error answer for a Cloud path; anything else passes unchanged.
 * @param {Request} request @param {Response} response @returns {Promise<Response>} */
export async function withErrorShape(request, response) {
  if (response.status < 400 || !cloudShaped(new URL(request.url).pathname)) return response;
  const type = response.headers.get('content-type') ?? '';
  const body = type.includes('json')
    ? await response
        .clone()
        .json()
        .catch(() => null)
    : null;
  const shaped = shapedError(response.status, body, response.headers.get('retry-after'));
  if (body && JSON.stringify(body) === JSON.stringify(shaped)) return response;
  const headers = new Headers(response.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  if (typeof shaped.retry_after === 'number' && !headers.has('retry-after'))
    headers.set('retry-after', String(shaped.retry_after));
  return new Response(JSON.stringify(shaped), { status: response.status, headers });
}
