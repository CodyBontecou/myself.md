// Insight routes and MCP tool (docs/cloud/agents.md). The web page and outside assistants call the
// same route, so the visibility check on every view is one code path.
import { linkOrigin } from '../../server/hosts.js';
import { z } from 'zod';
import { existingAccount } from './accounts.js';
import { queueInsightRun } from './insights-schedule.js';
import { visibleInsight, visibleInsights } from './insights.js';
import { agentEnabled } from './model.js';
import { people, viewerOf } from './sharing-routes.js';
import { syntheticLoginAllowed } from './test-purchases.js';

const notMedicalAdvice = 'Patterns in your data, not medical advice.';

/** @param {unknown} body @param {number} status */
function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** @typedef {Awaited<ReturnType<typeof visibleInsights>>[number]} Visible */

/** The others whose data these use, by name. @param {Env} env @param {string} account @param {Visible[]} insights */
const namesIn = async (env, account, insights) =>
  (await people(env, account)).describe([...new Set(insights.flatMap(({ others }) => others))]);

/** @param {Visible} insight @param {Awaited<ReturnType<typeof namesIn>>} named */
function listed(insight, named) {
  const others = insight.others.flatMap((owner) => named.get(owner) ?? []);
  const names = others.map((person) => person.name ?? 'Someone');
  return {
    id: insight.id,
    created_at: new Date(insight.created).toISOString(),
    text: insight.text(names),
    apps: insight.apps,
    basis: insight.basis(names),
    people: others,
  };
}

/** `GET /api/cloud/insights/:id`: the list's item and which records it was made from.
 * @param {Request} request @param {Env} env @param {import('./sharing-routes.js').Caller} caller @param {string} id */
async function oneInsight(request, env, caller, id) {
  if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
  const me = await existingAccount(env, caller.subject);
  const insight = me && (await visibleInsight(env, viewerOf(caller, me.accountId), me.region, id));
  if (!insight) return json({ error: 'not_found' }, 404);
  const named = await namesIn(env, me.accountId, [insight]);
  return json({
    ...listed(insight, named),
    sources: insight.cited.flatMap(({ owner, sources }) =>
      sources.map((source) => ({
        person: owner === null ? null : (named.get(owner) ?? null),
        ...source,
      })),
    ),
    note: notMedicalAdvice,
  });
}

/**
 * Route the insight paths for a verified caller. Returns null for other paths.
 * @param {Request} request @param {Env} env @param {import('./sharing-routes.js').Caller} caller
 */
export async function cloudInsightsRequest(request, env, caller) {
  const url = new URL(request.url);
  if (!/^\/api\/cloud\/insights(?:\/|$)/.test(url.pathname)) return null;
  // Deferred: earlier findings don't show either.
  if (!agentEnabled(env))
    return json({ error: 'not_available', message: 'Weekly insights aren’t available yet.' }, 403);
  // The synthetic staging Worker only, never myself.md: queue a run for the caller's own account.
  if (url.pathname === '/api/cloud/insights/run' && syntheticLoginAllowed(env)) {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    const account = await existingAccount(env, caller.subject);
    if (!account) return json({ error: 'not_found' }, 404);
    const queued = await queueInsightRun(env, account.accountId);
    return json({ queued }, queued ? 202 : 503);
  }
  const id = /^\/api\/cloud\/insights\/(ins_[A-Za-z0-9-]{1,60})$/.exec(url.pathname)?.[1];
  if (id) return await oneInsight(request, env, caller, id);
  if (url.pathname !== '/api/cloud/insights') return null;
  if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
  const limit = z.coerce
    .number()
    .int()
    .min(1)
    .max(50)
    .safeParse(url.searchParams.get('limit') ?? 20);
  if (!limit.success) return json({ error: 'invalid_request', message: 'limit is 1 to 50.' }, 400);
  const me = await existingAccount(env, caller.subject);
  if (!me) return json({ insights: [], note: notMedicalAdvice });
  const insights = await visibleInsights(
    env,
    viewerOf(caller, me.accountId),
    me.region,
    limit.data,
  );
  const named = await namesIn(env, me.accountId, insights);
  return json({
    insights: insights.map((insight) => listed(insight, named)),
    note: notMedicalAdvice,
  });
}

/** @param {string} title */
const readOnly = (title) => ({
  title,
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

/**
 * @param {Env} env @param {import('@modelcontextprotocol/server').McpServer} mcp
 * @param {string} subject @param {string|null} client the OAuth client
 */
export function registerCloudInsightTools(env, mcp, subject, client) {
  if (!agentEnabled(env)) return;
  /** @param {string} path */
  const get = async (path) => {
    const response = await cloudInsightsRequest(
      new Request(`${linkOrigin(env)}/api/cloud/insights${path}`),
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
  };
  const listTitle = 'Read your weekly myself.md insights';
  mcp.registerTool(
    'myselfmd_list_insights',
    {
      title: listTitle,
      description:
        'List the weekly insights myself.md wrote for you, newest first: patterns across your Health.md, Whereday and screentime.md data and what people share with you, with what each is based on. An insight disappears when a record it cites is deleted or no longer shared with you. Read one with myselfmd_get_insight to see which records it was made from. Patterns, not medical advice: don’t present them as a diagnosis.',
      inputSchema: z
        .object({
          limit: z
            .number()
            .int()
            .min(1)
            .max(50)
            .optional()
            .describe('How many insights to return, newest first. 20 if left out.'),
        })
        .strict(),
      annotations: readOnly(listTitle),
    },
    ({ limit }) => get(`?limit=${limit ?? 20}`),
  );
  const oneTitle = 'Read one myself.md insight and its sources';
  mcp.registerTool(
    'myselfmd_get_insight',
    {
      title: oneTitle,
      description:
        'Read one weekly insight by its id from myselfmd_list_insights, with its sources: per person (null is you) and app, the metric ids, first and last day and number of records it cites. To check it against the data, read those metrics and days with myselfmd_read_shared_data. Not found when it no longer exists or uses something that is no longer shared with you. Patterns, not medical advice: don’t present them as a diagnosis.',
      inputSchema: z
        .object({
          id: z
            .string()
            .regex(/^ins_[A-Za-z0-9-]{1,60}$/)
            .describe('The insight’s id, from myselfmd_list_insights.'),
        })
        .strict(),
      annotations: readOnly(oneTitle),
    },
    ({ id }) => get(`/${id}`),
  );
}
