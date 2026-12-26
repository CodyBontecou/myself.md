/* The live CloudSource: every page action through the Worker's routes, signed in as the person
   (docs/cloud/sharing-api.md, storage-api.md). Same shapes as the synthetic source. */
import { api } from '../session.js';
import { inPageUnit, pendingMetric } from './source.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').CloudApps} CloudApps */
/** @typedef {import('./source.js').Shares} Shares */
/** @typedef {import('./source.js').FamilyState} FamilyState */

/** A route error keeps its status; a machine code (`card_check_refused`) gives way to the message.
 * Every /api/cloud/ error is `{error: code, message, retry_after?}` (api-routes.md#errors).
 * @param {unknown} reason */
function readable(reason) {
  if (!(reason instanceof Error)) return reason;
  const response = /** @type {{response?:{message?:unknown,error?:unknown}}} */ (reason).response;
  const message = response?.message;
  if (/^[a-z][a-z0-9_]*$/.test(reason.message) && typeof message === 'string' && message.trim())
    return Object.assign(new Error(message), { status: /** @type {any} */ (reason).status });
  if (reason.message === 'not_found')
    return Object.assign(new Error('Not found.'), { status: /** @type {any} */ (reason).status });
  return reason;
}

/** @template T @param {string} path @param {string} [method] @param {unknown} [body] @returns {Promise<T>} */
async function call(path, method = 'GET', body = undefined) {
  try {
    return /** @type {T} */ (await api(path, method, body));
  } catch (reason) {
    throw readable(reason);
  }
}

/** `?owner=` for a ward's sharing. @param {string} [owner] */
const scoped = (owner) => (owner ? `?owner=${encodeURIComponent(owner)}` : '');

/** @param {CloudApps['plan']} plan */
function planLabel(plan) {
  const names = { health_md: 'Health.md', whereday: 'Whereday', screentime_md: 'screentime.md' };
  if (plan.tier === 'plus') return 'myself.md Plus';
  if (plan.beta_until) return 'Family beta';
  if (plan.tier === 'included' && plan.source_app) return `Included with ${names[plan.source_app]}`;
  return 'No plan';
}

/** GET /api/cloud/apps. An account before its first upload answers without
 * `pending_connections`; the pages read it as an empty list. @param {string} path @param {string} [method]
 * @returns {Promise<CloudApps>} */
const overviewOf = async (path, method = 'GET') => {
  const overview = /** @type {CloudApps} */ (
    await call(path, method, method === 'GET' ? undefined : {})
  );
  return { ...overview, pending_connections: overview.pending_connections ?? [] };
};

/** @returns {Promise<FamilyState>} */
const family = () => call('/api/cloud/family');

