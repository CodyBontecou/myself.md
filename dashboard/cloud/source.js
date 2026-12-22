/* The web app reads through one CloudSource. Until the Read API (docs/cloud/read-api.md) and the
   account/app API (docs/cloud/app-api.md) land, the synthetic source below stands in for them with
   the canvas family. It holds no real person's data. */

/** @typedef {'health_md'|'whereday'|'screentime_md'} AppId */
/** @typedef {'7d'|'30d'|'1y'|'all'} RangeId */
/** @typedef {{id:string,name:string,age:number|null,relation:'self'|'family'|'outside'}} Person */
/** @typedef {{id:string,name:string,plan:string,since:string,family:{id:string,name:string,size:number}|null}} Viewer */
/** @typedef {{date:string,value:number|null}} DayValue */
/** @typedef {{owner:string,metric:string,label:string,app:AppId,unit:'minutes',per:'night'|'day',days:DayValue[]}} Series */
/** @typedef {{name:string,lastUploadAt:string,status:'ok'|'signed_out'|'storage_full'}} Device */
/** @typedef {{app:AppId,bytes:number,devices:Device[]}} AppUploads */
/** @typedef {{apps:AppUploads[],usedBytes:number,includedBytes:number|null}} Uploads */
/** @typedef {{id:string,audience:{type:'person',person:Person}|{type:'family',name:string},categories:string[],expiresAt:string|null}} OutgoingShare */
/** @typedef {{owner:Person,categories:string[],expiresAt:string|null}} IncomingShare */
/** @typedef {{id:string,text:string,apps:AppId[],basis:string}} Insight */
/**
 * @typedef {{
 *   synthetic:boolean,
 *   today:string,
 *   now:number,
 *   viewer:()=>Promise<Viewer>,
 *   series:(input:{owner:string,metric:string,start:string,end:string})=>Promise<Series>,
 *   uploads:()=>Promise<Uploads>,
 *   sharesOut:()=>Promise<OutgoingShare[]>,
 *   sharedWithMe:()=>Promise<IncomingShare[]>,
 *   insights:(input:{limit:number})=>Promise<Insight[]>,
 * }} CloudSource
 */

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
    uploads: async () => ({
      apps: [
        {
          app: 'health_md',
          bytes: 700e6,
          devices: [
            { name: 'iPhone', lastUploadAt: at(12), status: 'ok' },
            { name: 'Apple Watch', lastUploadAt: at(12), status: 'ok' },
          ],
        },
        {
          app: 'whereday',
          bytes: 190e6,
          devices: [{ name: 'iPhone', lastUploadAt: at(60), status: 'ok' }],
        },
        {
          app: 'screentime_md',
          bytes: 310e6,
          devices: [
            { name: 'iPhone', lastUploadAt: at(34), status: 'ok' },
            { name: 'Mac', lastUploadAt: at(2 * 24 * 60), status: 'ok' },
          ],
        },
      ],
      usedBytes: 1.2e9,
      includedBytes: null,
    }),
    sharesOut: async () => [
      {
        id: 'share_family',
        audience: { type: 'family', name: 'Lee family' },
        categories: ['Sleep', 'Activity'],
        expiresAt: null,
      },
      {
        id: 'share_morgan',
        audience: { type: 'person', person: people.morgan },
        categories: ['Activity'],
        expiresAt: '2027-03-01T00:00:00Z',
      },
    ],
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
