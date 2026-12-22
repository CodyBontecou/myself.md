/* The web app reads through one CloudSource. The synthetic source below stands in for the Read API
   (docs/cloud/read-api.md) and the Apps and storage API (docs/cloud/storage-api.md) with the canvas
   family until the live source is wired. It holds no real person's data. Shapes that already exist
   on the server (CloudApps, CloudJob) are copied field for field from storage-api.md. */

/** @typedef {'health_md'|'whereday'|'screentime_md'} AppId */
/** @typedef {'7d'|'30d'|'1y'|'all'} RangeId */
/** @typedef {{id:string,name:string,age:number|null,relation:'self'|'family'|'outside'}} Person */
/** @typedef {{id:string,name:string,plan:string,since:string,family:{id:string,name:string,size:number}|null}} Viewer */
/** @typedef {{date:string,value:number|null}} DayValue */
/** @typedef {{owner:string,metric:string,label:string,app:AppId,unit:'minutes',per:'night'|'day',days:DayValue[]}} Series */
/** @typedef {'signed_out'|'disconnected'|'wrong_app'|'storage_full'|'plan_inactive'|'app_plan_inactive'} FailureReason */
/** @typedef {{connection_id:string,app:AppId,device_name:string,platform:string,profile_name:string,schedule:string,connected_at:string,disconnected_at:string|null,last_upload_at:string|null,last_failure:{reason:FailureReason,at:string}|null,days:number,first_date:string|null,last_date:string|null}} Connection */
/** @typedef {{app:AppId,used_bytes:number,artifacts:number,first_date:string|null,last_date:string|null,connections:Connection[]}} StoredApp */
/** @typedef {{tier:'included'|'plus'|'none',source_app:AppId|null,active:boolean,quota_bytes:number|null,used_bytes:number,apps:{app:AppId,active:boolean,expires_at:string|null}[]}} Plan */
/** GET /api/cloud/apps. @typedef {{account:{region:'eu'|'us',earliest_owner_date:string|null}|null,plan:Plan,apps:StoredApp[],pending_connections:Connection[],manage_url:string}} CloudApps */
/** GET /api/cloud/jobs/:id. @typedef {{job_id:string,status:'accepted'|'running'|'completed'|'failed',download_url?:string}} CloudJob */
/** POST /api/cloud/delete selection. @typedef {{type:'all'}|{type:'app',app:AppId,start_date?:string,end_date?:string}|{type:'dates',start_date:string,end_date:string}} DeleteSelection */
/** @typedef {import('./synthetic-sharing.js').Shares} Shares */
/** @typedef {import('./synthetic-sharing.js').WireIntent} WireIntent */
/** @typedef {{owner:Person,categories:string[],expiresAt:string|null}} IncomingShare */
/** @typedef {{id:string,text:string,apps:AppId[],basis:string}} Insight */
/**
 * @typedef {{
 *   synthetic:boolean,
 *   today:string,
 *   now:number,
 *   viewer:()=>Promise<Viewer>,
 *   series:(input:{owner:string,metric:string,start:string,end:string})=>Promise<Series>,
 *   apps:()=>Promise<CloudApps>,
 *   disconnect:(connectionId:string)=>Promise<CloudApps>,
 *   exportData:()=>Promise<CloudJob>,
 *   deleteData:(selection:DeleteSelection)=>Promise<CloudJob>,
 *   deleteAccount:()=>Promise<CloudJob>,
 *   job:(jobId:string)=>Promise<CloudJob>,
 *   shares:()=>Promise<Shares>,
 *   contacts:()=>Promise<import('./synthetic-sharing.js').Contacts>,
 *   saveShare:(audience:import('./synthetic-sharing.js').AudienceChoice,intent:WireIntent)=>Promise<Shares>,
 *   createShareInvite:(intent:WireIntent)=>Promise<{invite_id:string,link:string,expires:string}>,
 *   withdrawInvite:(inviteId:string)=>Promise<Shares>,
 *   revokeShare:(shareId:string)=>Promise<Shares>,
 *   stopAllSharing:()=>Promise<Shares>,
 *   sharedWithMe:()=>Promise<IncomingShare[]>,
 *   insights:(input:{limit:number})=>Promise<Insight[]>,
 * }} CloudSource
 */

