// Apps and storage (docs/cloud/storage-api.md): what the owner stores per app, the devices that
// send it, and actions on them. The web page and the MCP tool read the same `appsOverview`.
// Changes (disconnect, delete) need a signed-in person on the web; agents get a handoff link.
import { z } from 'zod';
import { includedQuotaAnnounced, includedQuotaBytes } from '../../core/cloud-apps.js';
import { parseDeleteSelection } from '../../core/data-share.js';
import { existingAccount, planOf, storeIn } from './accounts.js';

/** Clients whose tokens act for the person at the web page; every other OAuth client is an agent. */
const personClients = new Set(['myselfmd-dashboard']);

/** @typedef {{subject:string, client:string|null}} Caller */

/** The owner's apps, connections, plan and storage. Health-free.
 * @param {Env} env @param {string} subject @param {number} [now] */
async function appsOverview(env, subject, now = Date.now()) {
  const handoff = `${env.PUBLIC_URL}/cloud/apps`;
  const account = await existingAccount(env, subject);
  if (!account)
    return {
      account: null,
      plan: {
        tier: 'none',
        source_app: null,
        active: false,
        quota_bytes: 0,
        used_bytes: 0,
        apps: [],
      },
      apps: [],
      manage_url: handoff,
    };
  const store = storeIn(env, account.accountId, account.region);
  const [summary, plan] = await Promise.all([
    store.appsSummary(),
    planOf(env, account.accountId, now),
  ]);
  return {
    account: { region: account.region, earliest_owner_date: summary.earliest_owner_date },
    plan: {
      ...plan,
      // null while the included amount is unannounced; the store still enforces the placeholder.
      quota_bytes:
        plan.active && plan.quota_bytes === includedQuotaBytes && !includedQuotaAnnounced
          ? null
          : plan.quota_bytes,
      used_bytes: summary.used_bytes,
    },
    apps: summary.apps.map((app) => ({
      ...app,
      connections: summary.connections.filter((connection) => connection.app === app.app),
    })),
    // Connected apps that haven't stored anything yet.
    pending_connections: summary.connections.filter(
      (connection) => !summary.apps.some((app) => app.app === connection.app),
    ),
    manage_url: handoff,
  };
}

/** @param {unknown} body @param {number} status */
function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** Route `/api/cloud/apps`, `/api/cloud/connections/:id/disconnect`, `/api/cloud/delete` and
 * `/api/cloud/jobs/:id` for a verified caller.
 * Returns null for other paths. @param {Request} request @param {Env} env @param {Caller} caller */
export async function cloudStorageRequest(request, env, caller) {
  const { pathname } = new URL(request.url);
  if (pathname === '/api/cloud/apps') {
    if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
    return json(await appsOverview(env, caller.subject));
  }
  const disconnect = /^\/api\/cloud\/connections\/([A-Za-z0-9_-]{1,40})\/disconnect$/.exec(
    pathname,
  );
  if (disconnect) {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    if (!caller.client || !personClients.has(caller.client))
      return json(
        {
          error: 'handoff_required',
          message: 'Disconnecting a device needs the owner on the web.',
          manage_url: `${env.PUBLIC_URL}/cloud/apps`,
        },
        403,
      );
    const account = await existingAccount(env, caller.subject);
    const store = account ? storeIn(env, account.accountId, account.region) : null;
    const revoked = store
      ? await store.disconnectConnection(/** @type {string} */ (disconnect[1]), Date.now())
      : null;
    if (!revoked) return json({ error: 'Connection not found.' }, 404);
    if (revoked.length) {
      const db = env.DIRECTORY;
      await db.batch(
        revoked.map((hash) => db.prepare('DELETE FROM cloud_credentials WHERE hash=?').bind(hash)),
      );
    }
    return json(await appsOverview(env, caller.subject));
  }
  if (pathname === '/api/cloud/delete') {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    if (!caller.client || !personClients.has(caller.client))
      return json(
        {
          error: 'handoff_required',
          message: 'Deleting data needs the owner on the web.',
          manage_url: `${env.PUBLIC_URL}/cloud/apps`,
        },
        403,
      );
    const selection = deleteRequest(await request.json().catch(() => null));
    if (!selection)
      return json(
        {
          error: 'invalid_request',
          message:
            'Send {"selection": {...}, "confirm": "delete"}; selection type all, dates, metrics or app.',
        },
        400,
      );
    const account = await existingAccount(env, caller.subject);
    if (!account) return json({ error: 'Nothing is stored.' }, 404);
    const store = storeIn(env, account.accountId, account.region);
    return json(await store.deleteData(selection, account.accountId, Date.now()));
  }
  const job = /^\/api\/cloud\/jobs\/(job_[A-Za-z0-9_-]{1,40})$/.exec(pathname);
  if (job) {
    if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
    const account = await existingAccount(env, caller.subject);
    const store = account
      ? /** @type {{job:(id:string)=>Promise<Record<string,unknown>|null>}} */ (
          /** @type {unknown} */ (storeIn(env, account.accountId, account.region))
        )
      : null;
    const found = store ? await store.job(/** @type {string} */ (job[1])) : null;
    return found ? json(found) : json({ error: 'Job not found.' }, 404);
  }
  return null;
}

const day = z.iso.date();
const appSelection = z
  .object({
    type: z.literal('app'),
    app: z.enum(['health_md', 'whereday', 'screentime_md']),
    start_date: day.optional(),
    end_date: day.optional(),
  })
  .strict()
  .refine(
    (value) =>
      (value.start_date === undefined) === (value.end_date === undefined) &&
      (value.start_date === undefined || value.start_date <= String(value.end_date)),
  );

/** The contract's DeleteSelection (all, dates, metrics) plus by app, with explicit confirmation.
 * @param {unknown} body @returns {import('./store.js').DeleteRequest|null} */
function deleteRequest(body) {
  const outer = z
    .object({ selection: z.unknown(), confirm: z.literal('delete') })
    .strict()
    .safeParse(body);
  if (!outer.success) return null;
  const app = appSelection.safeParse(outer.data.selection);
  if (app.success)
    return app.data.start_date
      ? {
          type: 'app',
          app: app.data.app,
          start: app.data.start_date,
          end: String(app.data.end_date),
        }
      : { type: 'app', app: app.data.app };
  try {
    const selection = parseDeleteSelection(outer.data.selection);
    if (selection.type === 'metrics')
      return { type: 'metrics', metricIds: [...selection.metricIds] };
    return selection;
  } catch {
    return null;
  }
}

/** MCP: the read side of Apps and storage. Changes are handoffs to the web page.
 * @param {Env} env @param {import('@modelcontextprotocol/server').McpServer} mcp @param {string} subject */
export function registerCloudAppTools(env, mcp, subject) {
  mcp.registerTool(
    'get_cloud_apps',
    {
      title: 'Check myself.md Cloud apps and storage',
      description:
        'Read which apps (Health.md, Whereday, screentime.md) send data to myself.md Cloud: per app the bytes stored, days and date range, and each connected device and automation with its last upload and last failure reason (for example signed_out or storage_full). Also the plan, its source app, quota and bytes used. Disconnecting a device or deleting data needs the owner on the web: use manage_url.',
      inputSchema: z.object({}).strict(),
      annotations: {
        title: 'Check myself.md Cloud apps and storage',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const overview = await appsOverview(env, subject);
      return {
        content: [{ type: 'text', text: JSON.stringify(overview) }],
        structuredContent: overview,
      };
    },
  );
}
