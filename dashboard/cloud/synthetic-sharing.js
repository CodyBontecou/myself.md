/* Synthetic stand-in for the sharing routes (docs/cloud/sharing-api.md): the same JSON shapes,
   per-viewer handles instead of account ids, no lookup by email. Intents are kept like the owner
   store keeps them, and the grid and effective access come from the same core functions, over a
   made-up catalog for the canvas family. */
import { parseDataShare } from '../../core/data-share.js';
import { shareCategories } from '../../core/metric-registry.js';
import {
  effectiveAccess,
  intentSelectsNothing,
  materializeShare,
  parseShareIntent,
  shareGridRow,
} from '../../core/share-intent.js';

/** @typedef {import('../../core/share-intent.js').ShareIntent} CoreIntent */
/** @typedef {import('../../core/share-intent.js').CategoryState} CategoryState */
/** @typedef {import('../../core/metric-registry.js').ShareCategory} ShareCategory */
/** @typedef {import('../../core/data-share.js').SensitiveClass} SensitiveClass */
/** A person as every route returns one: a per-viewer handle, never an account id. @typedef {{id:string,name:string|null,initial:string}} Person */
/** @typedef {Record<ShareCategory, CategoryState>} Grid */
/** Intent on the wire (core/share-intent.js in snake_case, without the audience). @typedef {{what:{type:'all'}|{type:'some',categories:ShareCategory[],metric_ids:string[]},sensitive:SensitiveClass[],from:string|null,until:string|null,detail:'summary'|'full',bulk_download:boolean}} WireIntent */
/** @typedef {{type:'person',person:Person}|{type:'family',family:{id:string,name:string}}} Audience */
/** @typedef {{share_id:string,audience:Audience,intent:WireIntent,revision:number,pending:boolean,grid:Grid}} Share */
/** @typedef {{invite_id:string,intent:WireIntent,expires:string,status:'open'|'accepted'|'not_accepted'|'expired',link?:string}} ShareInvite */
/** GET /api/cloud/shares. @typedef {{shares:Share[],invites:ShareInvite[],effective:{person:Person,categories:Grid,share_ids:string[]}[],categories:{id:ShareCategory,label:string,sensitive:SensitiveClass|null}[]}} Shares */
/** GET /api/cloud/contacts. @typedef {{people:(Person&{family:boolean})[]}} Contacts */
/** PUT /api/cloud/shares audience. @typedef {{type:'person',person:string}|{type:'family'}} AudienceChoice */

const owner = 'acct_jordan';
const family = { id: 'fam_lee', name: 'Lee family' };
const catalog = [
  ...[
    'steps',
    'active_energy',
    'sleep_core',
    'sleep_deep',
    'resting_heart_rate',
    'heart_rate_avg',
    'bmi',
    'body_fat',
    'dietary_energy',
    'mindful_minutes',
    'workouts',
    'menstrual_flow',
  ].map((id) => `healthmd.healthkit_records#metric:${id}`),
  'whereday.visits#visit',
  'screentime.md.device-day#app',
];
/** Accounts behind the handles. Only the synthetic source ever sees these ids. */
const accounts = [
  { account: 'acct_riley', handle: 'h_riley', name: 'Riley', family: true, guardian: null },
  { account: 'acct_casey', handle: 'h_casey', name: 'Casey', family: true, guardian: null },
  { account: 'acct_sam', handle: 'h_sam', name: 'Sam', family: true, guardian: null },
  { account: 'acct_ava', handle: 'h_ava', name: 'Ava', family: true, guardian: owner },
  { account: 'acct_morgan', handle: 'h_morgan', name: 'Morgan', family: false, guardian: null },
  { account: 'acct_blake', handle: 'h_blake', name: null, family: false, guardian: null },
];
/** @param {(typeof accounts)[number]} entry @returns {Person} */
const personOf = (entry) => ({
  id: entry.handle,
  name: entry.name,
  initial: (entry.name ?? '?').slice(0, 1),
});

/** @param {WireIntent} value @param {CoreIntent['audience']} audience @returns {CoreIntent} */
function toCore(value, audience) {
  return parseShareIntent({
    audience,
    what:
      value.what.type === 'all'
        ? { type: 'all' }
        : { type: 'some', categories: value.what.categories, metricIds: value.what.metric_ids },
    sensitive: value.sensitive,
    from: value.from,
    until: value.until,
    detail: value.detail,
    bulkDownload: value.bulk_download,
  });
}

/** @param {Partial<WireIntent>} fields @returns {WireIntent} */
function wire(fields) {
  return {
    what: { type: 'some', categories: [], metric_ids: [] },
    sensitive: [],
    from: null,
    until: null,
    detail: 'summary',
    bulk_download: false,
    ...fields,
  };
}

