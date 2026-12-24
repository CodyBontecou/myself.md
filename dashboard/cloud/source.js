/* The web app reads through one CloudSource. The synthetic source below stands in for the Read API
   (docs/cloud/read-api.md) and the Apps and storage API (docs/cloud/storage-api.md) with the canvas
   family until the live source is wired. It holds no real person's data. Shapes that already exist
   on the server (CloudApps, CloudJob) are copied field for field from storage-api.md. */

/** @typedef {'health_md'|'whereday'|'screentime_md'} AppId */
/** @typedef {'7d'|'30d'|'1y'|'all'} RangeId */
/** @typedef {{id:string,name:string,age:number|null,relation:'self'|'family'|'outside'}} Person */
/** @typedef {{id:string,name:string,plan:string,since:string,family:{id:string,name:string,size:number}|null}} Viewer */
/** `provisional`: the value may still change (screentime.md's next morning hasn't arrived).
 * @typedef {{date:string,value:number|null,provisional?:boolean}} DayValue */
/** A filled series for charts: every date in range, null where the owner has no record. @typedef {{owner:string|null,metric:string,label:string,app:AppId,unit:'minutes'|'count',per:'night'|'day',days:DayValue[],unavailable?:boolean}} Series */
/** GET /api/cloud/series. Days with no record are absent. @typedef {{metric_id:string,unit:string|null,series:{owner:string|null,days:{date:string,value:number,provisional?:boolean}[]}[]}} SeriesResponse */
/** @typedef {'signed_out'|'disconnected'|'wrong_app'|'storage_full'|'plan_inactive'|'app_plan_inactive'} FailureReason */
/** @typedef {{connection_id:string,app:AppId,device_name:string,platform:string,profile_name:string,schedule:string,connected_at:string,disconnected_at:string|null,last_upload_at:string|null,last_failure:{reason:FailureReason,at:string}|null,days:number,first_date:string|null,last_date:string|null}} Connection */
/** @typedef {{app:AppId,used_bytes:number,artifacts:number,first_date:string|null,last_date:string|null,connections:Connection[]}} StoredApp */
/** @typedef {{tier:'included'|'plus'|'none',source_app:AppId|null,active:boolean,quota_bytes:number|null,used_bytes:number,apps:{app:AppId,active:boolean,expires_at:string|null}[]}} Plan */
/** GET /api/cloud/apps. @typedef {{account:{region:'eu'|'us',earliest_owner_date:string|null}|null,plan:Plan,apps:StoredApp[],pending_connections:Connection[],manage_url:string,delete_jobs?:DeleteJobSummary[]}} CloudApps */
/** A delete warning (ingest): `may_resend` for a dates or metrics delete, `undated_kept` for a dates delete. @typedef {'may_resend'|'undated_kept'} DeleteNote */
/** One zip of a completed export; `url` is a signed link valid 15 minutes (empty in the preview).
 * @typedef {{part:number,bytes:number,files:number,url:string}} ExportPart */
/** GET /api/cloud/jobs/:id. An export adds its parts once completed, and becomes `expired` after 7 days.
 * @typedef {{job_id:string,kind?:string,status:'accepted'|'queued'|'running'|'retrying'|'completed'|'failed'|'expired',reason?:string,attempts?:number,next_try_at?:string,accepted_at?:string,notes?:DeleteNote[],disconnected_connections?:number,files?:number,withheld?:number,bytes?:number,expires_at?:string,links_expire_at?:string,parts?:ExportPart[]}} CloudJob */
/** POST /api/cloud/account/delete (202): the account deletion's status.
 * @typedef {{state:'active'|'running'|'failed'|'completed'|'unavailable',error:string|null,statusUrl?:string,notice?:string}} AccountDeletion */
