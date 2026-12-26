// The person's one-time permission to send data to a model provider, and its off switch
// (docs/cloud/agents.md). model.js checks it before every request; this is how it is read, given
// and taken back. Only the person can give it, on the website. Their assistant can turn it off.
import { linkOrigin } from '../../server/hosts.js';
import { z } from 'zod';
import { permissionText, permissionVersion } from '../../core/agent-permission.js';
import { existingAccount, storeIn } from './accounts.js';
import { agentsAllowed } from './insights.js';
import { agentEnabled, modelFor, permitted, regionsTaken } from './model.js';
import { viewerOf } from './sharing-routes.js';

const path = '/api/cloud/agent/permission';
const body = z.discriminatedUnion('allow', [
  // What the person was shown, so nobody agrees to a company or words they didn't see.
  z
    .object({ allow: z.literal(true), provider: z.string().nullable(), version: z.string() })
    .strict(),
  z.object({ allow: z.literal(false) }).strict(),
]);

/** @param {unknown} value @param {number} [status] */
const json = (value, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
/** @param {number} status @param {string} error @param {string} message */
const refuse = (status, error, message) => json({ error, message }, status);

/**
 * Whether this account's agent can be used, and what is in the way.
 * @param {Env} env @param {import('./sharing-routes.js').Account|null} me
 * @returns {Promise<{status:'ready'|'needs_permission'|'not_in_region'|'not_available', provider:string|null}>}
 */
export async function agentStatus(env, me) {
  if (!me || !(await agentsAllowed(env, me.accountId)))
    return { status: 'not_available', provider: null };
  if (!regionsTaken(me.region).length) return { status: 'not_in_region', provider: null };
  const model = await modelFor(env, me);
  if (!model) return { status: 'not_available', provider: null };
  const { provider } = model;
  return { status: (await permitted(env, me, provider)) ? 'ready' : 'needs_permission', provider };
}

/** @param {number|null|undefined} at */
const iso = (at) => (at ? new Date(at).toISOString() : null);

/** @param {Env} env @param {import('./sharing-routes.js').Account|null} me */
async function shown(env, me) {
  const { status, provider } = await agentStatus(env, me);
  const given = me
    ? await storeIn(env, me.accountId, me.region).agentPermission(me.accountId)
    : null;
  return {
    allowed: status === 'ready',
    status,
    provider,
    ask_enabled: agentEnabled(env),
    insights_enabled: agentEnabled(env),
    version: permissionVersion(agentEnabled(env)),
    text: permissionText(provider, agentEnabled(env)),
    agreed_at: iso(given?.agreed),
    turned_off_at: iso(given?.ended),
  };
}

/**
 * Answer the permission path for a verified caller. Returns null for other paths.
 * @param {Request} request @param {Env} env @param {import('./sharing-routes.js').Caller} caller
 */
export async function cloudAgentPermissionRequest(request, env, caller) {
  if (new URL(request.url).pathname !== path) return null;
  const me = await existingAccount(env, caller.subject);
  if (request.method === 'GET') return json(await shown(env, me));
  if (request.method !== 'POST') return refuse(405, 'invalid_request', 'Use GET or POST.');
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return refuse(400, 'invalid_request', 'Send allow, and the provider and version shown.');
  const choice = parsed.data;
  if (choice.allow && viewerOf(caller, me?.accountId ?? '').principal !== 'person')
    return json(
      {
        error: 'handoff_required',
        message: 'Only you can turn this on, on the myself.md website.',
        manage_url: `${linkOrigin(env)}/dashboard/agents`,
      },
      403,
    );
  if (!me) return refuse(404, 'not_found', 'Connect an app first.');
  const store = storeIn(env, me.accountId, me.region);
  if (!choice.allow) {
    await store.endAgentPermission(me.accountId, Date.now());
    return json(await shown(env, me));
  }
  const { status, provider } = await agentStatus(env, me);
  if (status === 'not_in_region' || status === 'not_available')
    return refuse(403, status, 'Your agent isn’t available for your account.');
  const version = permissionVersion(agentEnabled(env));
  if (choice.provider !== provider || choice.version !== version)
    return refuse(409, 'changed', 'This text has changed. Read it again before you turn it on.');
  await store.giveAgentPermission(me.accountId, provider ?? '', version, Date.now());
  return json(await shown(env, me));
}

/**
 * @param {Env} env @param {import('@modelcontextprotocol/server').McpServer} mcp
 * @param {string} subject @param {string|null} client the OAuth client
 */
export function registerCloudAgentPermissionTools(env, mcp, subject, client) {
  /** @param {string} name @param {string} title @param {string} description @param {{allow:false}|null} change */
  const tool = (name, title, description, change) =>
    mcp.registerTool(
      name,
      {
        title,
        description,
        inputSchema: z.object({}).strict(),
        annotations: {
          title,
          readOnlyHint: !change,
          // An assistant can’t undo it: only the person can turn it on again.
          destructiveHint: change !== null,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async () => {
        const response = await cloudAgentPermissionRequest(
          new Request(
            `${linkOrigin(env)}${path}`,
            change ? { method: 'POST', body: JSON.stringify(change) } : {},
          ),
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
  // Nothing to allow or turn off until something uses a model.
  if (!agentEnabled(env)) return;
  const uses = 'weekly insights and Ask your data';
  tool(
    'myselfmd_agent_permission',
    `See if ${uses} are on`,
    `Whether the person allowed myself.md to send data to an AI company for their ${uses}, which company, the text they agree to, and when. Only the person can turn it on, on the myself.md website at /dashboard/agents.`,
    null,
  );
  tool(
    'myselfmd_turn_off_agent',
    `Turn off ${uses}`,
    'Take back the person’s permission: nothing more of theirs is sent to the AI company, no new weekly insights are written for them, and what they share is no longer used in new insights for others. Insights already written stay. Ask the person first: only they can turn it on again, on the website. Your own access over MCP doesn’t change.',
    { allow: false },
  );
}
