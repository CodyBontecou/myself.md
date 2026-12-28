// Apps and storage (docs/cloud/storage-api.md): what the owner stores per app, the devices that
// send it, and actions on them. The web page and the MCP tool read the same `appsOverview`.
// Changes (disconnect, delete) need a signed-in person on the web; agents get a handoff link.
import { linkOrigin } from '../../server/hosts.js';
import { z } from 'zod';
import { includedQuotaAnnounced, includedQuotaBytes } from '../../core/cloud-apps.js';
import { consentAgeReached } from '../../core/consent-age.js';
import { parseDeleteSelection } from '../../core/data-share.js';
import {
  bucketFor,
  deleteCloudAccount,
  existingAccount,
  planOf,
  quotaFor,
  storeIn,
} from './accounts.js';
import { accessEndedOf } from './access-ended.js';
import { betaUntil } from './beta.js';
import { clinicsOverview } from './clinics.js';
import { digest } from '../tickets.js';

/** Clients whose tokens act for the person at the web page; every other OAuth client is an agent. */
const personClients = new Set(['myselfmd-dashboard']);

/** @typedef {{subject:string, client:string|null, country?:string|null}} Caller */

const childAssistantMessage =
  'Not available to the assistant of a child under the age of digital consent (docs/cloud/read-api.md).';

/** The MCP answer for a child's assistant. */
const refused = () => ({
  content: [{ type: /** @type {const} */ ('text'), text: childAssistantMessage }],
  isError: true,
});

/** Whether an outside assistant acts for a child below the age of digital consent. Such an
 * assistant gets nothing, not even the child's own data (read-api.md). The recorded age decides,
 * so a child who left or was removed from their family still counts.
 * @param {Env} env @param {string} subject @param {string|null} client */
async function childAssistant(env, subject, client) {
  if (client && personClients.has(client)) return false;
  const account = await existingAccount(env, subject);
  if (!account) return false;
  const age = await env.DIRECTORY.withSession('first-primary')
    .prepare('SELECT birth_month, country FROM minor_ages WHERE account_id=?')
    .bind(account.accountId)
    .first();
  return (
    age !== null && !consentAgeReached(String(age.birth_month), String(age.country), Date.now())
  );
}

/** The owner's apps, connections, plan and storage. Health-free.
 * @param {Env} env @param {string} subject @param {number} [now] */
async function appsOverview(env, subject, now = Date.now()) {
  const handoff = `${linkOrigin(env)}/dashboard/apps`;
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
        beta_until: null,
        access_ended: null,
      },
      apps: [],
      delete_jobs: [],
      manage_url: handoff,
    };
  const store = storeIn(env, account.accountId, account.region);
  const [summary, purchased, betaEnd, paid, ended] = await Promise.all([
    store.appsSummary(),
    planOf(env, account.accountId, now),
    betaUntil(/** @type {any} */ (env), { accountId: account.accountId }, now),
    // An active store purchase: the plan then rests on it, not on the beta.
    env.DIRECTORY.withSession('first-primary')
      .prepare(
        `SELECT 1 FROM cloud_purchases WHERE account_id=? AND revoked=0 AND store<>'beta'
         AND (expires_at IS NULL OR expires_at>?) LIMIT 1`,
      )
      .bind(account.accountId, now)
      .first(),
    accessEndedOf(env, account.accountId, now),
  ]);
  // A family beta account has its plan before its first app connects (beta.js): the connect only
  // records it, so the page shows the beta's quota instead of none.
  const plan =
    betaEnd !== null && !purchased.active
      ? {
          ...purchased,
          tier: /** @type {const} */ ('included'),
          active: true,
          quota_bytes: quotaFor(env, true),
        }
      : purchased;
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
      // The beta's last day (UTC) while the plan rests only on the family beta, else null.
      beta_until:
        betaEnd === null || paid ? null : new Date(betaEnd - 86_400_000).toISOString().slice(0, 10),
      // Paid access ended: read-only until delete_at, then the uploads are deleted (access-ended.js).
      access_ended: ended,
    },
    apps: summary.apps.map((app) => ({
      ...app,
      connections: summary.connections.filter((connection) => connection.app === app.app),
    })),
    // Connected apps that haven't stored anything yet.
    pending_connections: summary.connections.filter(
      (connection) => !summary.apps.some((app) => app.app === connection.app),
    ),
    // Unfinished deletes (job id, status, selection type), so a reloaded page can follow them.
    delete_jobs: summary.delete_jobs,
    manage_url: handoff,
  };
}