/** A delete still going, as GET /api/cloud/apps lists it (no dates or metric names). @typedef {{job_id:string,status:CloudJob['status'],selection_type:string,accepted_at:string}} DeleteJobSummary */
/** GET /api/cloud/whereday/home (ingest): the place time away counts from, and up to 5 candidates by nights in the last 90 days. @typedef {{place:{id:string,name:string}|null,source:'set'|'labelled'|'picked'|null,candidates:{id:string,name:string,nights:number}[]}} WheredayHome */
/** POST /api/cloud/delete options: `disconnect` (app selection only) disconnects the app's devices first (ingest #188). @typedef {{disconnect?:boolean}} DeleteOptions */
/** POST /api/cloud/delete selection. @typedef {{type:'all'}|{type:'app',app:AppId,start_date?:string,end_date?:string}|{type:'dates',start_date:string,end_date:string}} DeleteSelection */
/** @typedef {import('./synthetic-sharing.js').Shares} Shares */
/** @typedef {import('./synthetic-family.js').FamilyState} FamilyState */
/** @typedef {import('./synthetic-sharing.js').WireIntent} WireIntent */
/** @typedef {import('./synthetic-agents.js').Insight} Insight */
/** @typedef {import('./synthetic-agents.js').InsightList} InsightList */
/** GET /api/cloud/family/consent-notice; `{child}` stands for the child's name.
 * @typedef {{version:string,status:string,title:string,sections:{heading:string,body:string}[]}} ConsentNotice */
/**
 * @typedef {{
 *   synthetic:boolean,
 *   today:string,
 *   now:number,
 *   viewer:()=>Promise<Viewer>,
 *   profile:()=>Promise<{name:string|null}>,
 *   setProfileName:(name:string)=>Promise<{name:string}>,
 *   series:(input:{metric:string,owners:(string|null)[],start:string,end:string})=>Promise<SeriesResponse>,
 *   apps:()=>Promise<CloudApps>,
 *   disconnect:(connectionId:string)=>Promise<CloudApps>,
 *   exportData:()=>Promise<CloudJob>,
 *   deleteData:(selection:DeleteSelection,options?:DeleteOptions)=>Promise<CloudJob>,
 *   deleteAccount:()=>Promise<AccountDeletion>,
 *   job:(jobId:string)=>Promise<CloudJob>,
 *   wheredayHome:()=>Promise<WheredayHome>,
 *   setWheredayHome:(placeId:string)=>Promise<WheredayHome>,
 *   resetWheredayHome:()=>Promise<WheredayHome>,
 *   shares:(owner?:string)=>Promise<Shares>,
 *   contacts:(owner?:string)=>Promise<import('./synthetic-sharing.js').Contacts>,
 *   saveShare:(audience:import('./synthetic-sharing.js').AudienceChoice,intent:WireIntent,owner?:string)=>Promise<Shares>,
 *   createShareInvite:(intent:WireIntent,owner?:string)=>Promise<Shares&{invite:{invite_id:string,link:string,expires:string}}>,
 *   withdrawInvite:(inviteId:string,owner?:string)=>Promise<Shares>,
 *   revokeShare:(shareId:string,owner?:string)=>Promise<Shares>,
 *   stopAllSharing:(owner?:string)=>Promise<Shares>,
 *   sharedWithMe:()=>Promise<{owners:import('./synthetic-sharing.js').Incoming[]}>,
 *   setHidden:(handle:string,hidden:boolean)=>Promise<void>,
 *   invitePreview:(token:string)=>Promise<import('./synthetic-sharing.js').InvitePreview|import('./synthetic-family.js').FamilyInvitePreview>,
 *   acceptInvite:(token:string,body:{confirm_role?:'child'})=>Promise<{status:'accepted'}>,
 *   family:()=>Promise<FamilyState>,
 *   createFamily:(name:string)=>Promise<FamilyState>,
 *   createFamilyInvite:(input:import('./synthetic-family.js').FamilyInviteInput)=>Promise<FamilyState&{invite:{invite_id:string,link:string,expires:string}}>,
 *   withdrawFamilyInvite:(inviteId:string)=>Promise<FamilyState>,
 *   leaveFamily:()=>Promise<FamilyState>,
 *   removeMember:(handle:string)=>Promise<FamilyState>,
 *   requestConsent:(input:{child:string,purpose:import('./synthetic-family.js').ConsentPurpose,notice_version:string})=>Promise<FamilyState&{consent:{consent_id:string,status:'pending',verification:'card_check'|'unavailable'}}>,
 *   accessLog:(query:import('./synthetic-access.js').AccessQuery)=>Promise<import('./synthetic-access.js').AccessLog>,
 *   startCardCheck:(child:string)=>Promise<import('./synthetic-family.js').CardCheckStart>,
 *   completeCardCheck:(sessionId:string)=>Promise<FamilyState&import('./synthetic-family.js').CardCheckDone>,
 *   consentNotice:()=>Promise<ConsentNotice>,
 *   withdrawConsent:(input:{child:string,purpose:import('./synthetic-family.js').ConsentPurpose})=>Promise<FamilyState&{withdrawn:{purpose:string,consents:number}}>,
 *   deleteChildData:(child:string,selection:DeleteSelection)=>Promise<CloudJob>,
 *   childJob:(child:string,jobId:string)=>Promise<CloudJob>,
 *   insights:(input:{limit:number})=>Promise<InsightList>,
 *   askAgent:(input:{question:string})=>Promise<import('./synthetic-agents.js').AgentAnswer>,
 *   assistants:()=>Promise<import('./synthetic-agents.js').Assistant[]|null>,
 *   disconnectAssistant:(clientId:string)=>Promise<import('./synthetic-agents.js').Assistant[]>,
 *   agentUse:()=>Promise<import('./synthetic-agents.js').AgentUse>,
 *   agentPermission:()=>Promise<import('./synthetic-agents.js').AgentPermission>,
 *   setAgentPermission:(choice:import('./synthetic-agents.js').PermissionChoice)=>Promise<import('./synthetic-agents.js').AgentPermission>,
 * }} CloudSource
 */

