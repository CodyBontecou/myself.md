// Insight routes and MCP tool (docs/cloud/agents.md). The web page and outside assistants call the
// same route, so the visibility check on every view is one code path.
import { z } from 'zod';
import { existingAccount } from './accounts.js';
import { queueInsightRun } from './insights-schedule.js';
import { visibleInsights } from './insights.js';
import { people, viewerOf } from './sharing-routes.js';
import { syntheticLoginAllowed } from './test-purchases.js';

const notMedicalAdvice = 'Patterns in your data, not medical advice.';

/** @param {unknown} body @param {number} status */
function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Route the insight paths for a verified caller. Returns null for other paths.
 * @param {Request} request @param {Env} env @param {import('./sharing-routes.js').Caller} caller
 */
export async function cloudInsightsRequest(request, env, caller) {
  const url = new URL(request.url);
  // The synthetic staging Worker only, never myself.md: queue a run for the caller's own account.
  if (url.pathname === '/api/cloud/insights/run' && syntheticLoginAllowed(env)) {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    const account = await existingAccount(env, caller.subject);
    if (!account) return json({ error: 'not_found' }, 404);
    const queued = await queueInsightRun(env, account.accountId);
    return json({ queued }, queued ? 202 : 503);
  }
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
  const named = await (
    await people(env, me.accountId)
  ).describe([...new Set(insights.flatMap((insight) => insight.others))]);
  return json({
    insights: insights.map((insight) => {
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
    }),
    note: notMedicalAdvice,
  });
}

/**
 * @param {Env} env @param {import('@modelcontextprotocol/server').McpServer} mcp
 * @param {string} subject @param {string|null} client the OAuth client
 */
export function registerCloudInsightTools(env, mcp, subject, client) {
  const title = 'Read your weekly myself.md insights';
  mcp.registerTool(
    'myselfmd_list_insights',
    {
      title,
      description:
        'List the weekly insights myself.md wrote for you, newest first: patterns across your Health.md, Whereday and screentime.md data and what people share with you, with what each is based on. An insight disappears when a record it cites is deleted or no longer shared with you. Patterns, not medical advice: don’t present them as a diagnosis.',
      inputSchema: z.object({ limit: z.number().int().min(1).max(50).optional() }).strict(),
      annotations: {
        title,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit }) => {
      const response = await cloudInsightsRequest(
        new Request(`${env.PUBLIC_URL}/api/cloud/insights?limit=${limit ?? 20}`),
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
}