/**
 * A delete's answer: 200 once completed, 202 while its job is queued, running or retrying (the
 * data is hidden already; GET /api/cloud/jobs/:id follows it), 429 delete_queue_full when three
 * deletes wait. Shared with a guardian's delete for a child (sharing-routes.js).
 * @param {() => Promise<{status:string}>} run
 */
export async function deleteAnswer(run) {
  try {
    const job = await run();
    return json(job, job.status === 'completed' ? 200 : 202);
  } catch (error) {
    // Across the Durable Object boundary only the name and message survive.
    if (/** @type {Error} */ (error)?.message?.startsWith('Three deletes are already waiting'))
      return json(
        {
          error: 'delete_queue_full',
          message: 'Three deletes are already waiting. Try again when one finishes.',
        },
        429,
      );
    throw error;
  }
}

/** Without a collector the export has only the store's own account files. */
const noAccountFiles = async () => ({});

/** @param {unknown} body @param {number} status */
function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** Route `/api/cloud/apps`, `/api/cloud/connections/:id/disconnect`, `/api/cloud/delete` and
 * `/api/cloud/jobs/:id` for a verified caller.
 * Returns null for other paths. `collect` gathers the export's account/ files (index.js passes
 * account-export.js; it imports sharing, which imports this file).
 * @param {Request} request @param {Env} env @param {Caller} caller
 * @param {(env:Env, caller:Caller, account:{accountId:string, region:string}) => Promise<Record<string, unknown>>} [collect] */
export async function cloudStorageRequest(request, env, caller, collect = noAccountFiles) {
  const { pathname } = new URL(request.url);
  if (
    (pathname === '/api/cloud/apps' ||
      pathname === '/api/cloud/clinics' ||
      pathname === '/api/cloud/export' ||
      pathname.startsWith('/api/cloud/jobs/')) &&
    (await childAssistant(env, caller.subject, caller.client))
  )
    return json({ error: 'child_assistant', message: childAssistantMessage }, 403);
  if (pathname === '/api/cloud/apps') {
    if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
    return json(await appsOverview(env, caller.subject));
  }
  if (pathname === '/api/cloud/clinics') {
    if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
    return json(await ownerClinics(env, caller.subject));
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
          manage_url: `${linkOrigin(env)}/dashboard/apps`,
        },
        403,
      );
    const account = await existingAccount(env, caller.subject);
    const store = account ? storeIn(env, account.accountId, account.region) : null;
    const revoked = store
      ? await store.disconnectConnection(/** @type {string} */ (disconnect[1]), Date.now())
      : null;
    if (!revoked) return json({ error: 'Connection not found.' }, 404);
    // The credentials stay routable: the store refuses them, so the app's next upload learns
    // `disconnected` (app-api.md §6) rather than `signed_out`.
    return json(await appsOverview(env, caller.subject));
  }
  if (pathname === '/api/cloud/delete') {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    if (!caller.client || !personClients.has(caller.client))
      return json(
        {
          error: 'handoff_required',
          message: 'Deleting data needs the owner on the web.',
          manage_url: `${linkOrigin(env)}/dashboard/apps`,
        },
        403,
      );
    const selection = deleteRequest(await request.json().catch(() => null));
    if (!selection)
      return json(
        {
          error: 'invalid_request',
          message:
            'Send {"selection": {...}, "confirm": "delete"}; selection type all, dates, metrics or app. "disconnect": true goes only with an app selection.',
        },
        400,
      );
    const account = await existingAccount(env, caller.subject);
    if (!account) return json({ error: 'Nothing is stored.' }, 404);
    const store = storeIn(env, account.accountId, account.region);
    // Typed loosely: the store stub's inferred return type is too deep for the checker.
    return deleteAnswer(() =>
      /** @type {any} */ (store).deleteData(selection, account.accountId, Date.now()),
    );
  }
  if (pathname === '/api/cloud/account/delete') {
    // The whole myself.md account, through the same deletion as DELETE /api/account. Person
    // only; agents get the existing account-deletion handoff.
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    if (!caller.client || !personClients.has(caller.client))
      return json(
        {
          error: 'handoff_required',
          message: 'Deleting the account needs the owner on the web.',
          manage_url: `${linkOrigin(env)}/delete-account`,
        },
        403,
      );
    const body = /** @type {{confirm?:unknown}|null} */ (await request.json().catch(() => null));
    if (body?.confirm !== 'delete my account')
      return json(
        { error: 'invalid_request', message: 'Send {"confirm": "delete my account"}.' },
        400,
      );
    // Local fixtures have no identity service to delete; they check the Cloud part alone.
    if (env.IDENTITY_ENABLED !== '1' && env.ALLOW_HTTP_DEV === '1') {
      const existed = await deleteCloudAccount(env, caller.subject, Date.now());
      return json({ state: existed ? 'completed' : 'active', scope: 'cloud_fixture' }, 202);
    }
    const accounts = /** @type {{deleteAccount:(s:string)=>Promise<Record<string,unknown>>}} */ (
      /** @type {unknown} */ (env.ACCOUNTS.getByName(digest(caller.subject)))
    );
    return json(await accounts.deleteAccount(caller.subject), 202);
  }
  if (pathname === '/api/cloud/export') {
    // The owner's own data, read-only: the person and their agents may both export. Only the
    // person's export has account/ (sign-in, purchases, family; data-inventory.md), and an
    // assistant never sees it (startExport, readJob).
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    const account = await existingAccount(env, caller.subject);
    if (!account) return json({ error: 'Nothing is stored.' }, 404);
    const personal = isPerson(caller);
    const store = exportingStore(env, account);
    const files = personal ? await collect(env, caller, account) : {};
    const started = await store.exportData(account.accountId, Date.now(), files, personal);
    return json(await jobView(env, account, started, Date.now()), 202);
  }
  const job = /^\/api\/cloud\/jobs\/(job_[A-Za-z0-9_-]{1,40})$/.exec(pathname);
  if (job) {
    if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
    const found = await readJob(env, caller, /** @type {string} */ (job[1]));
    return found ? json(found) : json({ error: 'Job not found.' }, 404);
  }
  return null;
}

