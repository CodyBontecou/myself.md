// The person's connected assistants and this month's use of the in-app agent
// (docs/cloud/agents.md). Same routes for the web page and MCP. Only the person, on the web, can
// disconnect an assistant.
import { z } from 'zod';
import { sorted } from '../../core/collections.js';
import { appOfClient } from '../../core/cloud-apps.js';
import { peopleDatabase } from '../identity-people.js';
import { existingAccount, storeIn } from './accounts.js';
import { agentStatus } from './agent-permission.js';
import { monthlyAsks } from './ask.js';
import { agentsAllowed } from './insights.js';
import { askEnabled, regionsTaken } from './model.js';
import { viewerOf } from './sharing-routes.js';

/** myself.md's own clients and the apps that upload aren't assistants. */
const ownClients = new Set(['myselfmd-phone', 'myselfmd-dashboard']);

/** @param {unknown} body @param {number} [status] */
const json = (body, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** The app's own name for itself, chosen when it registered: shown as plain, short text.
 * @param {unknown} name */
function shownName(name) {
  const text = String(name ?? '')
    .replaceAll(/[\p{C}\p{Z}]+/gu, ' ')
    .trim();
  return [...text].slice(0, 60).join('') || 'Unnamed assistant';
}

/** The sign-in user id in a subject. @param {Env} env @param {string} subject */
const userOf = (env, subject) =>
  subject.slice(`${env.ACCOUNT_NAMESPACE || env.OAUTH_ISSUER}|`.length);

/**
 * Take back what the person allowed one assistant: its consent, a sign-in code it hasn't used yet
 * and every token it could renew with. It has to ask again to connect. An access token it already holds is signed and checked
 * without this database, so it works until it expires, at most 5 minutes later.
 * @param {Env} env @param {string} subject @param {string} client
 */
async function disconnect(env, subject, client) {
  const user = userOf(env, subject);
  // Unused codes are in the people database (identity-split.js), so they can't share the batch. The
  // auth library keeps them as JSON beside other values, some of them not JSON.
  const dropCodes = () =>
    peopleDatabase(env)
      .prepare(
        `DELETE FROM verification WHERE CASE WHEN json_valid(value) THEN
           json_extract(value,'$.type')='authorization_code' AND json_extract(value,'$.userId')=?
           AND json_extract(value,'$.query.client_id')=? ELSE 0 END`,
      )
      .bind(user, client)
      .run();
  await dropCodes();
  await env.IDENTITY.batch(
    ['oauthConsent', 'oauthAccessToken', 'oauthRefreshToken'].map((table) =>
      env.IDENTITY.prepare(`DELETE FROM ${table} WHERE userId=? AND clientId=?`).bind(user, client),
    ),
  );
  // One issued on the old consent meanwhile. A code being redeemed at this very moment can still
  // leave tokens: `assistantsOf` lists those too, so it shows and can be disconnected again.
  await dropCodes();
}

/**
 * Assistants the person allowed, or that can still renew their access, latest used first. `last_used` is the last time one connected or
 * renewed its access, which it does every few minutes while in use; single reads aren't recorded.
 * @param {Env} env @param {string} subject
 */
async function assistantsOf(env, subject) {
  const user = userOf(env, subject);
  const { results } = await env.IDENTITY.prepare(
    `SELECT c.clientId, c.name,
       (SELECT MAX(a.updatedAt) FROM oauthConsent a WHERE a.userId=?1 AND a.clientId=c.clientId) allowed,
       (SELECT MAX(r.createdAt) FROM oauthRefreshToken r WHERE r.userId=?1 AND r.clientId=c.clientId) renewed,
       (SELECT MAX(t.createdAt) FROM oauthAccessToken t WHERE t.userId=?1 AND t.clientId=c.clientId) issued
     FROM oauthClient c WHERE COALESCE(c.disabled,0)=0 AND c.clientId IN (
       SELECT clientId FROM oauthConsent WHERE userId=?1
       UNION SELECT clientId FROM oauthRefreshToken WHERE userId=?1 AND revoked IS NULL)`,
  )
    .bind(user)
    .all();
  const assistants = results
    .filter(({ clientId: id }) => !ownClients.has(String(id)) && !appOfClient(String(id)))
    .map((row) => ({
      client_id: String(row.clientId),
      name: shownName(row.name),
      last_used: new Date(
        Math.max(
          ...[row.allowed, row.renewed, row.issued].flatMap((date) =>
            date === null ? [] : new Date(/** @type {string|number} */ (date)).getTime(),
          ),
        ),
      ).toISOString(),
    }));
  return sorted(assistants, (a, b) => (a.last_used < b.last_used ? 1 : -1));
}

/** `DELETE /api/cloud/assistants/:client_id`, for the person only. Answers with the list that is left.
 * @param {Request} request @param {Env} env @param {import('./sharing-routes.js').Caller} caller @param {string} encoded */
async function disconnectRequest(request, env, caller, encoded) {
  if (request.method !== 'DELETE') return json({ error: 'Use DELETE.' }, 405);
  if (viewerOf(caller, '').principal !== 'person')
    return json(
      {
        error: 'handoff_required',
        message: 'Only you can disconnect an assistant, on the myself.md website.',
        manage_url: `${env.PUBLIC_URL}/cloud/agents`,
      },
      403,
    );
  let client = '';
  try {
    client = decodeURIComponent(encoded);
  } catch {
    // Not an id: answered as one that isn't connected.
  }
  // Only what the list shows: never myself.md's own sign-in or an app that uploads.
  const listed = (/** @type {Awaited<ReturnType<typeof assistantsOf>>} */ list) =>
    list.some((assistant) => assistant.client_id === client);
  if (!listed(await assistantsOf(env, caller.subject))) return json({ error: 'not_found' }, 404);
  await disconnect(env, caller.subject, client);
  let left = await assistantsOf(env, caller.subject);
  // It connected or renewed at that very moment: once more, then say what is really left.
  if (listed(left)) {
    await disconnect(env, caller.subject, client);
    left = await assistantsOf(env, caller.subject);
  }
  return json({ assistants: left });
}

/**
 * Route these paths for a verified caller. Returns null for other paths.
 * @param {Request} request @param {Env} env @param {import('./sharing-routes.js').Caller} caller
 */
export async function cloudAssistantsRequest(request, env, caller) {
  const { pathname } = new URL(request.url);
  const one = /^\/api\/cloud\/assistants\/([^/]{1,600})$/.exec(pathname)?.[1];
  if (one !== undefined) return await disconnectRequest(request, env, caller, one);
  if (pathname !== '/api/cloud/assistants' && pathname !== '/api/cloud/agent/use') return null;
  if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
  const me = await existingAccount(env, caller.subject);
  const allowed = me !== null && (await agentsAllowed(env, me.accountId));
  if (pathname === '/api/cloud/assistants') {
    // A child's assistant reads nothing; the child sees their own list on the web.
    const isPerson = viewerOf(caller, me?.accountId ?? '').principal === 'person';
    const listed = isPerson || !me || allowed;
    return json({ assistants: listed ? await assistantsOf(env, caller.subject) : [] });
  }
  const month = new Date().toISOString().slice(0, 7);
  const served = askEnabled(env) && allowed && regionsTaken(me.region).length > 0;
  const { status, provider } = await agentStatus(env, me);
  return json({
    month,
    status,
    ask_enabled: askEnabled(env),
    questions_used: served
      ? await storeIn(env, me.accountId, me.region).asksUsed(me.accountId, month)
      : 0,
    questions_included: served ? monthlyAsks : 0,
    provider,
  });
}

/**
 * @param {Env} env @param {import('@modelcontextprotocol/server').McpServer} mcp
 * @param {string} subject @param {string|null} client the OAuth client
 */
export function registerCloudAssistantTools(env, mcp, subject, client) {
  /** @param {string} name @param {string} path @param {string} title @param {string} description */
  const read = (name, path, title, description) =>
    mcp.registerTool(
      name,
      {
        title,
        description,
        inputSchema: z.object({}).strict(),
        annotations: {
          title,
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async () => {
        const response = await cloudAssistantsRequest(
          new Request(`${env.PUBLIC_URL}${path}`),
          env,
          // Never the web client: an MCP caller is always an agent, whatever it claims.
          { subject, client: client === 'myselfmd-dashboard' ? 'mcp' : (client ?? 'mcp') },
        );
        const text = response ? await response.text() : '{"error":"not_found"}';
        return {
          content: [{ type: /** @type {const} */ ('text'), text }],
          structuredContent: /** @type {Record<string, unknown>} */ (JSON.parse(text)),
          ...(response?.ok ? {} : { isError: true }),
        };
      },
    );
  read(
    'myselfmd_list_assistants',
    '/api/cloud/assistants',
    'List your connected assistants',
    'List the assistants you allowed to read your myself.md data over MCP, with when each last connected or renewed its access. Each assistant chose its own name. Only the person can disconnect one, on the myself.md website at /cloud/agents.',
  );
  // Questions are all it counts, so there is nothing to see until they are offered.
  if (!askEnabled(env)) return;
  read(
    'myselfmd_agent_use',
    '/api/cloud/agent/use',
    'See this month’s “Ask your data” use',
    'How many questions the person asked the agent on the myself.md website this month (UTC), and how many are included. `status` is `ready`, `needs_permission` (the person hasn’t turned it on, see `myselfmd_agent_permission`), `not_in_region` (not offered yet for accounts whose data is stored in the EU) or `not_available`. `provider` is the company whose AI model gets the data to word answers and weekly insights. Your own reads over MCP don’t count.',
  );
}