/** @param {{now:number}} clock */
export function createSyntheticSharing({ now }) {
  /** Keyed by audience: `family` or the account id. @type {Map<string,{shareId:string,intent:WireIntent,revision:number}>} */
  const stored = new Map([
    [
      'family',
      {
        shareId: 'share_family',
        revision: 1,
        intent: wire({ what: { type: 'some', categories: ['activity', 'sleep'], metric_ids: [] } }),
      },
    ],
    [
      'acct_riley',
      {
        shareId: 'share_riley',
        revision: 3,
        intent: wire({ what: { type: 'all' }, sensitive: ['location'] }),
      },
    ],
    [
      'acct_morgan',
      {
        shareId: 'share_morgan',
        revision: 1,
        intent: wire({
          what: { type: 'some', categories: ['activity'], metric_ids: [] },
          until: '2027-03-01T00:00:00Z',
        }),
      },
    ],
  ]);
  /** @type {ShareInvite[]} */
  const invites = [];
  const directory = new Map([
    [owner, { familyId: family.id, guardian: null, consentAgeReached: true }],
    ...accounts.map(
      (entry) =>
        /** @type {const} */ ([
          entry.account,
          {
            familyId: entry.family ? family.id : null,
            guardian: entry.guardian,
            consentAgeReached: !entry.guardian,
          },
        ]),
    ),
  ]);
  /** @returns {Shares} */
  const list = () => {
    /** @type {Share[]} */
    const shares = [];
    /** @type {import('../../core/data-share.js').DataShare[]} */
    const documents = [];
    for (const [key, entry] of stored) {
      const audience =
        key === 'family'
          ? /** @type {const} */ ({ type: 'family', familyId: family.id })
          : /** @type {const} */ ({ type: 'person', account: key });
      const document = materializeShare(toCore(entry.intent, audience), {
        shareId: entry.shareId,
        owner,
        revision: entry.revision,
        catalog,
      });
      const parsed = document ? parseDataShare(document) : null;
      if (parsed) documents.push(parsed);
      const who = accounts.find((item) => item.account === key);
      shares.push({
        share_id: entry.shareId,
        audience: who ? { type: 'person', person: personOf(who) } : { type: 'family', family },
        intent: entry.intent,
        revision: entry.revision,
        pending: parsed === null,
        grid: parsed
          ? shareGridRow(parsed, catalog)
          : /** @type {Grid} */ (Object.fromEntries(shareCategories.map((c) => [c.id, 'off']))),
      });
    }
    return {
      shares,
      invites: invites.map((invite) => ({ ...invite })),
      effective: effectiveAccess(owner, documents, directory, catalog, now * 1000).flatMap(
        (entry) => {
          const who = accounts.find((item) => item.account === entry.viewer);
          return who
            ? [{ person: personOf(who), categories: entry.categories, share_ids: entry.shareIds }]
            : [];
        },
      ),
      categories: shareCategories.map(({ id, label, sensitive }) => ({ id, label, sensitive })),
    };
  };
  /** @param {string} shareId */
  const keyOfShare = (shareId) =>
    [...stored].find(([, entry]) => entry.shareId === shareId)?.[0] ?? null;
  return {
    shares: async () => list(),
    /** @returns {Promise<Contacts>} */
    contacts: async () => ({
      people: accounts
        .filter((entry) => entry.family || stored.has(entry.account) || entry.name === null)
        .map((entry) => Object.assign(personOf(entry), { family: entry.family })),
    }),
    /** "None" deletes; anything else creates or replaces. @param {AudienceChoice} audience @param {WireIntent} intent */
    saveShare: async (audience, intent) => {
      const key =
        audience.type === 'family'
          ? 'family'
          : accounts.find((entry) => entry.handle === audience.person)?.account;
      if (!key) throw new Error('Choose someone from your people.');
      const core = toCore(
        intent,
        key === 'family'
          ? { type: 'family', familyId: family.id }
          : { type: 'person', account: key },
      );
      const existing = stored.get(key);
      if (intentSelectsNothing(core)) stored.delete(key);
      else
        stored.set(key, {
          shareId: existing?.shareId ?? `share_${key}`,
          intent,
          revision: (existing?.revision ?? 0) + 1,
        });
      return list();
    },
    /** @param {WireIntent} intent */
    createShareInvite: async (intent) => {
      toCore(intent, { type: 'person', account: 'acct_invite' });
      const invite = {
        invite_id: `inv_${invites.length + 1}`,
        intent,
        expires: new Date(now + 7 * 86400000).toISOString(),
        status: /** @type {const} */ ('open'),
      };
      invites.push(invite);
      return {
        invite_id: invite.invite_id,
        link: `https://myself.md/invite/[INVITE CODE ${invites.length}]`,
        expires: invite.expires,
      };
    },
    /** @param {string} inviteId */
    withdrawInvite: async (inviteId) => {
      const index = invites.findIndex((invite) => invite.invite_id === inviteId);
      if (index >= 0) invites.splice(index, 1);
      return list();
    },
    /** @param {string} shareId */
    revokeShare: async (shareId) => {
      const key = keyOfShare(shareId);
      if (key) stored.delete(key);
      return list();
    },
    stopAllSharing: async () => {
      stored.clear();
      invites.length = 0;
      return list();
    },
  };
}