/** The person on the web, not an assistant. @param {Caller} caller */
const isPerson = (caller) => Boolean(caller.client && personClients.has(caller.client));

/** @param {Env} env @param {{accountId:string, region:'us'|'eu'}} account */
const exportingStore = (env, account) =>
  /** @type {{exportData:(a:string,n:number,f:Record<string,unknown>,p:boolean)=>Promise<Record<string,unknown>>}} */ (
    /** @type {unknown} */ (storeIn(env, account.accountId, account.region))
  );

/** A job, or null when there is none or it is the person's own export and the caller is an
 * assistant. @param {Env} env @param {Caller} caller @param {string} jobId */
async function readJob(env, caller, jobId) {
  const account = await existingAccount(env, caller.subject);
  if (!account) return null;
  const store = /** @type {{job:(id:string)=>Promise<Record<string,unknown>>}} */ (
    /** @type {unknown} */ (storeIn(env, account.accountId, account.region))
  );
  const found = await store.job(jobId);
  if (!found || (found.person_only && !isPerson(caller))) return null;
  return jobView(env, account, found, Date.now());
}

const linkMs = 15 * 60_000;

/** @param {Env} env @param {string} message */
async function signature(env, message) {
  const secret = /** @type {{CLOUD_READ_SECRET?:string, IDENTITY_SECRET?:string}} */ (env);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(secret.CLOUD_READ_SECRET ?? secret.IDENTITY_SECRET)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return btoa(String.fromCharCode(...new Uint8Array(mac)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

/** @param {string} region @param {string} accountId @param {string} jobId @param {number} part @param {number} expires */
const linkMessage = (region, accountId, jobId, part, expires) =>
  `myselfmd.export.v1\n${region}\n${accountId}\n${jobId}\n${part}\n${expires}`;

/** A completed export gets fresh 15-minute download links each time it's read.
 * @param {Env} env @param {{accountId:string, region:string}} account
 * @param {Record<string, any>} job @param {number} now */
async function jobView(env, account, job, now) {
  if (job.kind !== 'export' || job.status !== 'completed') return job;
  const expires = Math.min(now + linkMs, Date.parse(String(job.expires_at)));
  const parts = await Promise.all(
    (job.parts ?? []).map(async (/** @type {{part:number, bytes:number, files:number}} */ item) => {
      const path = `/api/cloud/exports/${account.region}/${account.accountId}/${job.job_id}/part-${item.part}.zip`;
      const sig = await signature(
        env,
        linkMessage(account.region, account.accountId, job.job_id, item.part, expires),
      );
      return {
        part: item.part,
        bytes: item.bytes,
        files: item.files,
        url: `${linkOrigin(env)}${path}?expires=${expires}&sig=${sig}`,
      };
    }),
  );
  return { ...job, parts, links_expire_at: new Date(expires).toISOString() };
}

/** `GET /api/cloud/exports/...`: a signed, short-lived link; no sign-in (browsers and agents
 * download directly). @param {Request} request @param {Env} env */
export async function cloudExportDownload(request, env) {
  const url = new URL(request.url);
  const match =
    /^\/api\/cloud\/exports\/(us|eu)\/([A-Za-z0-9_-]{1,64})\/(job_[A-Za-z0-9_-]{1,40})\/part-(\d{1,4})\.zip$/.exec(
      url.pathname,
    );
  if (!match) return json({ error: 'Not found.' }, 404);
  if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
  const [, region, accountId, jobId, part] = /** @type {string[]} */ (match);
  const expires = Number(url.searchParams.get('expires'));
  const given = url.searchParams.get('sig') ?? '';
  const expected = await signature(
    env,
    linkMessage(String(region), String(accountId), String(jobId), Number(part), expires),
  );
  const same =
    given.length === expected.length &&
    crypto.subtle.timingSafeEqual(
      new TextEncoder().encode(given),
      new TextEncoder().encode(expected),
    );
  if (!same || !Number.isFinite(expires) || expires < Date.now())
    return json(
      { error: 'This download link has expired. Open the export again for a new one.' },
      403,
    );
  const object = await bucketFor(env, /** @type {'us'|'eu'} */ (region)).get(
    `acct/${accountId}/exports/${jobId}/part-${part}.zip`,
  );
  if (!object) return json({ error: 'This export has expired.' }, 410);
  return new Response(object.body, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Length': String(object.size),
      'Content-Disposition': `attachment; filename="myself-md-export-${object.uploaded.toISOString().slice(0, 10)}-part-${part}.zip"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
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
 * `"disconnect": true` (app selections only) also disconnects that app's devices first.
 * @param {unknown} body @returns {import('./store.js').DeleteRequest|null} */
export function deleteRequest(body) {
  const outer = z
    .object({
      selection: z.unknown(),
      confirm: z.literal('delete'),
      disconnect: z.boolean().optional(),
    })
    .strict()
    .safeParse(body);
  if (!outer.success) return null;
  const app = appSelection.safeParse(outer.data.selection);
  const disconnect = outer.data.disconnect === true ? { disconnect: true } : {};
  if (app.success)
    return app.data.start_date
      ? {
          type: 'app',
          app: app.data.app,
          start: app.data.start_date,
          end: String(app.data.end_date),
          ...disconnect,
        }
      : { type: 'app', app: app.data.app, ...disconnect };
  if (outer.data.disconnect) return null;
  try {
    const selection = parseDeleteSelection(outer.data.selection);
    if (selection.type === 'metrics')
      return { type: 'metrics', metricIds: [...selection.metricIds] };
    return selection;
  } catch {
    return null;
  }
}

/** The clinics the owner's connected Health.md phones report (docs/cloud/clinic-connections.md).
 * @param {Env} env @param {string} subject */
async function ownerClinics(env, subject) {
  const account = await existingAccount(env, subject);
  // Typed loosely: the store stub's inferred type is too deep for the checker.
  const store = account
    ? /** @type {any} */ (storeIn(env, account.accountId, account.region))
    : null;
  return clinicsOverview(store);
}

/** MCP: the read side of Apps and storage. Changes are handoffs to the web page.
 * @param {Env} env @param {import('@modelcontextprotocol/server').McpServer} mcp @param {string} subject @param {string|null} [client] */
export function registerCloudAppTools(env, mcp, subject, client = null) {
  mcp.registerTool(
    'get_cloud_apps',
    {
      title: 'Check myself.md Cloud apps and storage',
      description:
        'Read which apps (Health.md, Whereday, screentime.md) send data to myself.md Cloud: per app the bytes stored, days, date range and the days in it with nothing stored (missing_days, and missing_dates as ranges, newest first, 50 at most; a missing day may never have been sent, or was deleted), and each connected device and automation with its last upload and last failure reason (for example signed_out or storage_full). Also the plan, its source app, quota and bytes used. Disconnecting a device or deleting data needs the owner on the web: use manage_url.',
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
      if (await childAssistant(env, subject, client)) return refused();
      const overview = await appsOverview(env, subject);
      return {
        content: [{ type: 'text', text: JSON.stringify(overview) }],
        structuredContent: overview,
      };
    },
  );
  mcp.registerTool(
    'get_cloud_clinics',
    {
      title: 'Check clinic daily connections',
      description:
        "Read the clinics the owner's Health.md phones send data to every day, as the phones report them to myself.md Cloud: clinic name, the clinic's server (endpoint_host), which data types, the daily time (send_at, the phone's local time), sharing on or paused, whether fresh data on request is on, the hour of the last send, the end of free access if the clinic ended it (grace_ends_on), the phone that reported it and when. Connection details only: the clinic's data goes straight from the phone to the clinic and is never in the cloud. Only phones the owner connected to the cloud report; an empty list doesn't prove there are no clinics. Changing or stopping a connection happens in the Health.md app on the phone.",
      inputSchema: z.object({}).strict(),
      annotations: {
        title: 'Check clinic daily connections',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      if (await childAssistant(env, subject, client)) return refused();
      const overview = await ownerClinics(env, subject);
      return {
        content: [{ type: 'text', text: JSON.stringify(overview) }],
        structuredContent: overview,
      };
    },
  );
  mcp.registerTool(
    'export_cloud_data',
    {
      title: 'Export everything stored in myself.md Cloud',
      description:
        'Start an export of everything the owner stored in myself.md Cloud: a zip of every file their apps uploaded, as uploaded, plus manifest.json (connections, every revision, coverage). It runs in the background; poll get_cloud_job with the returned job_id until status is completed, then download the parts from their links (valid 15 minutes; read the job again for new ones). The export is kept 7 days. Starting again while one runs returns the running job.',
      inputSchema: z.object({}).strict(),
      annotations: {
        title: 'Export everything stored in myself.md Cloud',
        // Not read-only: it stores a job and a zip of everything, and its links work without a
        // sign-in for a while, so an assistant should ask the person before starting one. (The
        // review rule refuses "neither"; the repo's other changing tools use this pair.)
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      if (await childAssistant(env, subject, client)) return refused();
      const account = await existingAccount(env, subject);
      if (!account)
        return {
          content: [
            { type: 'text', text: 'Nothing is stored in myself.md Cloud for this account.' },
          ],
          isError: true,
        };
      const started = await exportingStore(env, account).exportData(
        account.accountId,
        Date.now(),
        {},
        // Over MCP it is always an assistant's export, without account/.
        false,
      );
      const job = await jobView(env, account, started, Date.now());
      return { content: [{ type: 'text', text: JSON.stringify(job) }], structuredContent: job };
    },
  );
  mcp.registerTool(
    'get_cloud_job',
    {
      title: 'Check a myself.md Cloud job',
      description:
        'Read an export or delete job by job_id: status (queued, running, retrying, completed, failed, expired), counts, and for a completed export the download links of its zip parts (valid 15 minutes). A delete is finished only when its status is completed: while it is queued, running or retrying, say the data is hidden and being deleted, not that it is deleted.',
      inputSchema: z
        .object({
          job_id: z
            .string()
            .regex(/^job_[A-Za-z0-9_-]{1,40}$/)
            .describe('The job id an export or delete answered (job_…).'),
        })
        .strict(),
      annotations: {
        title: 'Check a myself.md Cloud job',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ job_id }) => {
      if (await childAssistant(env, subject, client)) return refused();
      const job = await readJob(env, { subject, client }, job_id);
      if (!job) return { content: [{ type: 'text', text: 'Job not found.' }], isError: true };
      return { content: [{ type: 'text', text: JSON.stringify(job) }], structuredContent: job };
    },
  );
}