/** The clock is read once, when the app signs in. @returns {CloudSource} */
export function createLiveSource() {
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  return {
    synthetic: false,
    today,
    now,
    viewer: async () => {
      const [profile, apps, state] = await Promise.all([
        call('/api/cloud/profile').then((value) => /** @type {{name:string|null}} */ (value)),
        call('/api/cloud/apps').then((value) => /** @type {CloudApps} */ (value)),
        family(),
      ]);
      const me = state.family?.members.find((member) => member.you);
      return {
        id: me?.id ?? 'me',
        name: profile.name ?? 'You',
        plan: planLabel(apps.plan),
        since: apps.account?.earliest_owner_date ?? today,
        family: state.family
          ? { id: state.family.id, name: state.family.name, size: state.family.members.length }
          : null,
      };
    },
    series: async ({ metric, owners, start, end }) => {
      // Placeholders the server can't answer yet (source.js pendingMetrics).
      if (pendingMetric(metric))
        return {
          metric_id: metric,
          unit: null,
          series: owners.map((owner) => ({ owner, days: [] })),
        };
      const query = new URLSearchParams({ metric, start, end });
      for (const owner of owners) query.append('owner', owner ?? '');
      try {
        return inPageUnit(await api(`/api/cloud/series?${query}`));
      } catch (reason) {
        // An account before its first upload has no store yet: 404 `not_found` (an unknown owner
        // handle reads as empty instead). Its series are empty, like an app that sent nothing.
        const failure = /** @type {{status?:number,response?:{error?:unknown}}} */ (reason);
        if (failure?.status === 404 && failure.response?.error === 'not_found')
          return {
            metric_id: metric,
            unit: null,
            series: owners.map((owner) => ({ owner, days: [] })),
          };
        throw readable(reason);
      }
    },
    apps: () => overviewOf('/api/cloud/apps'),
    disconnect: (connectionId) =>
      overviewOf(`/api/cloud/connections/${encodeURIComponent(connectionId)}/disconnect`, 'POST'),
    exportData: () => call('/api/cloud/export', 'POST', {}),
    deleteData: (selection, { disconnect = false } = {}) =>
      call('/api/cloud/delete', 'POST', {
        selection,
        confirm: 'delete',
        ...(disconnect ? { disconnect: true } : {}),
      }),
    deleteAccount: () =>
      call('/api/cloud/account/delete', 'POST', { confirm: 'delete my account' }),
    job: (jobId) => call(`/api/cloud/jobs/${encodeURIComponent(jobId)}`),
    shares: (owner) => call(`/api/cloud/shares${scoped(owner)}`),
    contacts: (owner) => call(`/api/cloud/contacts${scoped(owner)}`),
    saveShare: (audience, intent, owner) =>
      call(`/api/cloud/shares${scoped(owner)}`, 'PUT', {
        intent: Object.assign({}, intent, { audience }),
      }),
    createShareInvite: (intent, owner) =>
      call(`/api/cloud/shares/invites${scoped(owner)}`, 'POST', { intent }),
    withdrawInvite: (inviteId, owner) =>
      call(`/api/cloud/shares/invites/${encodeURIComponent(inviteId)}${scoped(owner)}`, 'DELETE'),
    revokeShare: (shareId, owner) =>
      call(`/api/cloud/shares/${encodeURIComponent(shareId)}${scoped(owner)}`, 'DELETE'),
    stopAllSharing: (owner) =>
      call(`/api/cloud/shares/stop-all${scoped(owner)}`, 'POST', { confirm: 'stop' }),
    sharedWithMe: () => call('/api/cloud/shared-with-me'),
    setHidden: async (handle, hidden) => {
      await call(`/api/cloud/shared-with-me/${encodeURIComponent(handle)}/hidden`, 'PUT', {
        hidden,
      });
    },
    invitePreview: (token) => call(`/api/cloud/invites/${encodeURIComponent(token)}`),
    acceptInvite: (token, body) =>
      call(`/api/cloud/invites/${encodeURIComponent(token)}/accept`, 'POST', body),
    family,
    createFamily: (name) => call('/api/cloud/family', 'POST', { name }),
    createFamilyInvite: (input) => call('/api/cloud/family/invites', 'POST', input),
    withdrawFamilyInvite: (inviteId) =>
      call(`/api/cloud/family/invites/${encodeURIComponent(inviteId)}`, 'DELETE'),
    leaveFamily: () => call('/api/cloud/family/leave', 'POST', { confirm: 'leave' }),
    removeMember: (handle) =>
      call(`/api/cloud/family/members/${encodeURIComponent(handle)}`, 'DELETE'),
    requestConsent: (input) => call('/api/cloud/family/consents', 'POST', input),
    consentNotice: () => call('/api/cloud/family/consent-notice'),
    withdrawConsent: (input) => call('/api/cloud/family/consents/withdraw', 'POST', input),
    deleteChildData: (child, selection) =>
      call(`/api/cloud/family/children/${encodeURIComponent(child)}/delete`, 'POST', {
        selection,
        confirm: 'delete',
      }),
    childJob: (child, jobId) =>
      call(
        `/api/cloud/family/children/${encodeURIComponent(child)}/jobs/${encodeURIComponent(jobId)}`,
      ),
    startCardCheck: (child) => call('/api/cloud/family/consents/card-check', 'POST', { child }),
    completeCardCheck: (sessionId) =>
      call('/api/cloud/family/consents/card-check/complete', 'POST', { session_id: sessionId }),
    accessLog: ({ viewer, assistantsOnly, before, limit }) => {
      const query = new URLSearchParams();
      if (viewer) query.set('viewer', viewer);
      if (assistantsOnly) query.set('assistants_only', '1');
      if (before !== undefined) query.set('before', String(before));
      if (limit !== undefined) query.set('limit', String(limit));
      return call(`/api/cloud/access-log?${query}`);
    },
    profile: () => call('/api/cloud/profile'),
    setProfileName: (name) => call('/api/cloud/profile', 'PUT', { name }),
    insights: ({ limit }) => call(`/api/cloud/insights?limit=${limit}`),
    // Refusals carry a message written for the page (docs/cloud/agents.md).
    askAgent: ({ question }) => call('/api/cloud/agent/ask', 'POST', { question }),
    assistants: async () =>
      /** @type {{assistants:import('./synthetic-agents.js').Assistant[]}} */ (
        await call('/api/cloud/assistants')
      ).assistants,
    disconnectAssistant: async (clientId) =>
      /** @type {{assistants:import('./synthetic-agents.js').Assistant[]}} */ (
        await call(`/api/cloud/assistants/${encodeURIComponent(clientId)}`, 'DELETE')
      ).assistants,
    agentUse: () => call('/api/cloud/agent/use'),
    agentPermission: () => call('/api/cloud/agent/permission'),
    setAgentPermission: (choice) => call('/api/cloud/agent/permission', 'POST', choice),
    // Gap: phones don't report clinic daily connections to the cloud yet, and there is no route to
    // read them, so the live page always shows "No clinics yet". The clinic's data goes from the
    // phone to the clinic's server and never through the cloud. Add the route here when the
    // Health.md app reports its clinic connections (docs/cloud/web-app.md, "Clinics").
    clinics: async () => ({ connections: [] }),
  };
}