import { createSyntheticSharing } from './synthetic-sharing.js';

/** Metrics on the Me page, one per app. Ids are placeholders until the metric registry names them. */
export const strandMetrics = /** @type {const} */ ([
  { metric: 'sleep_duration', label: 'Sleep', app: 'health_md', per: 'night' },
  { metric: 'time_away_from_home', label: 'Away from home', app: 'whereday', per: 'day' },
  { metric: 'screen_time_total', label: 'Screen time', app: 'screentime_md', per: 'day' },
]);

const day = 86400000;
/** @param {string} date @param {number} offset */
export function addDays(date, offset) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + offset * day).toISOString().slice(0, 10);
}

/** Stable pseudo-random number in [0, 1) for a key. @param {string} key */
function noise(key) {
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return ((hash >>> 0) % 10000) / 10000;
}

/** @type {Record<string, {base:number,swing:number,gap:number}>} */
const shapes = {
  sleep_duration: { base: 425, swing: 55, gap: 0.06 },
  time_away_from_home: { base: 200, swing: 120, gap: 0.04 },
  screen_time_total: { base: 228, swing: 70, gap: 0.03 },
};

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
  const startJob = (kind) => {
    /** @type {CloudJob} */
    const job = { job_id: `job_${kind}_${jobs.size + 1}`, status: 'accepted' };
    jobs.set(job.job_id, job);
    return { ...job };
  };
  return {
    synthetic: true,
    today,
    now,
    viewer: async () => ({
      id: people.jordan.id,
      name: people.jordan.name,
      plan: 'Included with Health.md',
      since: historyStart,
      family: { id: 'fam_lee', name: 'Lee family', size: 5 },
    }),
    series: async ({ owner, metric, start, end }) => {
      const info = strandMetrics.find((item) => item.metric === metric);
      const shape = shapes[metric];
      if (!info || !shape) throw new Error(`Unknown metric: ${metric}`);
      /** @type {DayValue[]} */
      const days = [];
      for (let date = start; date <= end; date = addDays(date, 1)) {
        const index = Math.round((Date.parse(date) - Date.parse(historyStart)) / day);
        const missing = date < historyStart || noise(`${owner}:${metric}:gap:${date}`) < shape.gap;
        const wave = Math.sin(index * 0.9) * 0.6 + Math.cos(index * 2.1) * 0.4;
        const jitter = noise(`${owner}:${metric}:${date}`) - 0.5;
        days.push({
          date,
          value: missing
            ? null
            : Math.max(0, Math.round(shape.base + shape.swing * (wave + jitter))),
        });
      }
      return {
        owner,
        metric,
        label: info.label,
        app: info.app,
        unit: 'minutes',
        per: info.per,
        days,
      };
    },
    apps: async () => structuredClone(overview),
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
    deleteData: async (selection) => {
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
      return startJob('delete');
    },
    deleteAccount: async () => startJob('account'),
    job: async (jobId) => {
      const job = jobs.get(jobId);
      if (!job) throw new Error('No such job.');
      job.status = 'completed';
      return { ...job };
    },
    ...createSyntheticSharing({ now }),
    sharedWithMe: async () => [
      { owner: people.riley, categories: ['Sleep', 'Steps', 'Screen time'], expiresAt: null },
      { owner: people.sam, categories: ['Sleep'], expiresAt: null },
      { owner: people.casey, categories: ['Steps', 'Sleep'], expiresAt: null },
    ],
    insights: async ({ limit }) =>
      [
        {
          id: 'ins_late_phone_sleep',
          text: 'On nights after more than an hour of phone use past 11 pm, you slept 40 minutes less.',
          apps: /** @type {AppId[]} */ (['health_md', 'screentime_md']),
          basis: 'Based on 9 of the last 30 nights · 18 records cited',
        },
        {
          id: 'ins_away_steps',
          text: 'Days with more than 3 hours away from home averaged 4,100 more steps.',
          apps: /** @type {AppId[]} */ (['whereday', 'health_md']),
          basis: 'Based on 30 days · 60 records cited',
        },
      ].slice(0, limit),
  };
}