import { createSyntheticFamily } from './synthetic-family.js';
import { createSyntheticSharing, sharesWithViewer } from './synthetic-sharing.js';
import { createSyntheticAccess } from './synthetic-access.js';
import { createSyntheticAgents } from './synthetic-agents.js';
import {
  noticeSections,
  noticeStatus,
  noticeTitle,
  noticeVersion,
} from '../../core/parental-notice.js';

/** Daily numeric metrics the pages chart. Health.md ids come from the metric registry; the Whereday
   and screentime.md ids are placeholders until those apps name their daily metrics. `unit` and
   `per` are display hints; live values are converted from the route's `unit` (inPageUnit). */
export const metrics = /** @type {const} */ ([
  {
    // Server-side daily names (sharing #174): the route picks the Health.md id and converts.
    metric: 'health.sleep_minutes',
    label: 'Sleep',
    app: 'health_md',
    per: 'night',
    unit: 'minutes',
    category: 'sleep',
  },
  {
    metric: 'health.steps',
    label: 'Steps',
    app: 'health_md',
    per: 'day',
    unit: 'count',
    category: 'activity',
  },
  {
    metric: 'time_away_from_home',
    label: 'Away from home',
    app: 'whereday',
    per: 'day',
    unit: 'minutes',
    category: 'places',
  },
  {
    // Derived on the server from screentime.md's phone device-days: minutes from 23:00 to 04:00,
    // under the evening's date (owner decision, 2026-12-23).
    metric: 'screentime.late_phone_minutes',
    label: 'Phone use after 11 pm',
    app: 'screentime_md',
    per: 'night',
    unit: 'minutes',
    category: 'screen_time',
  },
  {
    metric: 'screen_time_total',
    label: 'Screen time',
    app: 'screentime_md',
    per: 'day',
    unit: 'minutes',
    category: 'screen_time',
  },
]);
/** Daily numbers the live series route can't give yet, so live pages say "not available yet";
 * the synthetic preview still shows them. Whereday's time away needs a home place and
 * screentime.md has no daily total (ingest, 2026-12-24). Health.md sleep and steps are stored as
 * objects under these ids; the server is adding daily names that pick the id and convert
 * (sharing and agents, 2026-12-24). */
const pendingMetrics = new Set(['time_away_from_home', 'screen_time_total']);
/** @param {{synthetic:boolean}} source @param {{metric:string}} item */
export const notYet = (source, item) => !source.synthetic && pendingMetrics.has(item.metric);
/** Minutes per unit the series route may name, for measures the pages show in minutes. */
const minutesPer = /** @type {Record<string, number>} */ ({ s: 1 / 60, min: 1, h: 60 });
/** The route's values in the page's unit for that metric. Unknown units pass through.
 * @param {SeriesResponse} response @returns {SeriesResponse} */
export function inPageUnit(response) {
  const info = metrics.find((item) => item.metric === response.metric_id);
  const factor = info?.unit === 'minutes' && response.unit ? minutesPer[response.unit] : undefined;
  if (factor === undefined || factor === 1) return response;
  return Object.assign(structuredClone(response), {
    unit: 'min',
    series: response.series.map((entry) =>
      Object.assign(structuredClone(entry), {
        days: entry.days.map((day) =>
          Object.assign(structuredClone(day), { value: day.value * factor }),
        ),
      }),
    ),
  });
}
/** @param {string} metric */
export const pendingMetric = (metric) => pendingMetrics.has(metric);
/** The daily numbers this source can chart now. @param {{synthetic:boolean}} source */
export const usableMetrics = (source) => metrics.filter((item) => !notYet(source, item));
/** One metric per app on the Me page. */
export const strandMetrics = metrics.filter(
  (item) => !['health.steps', 'screentime.late_phone_minutes'].includes(item.metric),
);

const day = 86400000;
/** @param {string} date @param {number} offset */
export function addDays(date, offset) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + offset * day).toISOString().slice(0, 10);
}

/** Every date from start to end, with null where the response has no record.
 * @param {{date:string,value:number,provisional?:boolean}[]} days @param {string} start @param {string} end @returns {DayValue[]} */
export function fillDays(days, start, end) {
  const known = new Map(days.map((entry) => [entry.date, entry]));
  /** @type {DayValue[]} */
  const out = [];
  for (let date = start; date <= end; date = addDays(date, 1)) {
    const entry = known.get(date);
    out.push(
      entry?.provisional
        ? { date, value: entry.value ?? null, provisional: true }
        : { date, value: entry?.value ?? null },
    );
  }
  return out;
}

/** The warnings a delete carries, as the delete job returns them (ingest). @param {{dates:boolean,metrics?:boolean}} kind @returns {DeleteNote[]} */
export function deleteNotes({ dates, metrics: byMetric = false }) {
  return [
    ...(dates || byMetric ? /** @type {const} */ (['may_resend']) : []),
    ...(dates ? /** @type {const} */ (['undated_kept']) : []),
  ];
}

/** Stable pseudo-random number in [0, 1) for a key. @param {string} key */
function noise(key) {
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return ((hash >>> 0) % 10000) / 10000;
}

/** `invert` runs the measure against the shared wave: late phone nights are short-sleep nights.
 * @type {Record<string, {base:number,swing:number,gap:number,invert?:boolean}>} */
const shapes = {
  'health.sleep_minutes': { base: 425, swing: 55, gap: 0.06 },
  'health.steps': { base: 9200, swing: 3200, gap: 0.03 },
  time_away_from_home: { base: 200, swing: 120, gap: 0.04 },
  screen_time_total: { base: 228, swing: 70, gap: 0.03 },
  'screentime.late_phone_minutes': { base: 45, swing: 38, gap: 0.05, invert: true },
};
/** Measures whose latest day waits for the next morning's file. */
const provisionalLast = new Set(['screentime.late_phone_minutes']);

const people = /** @type {const} */ ({
  jordan: { id: 'acct_jordan', name: 'Jordan', age: null, relation: 'self' },
  riley: { id: 'acct_riley', name: 'Riley', age: null, relation: 'family' },
  sam: { id: 'acct_sam', name: 'Sam', age: 15, relation: 'family' },
  casey: { id: 'acct_casey', name: 'Casey', age: null, relation: 'family' },
  morgan: { id: 'acct_morgan', name: 'Morgan', age: null, relation: 'outside' },
});

/** Synthetic stand-in for the Read API and app API. @param {{today?:string}} [options] @returns {CloudSource} */
export function createSyntheticSource(options = {}) {
  const today = options.today ?? '2026-12-21';
  const historyStart = '2025-03-01';
  const now = Date.parse(`${today}T09:30:00Z`);
  const at = (/** @type {number} */ minutes) => new Date(now - minutes * 60000).toISOString();
  /** @param {AppId} app @param {string} device @param {string} profile @param {string} schedule @param {number} minutesAgo @param {Connection['last_failure']} [failure] @returns {Connection} */
  const connection = (app, device, profile, schedule, minutesAgo, failure = null) => ({
    connection_id: `c_${app}_${device.replaceAll(' ', '_').toLowerCase()}`,
    app,
    device_name: device,
    platform: device.startsWith('Mac') ? 'apple_desktop' : 'apple',
    profile_name: profile,
    schedule,
    connected_at: '2026-12-01T08:00:00.000Z',
    disconnected_at: null,
    last_upload_at: at(minutesAgo),
    last_failure: failure,
    days: 296,
    first_date: historyStart,
    last_date: today,
  });
  /** @type {CloudApps} */
  const overview = {
    account: { region: 'us', earliest_owner_date: historyStart },
    plan: {
      tier: 'included',
      source_app: 'health_md',
      active: true,
      quota_bytes: null,
      used_bytes: 1.2e9,
      apps: [{ app: 'health_md', active: true, expires_at: null }],
    },
    apps: [
      {
        app: 'health_md',
        used_bytes: 700e6,
        artifacts: 296,
        first_date: historyStart,
        last_date: today,
        connections: [
          connection(
            'health_md',
            'iPhone 17 Pro',
            'Daily to myself.md',
            'Every day at 07:00 · changed days only',
            12,
          ),
        ],
      },
      {
        app: 'whereday',
        used_bytes: 190e6,
        artifacts: 290,
        first_date: historyStart,
        last_date: addDays(today, -1),
        connections: [
          connection(
            'whereday',
            'iPhone 17 Pro',
            'Automatic export',
            'Daily · visits and outings',
            26 * 60,
            {
              reason: 'signed_out',
              at: at(60),
            },
          ),
        ],
      },
      {
        app: 'screentime_md',
        used_bytes: 310e6,
        artifacts: 340,
        first_date: historyStart,
        last_date: today,
        connections: [
          connection('screentime_md', 'iPhone 17 Pro', 'Scheduled export', 'Daily at 06:00', 34),
          connection(
            'screentime_md',
            'MacBook Pro',
            'Scheduled export',
            'Weekly on Monday',
            2 * 24 * 60,
          ),
        ],
      },
    ],
    pending_connections: [],
    manage_url: '/cloud/apps',
  };
  /** @type {Map<string, CloudJob>} */
  const jobs = new Map();
  /** @param {string} kind */
  const startJob = (kind, /** @type {DeleteNote[]} */ notes = []) => {
    /** @type {CloudJob} */
    const job = { job_id: `job_${kind}_${jobs.size + 1}`, status: 'accepted' };
    if (notes.length) job.notes = notes;
    jobs.set(job.job_id, job);
    return { ...job };
  };
  /** The steps each background delete still has to show, by job id (preview only). @type {Map<string, CloudJob['status'][]>} */
  const steps = new Map();
  /**
   * A delete's answer. Deleting everything goes on in the background, as a big delete does on
   * the server: running, then retrying until "Try again now" (the same selection again), then
   * completed. Every other delete finishes at once.
   * @param {DeleteSelection} selection @param {DeleteNote[]} notes @param {string} [owner]
   * @returns {CloudJob}
   */
  const deleteJob = (selection, notes, owner = '') => {
    if (selection.type !== 'all') return { ...startJob('delete', notes), status: 'completed' };
    const again = [...jobs.values()].find(
      (job) => job.kind === `delete_all${owner}` && !['completed', 'failed'].includes(job.status),
    );
    if (again) {
      again.status = 'running';
      steps.set(again.job_id, ['completed']);
      return { ...again };
    }
    const job = startJob('delete', notes);
    Object.assign(jobs.get(job.job_id) ?? {}, {
      kind: `delete_all${owner}`,
      status: 'running',
      accepted_at: new Date(now).toISOString(),
    });
    steps.set(job.job_id, ['retrying']);
    return { ...job, status: 'running' };
  };

  /** @param {string} jobId @returns {Promise<CloudJob>} */
  const readJob = async (jobId) => {
    const job = jobs.get(jobId);
    if (!job) throw new Error('No such job.');
    const left = steps.get(jobId);
    // A background delete moves one step per read and waits at "retrying" for a retry.
    if (left) job.status = left.shift() ?? job.status;
    else job.status = 'completed';
    if (job.status === 'completed') steps.delete(jobId);
    if (job.job_id.startsWith('job_export_')) {
      // A preview export has a part to show but no file: there's nothing real to download.
      Object.assign(job, {
        kind: 'export',
        files: 412,
        bytes: overview.plan.used_bytes,
        expires_at: new Date(now + 7 * 86400000).toISOString(),
        links_expire_at: new Date(now + 15 * 60000).toISOString(),
        parts: [{ part: 1, bytes: overview.plan.used_bytes, files: 413, url: '' }],
      });
    }
    return { ...job };
  };

  /** Jordan's home place (preview): picked from the most nights until Jordan chooses one. */
  const homeCandidates = [
    { id: 'place_home', name: 'Home', nights: 74 },
    { id: 'place_cabin', name: 'Lake cabin', nights: 9 },
    { id: 'place_parents', name: 'Parents’ house', nights: 4 },
  ];
  /** @type {string|null} */
  let homeSet = null;
  /** @returns {WheredayHome} */
  const home = () => {
    const place = homeCandidates.find((item) => item.id === (homeSet ?? 'place_home'));
    return {
      place: place ? { id: place.id, name: place.name } : null,
      source: homeSet ? 'set' : 'picked',
      candidates: structuredClone(homeCandidates),
    };
  };

  /** Jordan's sharing name, which the Sharing page can change. */
  let sharingName = /** @type {string} */ (people.jordan.name);
  const familyRoutes = createSyntheticFamily({ now });
  const sharing = createSyntheticSharing({
    now,
    disclosureVerified: (handle) => familyRoutes.disclosureVerified(handle),
  });
  return {
    synthetic: true,
    today,
    now,
    viewer: async () => ({
      id: people.jordan.id,
      name: sharingName,
      plan: 'Included with Health.md',
      since: historyStart,
      family: { id: 'fam_lee', name: 'Lee family', size: 5 },
    }),
    profile: async () => ({ name: sharingName }),
    setProfileName: async (name) => {
      const trimmed = name.trim();
      if (trimmed.length < 1 || trimmed.length > 40)
        throw new Error('A sharing name is 1 to 40 characters.');
      sharingName = trimmed;
      return { name: trimmed };
    },
    series: async ({ metric, owners, start, end }) => {
      const info = metrics.find((item) => item.metric === metric);
      const shape = shapes[metric];
      if (!info || !shape) throw new Error('This measure has no daily numbers.');
      if (owners.length > 6) throw new Error('Compare up to 6 people.');
      return {
        metric_id: metric,
        unit: null,
        series: owners.map((owner) => {
          if (owner !== null && !sharesWithViewer(owner, info.category)) return { owner, days: [] };
          const seed = owner ?? 'me';
          const first = owner === null ? historyStart : '2025-06-01';
          /** @type {{date:string,value:number,provisional?:boolean}[]} */
          const days = [];
          for (let date = start; date <= end; date = addDays(date, 1)) {
            const index = Math.round((Date.parse(date) - Date.parse(historyStart)) / day);
            // Sam's watch was away for five nights: a gap the charts must show, never a zero.
            const away =
              owner === 'h_sam' && date >= addDays(end, -18) && date <= addDays(end, -14);
            if (date < first || away || noise(`${seed}:${metric}:gap:${date}`) < shape.gap)
              continue;
            const wave =
              (Math.sin(index * 0.9 + seed.length) * 0.6 + Math.cos(index * 2.1) * 0.4) *
              (shape.invert ? -1 : 1);
            const jitter = noise(`${seed}:${metric}:${date}`) - 0.5;
            const bias = owner === null ? 0 : (noise(`${seed}:${metric}`) - 0.5) * shape.swing;
            days.push({
              date,
              value: Math.max(0, Math.round(shape.base + bias + shape.swing * (wave + jitter))),
            });
          }
          const latest = days.at(-1);
          if (provisionalLast.has(metric) && latest?.date === today) latest.provisional = true;
          return { owner, days };
        }),
      };
    },
    apps: async () => ({
      ...structuredClone(overview),
      delete_jobs: [...jobs.values()]
        .filter((job) => job.kind === 'delete_all' && !['completed', 'failed'].includes(job.status))
        .map((job) => ({
          job_id: job.job_id,
          status: job.status,
          selection_type: 'all',
          accepted_at: job.accepted_at ?? '',
        })),
    }),
    disconnect: async (connectionId) => {
      const found = overview.apps
        .flatMap((entry) => entry.connections)
        .find((item) => item.connection_id === connectionId);
      if (!found) throw new Error('No such connection.');
      found.disconnected_at ??= new Date(now).toISOString();
      found.last_failure = null;
      return structuredClone(overview);
    },
    exportData: async () => startJob('export'),
    deleteData: async (selection, { disconnect = false } = {}) => {
      if (disconnect && selection.type !== 'app')
        throw new Error('Only an app can be disconnected.');
      // Disconnect and delete: the app's connected devices are disconnected first.
      const unplugged =
        disconnect && selection.type === 'app'
          ? (overview.apps.find((entry) => entry.app === selection.app)?.connections ?? []).filter(
              (found) => !found.disconnected_at,
            )
          : [];
      for (const found of unplugged) {
        found.disconnected_at = new Date(now).toISOString();
        found.last_failure = null;
      }
      const disconnected = unplugged.length;
      // Deleting removes stored data at once; synthetic bytes shrink by the app's share.
      for (const entry of overview.apps)
        if (selection.type === 'all' || (selection.type === 'app' && selection.app === entry.app)) {
          if (selection.type === 'app' && selection.start_date) continue;
          overview.plan.used_bytes -= entry.used_bytes;
          entry.used_bytes = 0;
          entry.artifacts = 0;
          entry.first_date = null;
          entry.last_date = null;
        }
      const ranged =
        selection.type === 'dates' || Boolean(selection.type === 'app' && selection.start_date);
      const job = deleteJob(
        selection,
        (ranged ? deleteNotes({ dates: true }) : []).filter(
          (note) => !(disconnect && note === 'may_resend'),
        ),
      );
      return disconnect ? { ...job, disconnected_connections: disconnected } : job;
    },
    deleteAccount: async () => ({ state: 'running', error: null }),
    consentNotice: async () => ({
      version: noticeVersion,
      status: noticeStatus,
      title: noticeTitle,
      sections: structuredClone([...noticeSections]),
    }),
    job: readJob,
    wheredayHome: async () => home(),
    setWheredayHome: async (placeId) => {
      if (!homeCandidates.some((item) => item.id === placeId)) throw new Error('Not found.');
      homeSet = placeId;
      return home();
    },
    resetWheredayHome: async () => {
      homeSet = null;
      return home();
    },
    ...sharing,
    ...familyRoutes,
    ...createSyntheticAccess({ now, today }),
    ...createSyntheticAgents({ now }),
    withdrawConsent: async (input) => {
      const result = await familyRoutes.withdrawConsent(input);
      // Withdrawing consent to sharing stops every share of the child's data at once.
      if (input.purpose === 'disclosure') await sharing.stopAllSharing(input.child);
      return result;
    },
    deleteChildData: async (child, selection) => {
      familyRoutes.mayDeleteChild(child);
      const ranged =
        selection.type === 'dates' || Boolean(selection.type === 'app' && selection.start_date);
      return deleteJob(selection, ranged ? deleteNotes({ dates: true }) : [], `:${child}`);
    },
    childJob: async (child, jobId) => {
      familyRoutes.mayDeleteChild(child);
      if (!jobs.get(jobId)?.kind?.endsWith(`:${child}`)) throw new Error('Not found.');
      return readJob(jobId);
    },
    invitePreview: async (token) =>
      familyRoutes.familyInvitePreview(token) ?? sharing.invitePreview(token),
    acceptInvite: async (token, body) =>
      familyRoutes.familyInvitePreview(token)
        ? familyRoutes.acceptFamilyInvite(token, body)
        : sharing.acceptInvite(token),
  };
}
