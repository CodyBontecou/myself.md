/* Synthetic stand-in for the sharing routes (docs/cloud/sharing-api.md): the same JSON shapes,
   per-viewer handles instead of account ids, no lookup by email. Intents are kept like the owner
   store keeps them, and the grid and effective access come from the same core functions, over a
   made-up catalog for the canvas family. */
import { parseDataShare } from '../../core/data-share.js';
import { shareCategories } from '../../core/metric-registry.js';
import {
  effectiveAccess,
  intentNarrows,
  intentSelectsNothing,
  materializeShare,
  parseShareIntent,
  shareGridRow,
} from '../../core/share-intent.js';

/** @typedef {import('../../core/share-intent.js').ShareIntent} CoreIntent */
/** @typedef {import('../../core/share-intent.js').CategoryState} CategoryState */
/** @typedef {import('../../core/metric-registry.js').ShareCategory} ShareCategory */
/** @typedef {import('../../core/data-share.js').SensitiveClass} SensitiveClass */
/** A person as every route returns one: a per-viewer handle, never an account id. @typedef {{id:string,name:string|null,initial:string|null}} Person */
/** @typedef {Record<ShareCategory, CategoryState>} Grid */
/** Intent on the wire (core/share-intent.js in snake_case, without the audience). @typedef {{what:{type:'all'}|{type:'some',categories:ShareCategory[],metric_ids:string[]},sensitive:SensitiveClass[],from:string|null,until:string|null,detail:'summary'|'full',bulk_download:boolean}} WireIntent */
/** @typedef {{type:'person',person:Person}|{type:'family',family:{id:string,name:string|null,size:number}}} Audience */
/** @typedef {{share_id:string,audience:Audience,intent:WireIntent,revision:number,pending:boolean,grid:Grid}} Share */
/** @typedef {{invite_id:string,intent:WireIntent,created:string,expires:string,status:'open'|'accepted'|'not_accepted'|'expired'}} ShareInvite */
/** GET /api/cloud/shares. @typedef {{shares:Share[],invites:ShareInvite[],effective:{person:Person,categories:Grid,share_ids:string[]}[],categories:{id:ShareCategory,label:string,sensitive:SensitiveClass|null}[]}} Shares */
/** GET /api/cloud/contacts. @typedef {{people:(Person&{family:boolean,sharing:'none'|'you_share'|'shares_with_you'|'both'})[]}} Contacts */
/** GET /api/cloud/shared-with-me entry. @typedef {{person:Person,categories:Grid,expires:string|null,via:('family'|'person')[],hidden:boolean}} Incoming */
/** GET /api/cloud/invites/:token for a share invite. @typedef {{kind:'share',from:Person,categories:Grid,labels:Shares['categories'],expires:string}} InvitePreview */
/** PUT /api/cloud/shares audience. @typedef {{type:'person',person:string}|{type:'family'}} AudienceChoice */

const owner = 'acct_jordan';
/** The viewer as their own contacts list shows them to a ward's guardian. */
const self = { account: owner, handle: 'h_jordan', name: 'Jordan', family: true, guardian: null };
const family = { id: 'fam_lee', name: 'Lee family', size: 5 };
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
  initial: entry.name?.slice(0, 1) ?? null,
});

/** @param {Partial<Grid>} on @returns {Grid} */
function grid(on) {
  return /** @type {Grid} */ (
    Object.fromEntries(shareCategories.map((c) => [c.id, on[c.id] ?? 'off']))
  );
}
/** Who shares with Jordan (the viewer), from the canvas. */
const incoming = [
  {
    handle: 'h_riley',
    categories: grid({ sleep: 'all', activity: 'all', screen_time: 'all' }),
    expires: null,
    via: /** @type {('family'|'person')[]} */ (['family', 'person']),
  },
  {
    handle: 'h_sam',
    categories: grid({ sleep: 'all' }),
    expires: null,
    via: /** @type {('family'|'person')[]} */ (['family']),
  },
  {
    handle: 'h_casey',
    categories: grid({ activity: 'all', sleep: 'all' }),
    expires: null,
    via: /** @type {('family'|'person')[]} */ (['family']),
  },
  {
    handle: 'h_morgan',
    categories: grid({ activity: 'some' }),
    expires: '2027-01-31T00:00:00Z',
    via: /** @type {('family'|'person')[]} */ (['person']),
  },
];
/** Whether an owner (by handle) shares a category with the viewer. Unknown handles share nothing.
 * @param {string} handle @param {ShareCategory} category */
export function sharesWithViewer(handle, category) {
  return (
    incoming.find((entry) => entry.handle === handle)?.categories[category] !== undefined &&
    incoming.find((entry) => entry.handle === handle)?.categories[category] !== 'off'
  );
}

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

/** A route error with the server's status and message. */
class SharingError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** @param {boolean} out @param {string} handle @returns {Contacts['people'][number]['sharing']} */
function sharingRelation(out, handle) {
  const back = incoming.some((item) => item.handle === handle);
  return out && back ? 'both' : out ? 'you_share' : back ? 'shares_with_you' : 'none';
}

/**
 * @param {{now:number, disclosureVerified:(handle:string)=>boolean}} options `disclosureVerified`
 *   says whether a ward's guardian consent to sharing is verified (the family routes own it).
 */
export function createSyntheticSharing({ now, disclosureVerified }) {
  /** Keyed by audience: `family` or the account id. @type {Map<string,{shareId:string,intent:WireIntent,revision:number}>} */
  const jordanStored = new Map([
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
  /** Each owner's shares and open invites: Jordan's own, and Ava's, which Jordan manages as guardian.
   * Ava shares nothing: her guardian's consent to sharing isn't verified. */
  const stores = new Map([
    [owner, { stored: jordanStored, invites: /** @type {ShareInvite[]} */ ([]) }],
    [
      'acct_ava',
      {
        stored: /** @type {typeof jordanStored} */ (new Map()),
        invites: /** @type {ShareInvite[]} */ ([]),
      },
    ],
  ]);
  /** The account `?owner=<handle>` names: the viewer, or one of their wards (404 otherwise).
   * @param {string|undefined} handle */
  const storeOf = (handle) => {
    const account = handle
      ? accounts.find((entry) => entry.handle === handle && entry.guardian === owner)?.account
      : owner;
    const store = account ? stores.get(account) : undefined;
    if (!account || !store) throw new SharingError(404, 'Not found.');
    return { account, handle: handle ?? null, ...store };
  };
  /** Who an owner can share with, as the viewer's handles: a ward sees the viewer, not themself. @param {string} account */
  const peopleOf = (account) => [self, ...accounts].filter((entry) => entry.account !== account);
  /** Widening a ward's sharing needs the guardian's verified consent to sharing.
   * @param {{account:string,handle:string|null}} store */
  const needConsent = (store) => {
    if (store.account !== owner && store.handle && !disclosureVerified(store.handle))
      throw new SharingError(
        403,
        'A guardian’s verified consent is needed before this child shares anything.',
      );
  };
  /** Owners the viewer hid from their own view. @type {Set<string>} */
  const hidden = new Set();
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
  /** @param {string|undefined} [handle] @returns {Shares} */
  const list = (handle) => {
    const { account: ownerAccount, stored, invites } = storeOf(handle);
    const known = peopleOf(ownerAccount);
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
        owner: ownerAccount,
        revision: entry.revision,
        catalog,
      });
      const parsed = document ? parseDataShare(document) : null;
      if (parsed) documents.push(parsed);
      const who = known.find((item) => item.account === key);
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
      invites: structuredClone(invites),
      effective: effectiveAccess(ownerAccount, documents, directory, catalog, now * 1000).flatMap(
        (entry) => {
          const who = known.find((item) => item.account === entry.viewer);
          return who
            ? [{ person: personOf(who), categories: entry.categories, share_ids: entry.shareIds }]
            : [];
        },
      ),
      categories: shareCategories.map(({ id, label, sensitive }) => ({ id, label, sensitive })),
    };
  };
  return {
    /** @param {string} [handle] A ward's handle, to act as their guardian. */
    shares: async (handle) => list(handle),
    /** @param {string} [handle] @returns {Promise<Contacts>} */
    contacts: async (handle) => {
      const store = storeOf(handle);
      if (store.account !== owner)
        // A child under the consent age receives and shares within their own family only.
        return {
          people: peopleOf(store.account)
            .filter((entry) => entry.family)
            .map((entry) =>
              Object.assign(personOf(entry), {
                family: true,
                sharing: store.stored.has(entry.account)
                  ? /** @type {const} */ ('you_share')
                  : /** @type {const} */ ('none'),
              }),
            ),
        };
      const { stored } = store;
      const people = accounts
        .filter(
          (entry) =>
            entry.family ||
            sharingRelation(stored.has(entry.account), entry.handle) !== 'none' ||
            entry.name === null,
        )
        .map((entry) =>
          Object.assign(personOf(entry), {
            family: entry.family,
            sharing:
              entry.name === null
                ? 'shares_with_you'
                : sharingRelation(stored.has(entry.account), entry.handle),
          }),
        );
      return {
        people: [
          ...people.filter((entry) => entry.name !== null),
          ...people.filter((entry) => entry.name === null),
        ],
      };
    },
    /** @returns {Promise<{owners:Incoming[]}>} */
    sharedWithMe: async () => ({
      owners: incoming.flatMap((entry) => {
        const who = accounts.find((item) => item.handle === entry.handle);
        return who
          ? [
              {
                person: personOf(who),
                categories: entry.categories,
                expires: entry.expires,
                via: entry.via,
                hidden: hidden.has(entry.handle),
              },
            ]
          : [];
      }),
    }),
    /** @param {string} handle @param {boolean} value */
    setHidden: async (handle, value) => {
      if (value) hidden.add(handle);
      else hidden.delete(handle);
    },
    /** @param {string} token @returns {Promise<InvitePreview>} */
    invitePreview: async (token) => {
      if (token !== 'synthetic-share-invite')
        throw new Error('This invite has expired or was already used.');
      const morgan = accounts.find((entry) => entry.handle === 'h_morgan');
      if (!morgan) throw new Error('No such invite.');
      return {
        kind: 'share',
        from: personOf(morgan),
        categories: grid({ activity: 'all', sleep: 'all' }),
        labels: list().categories,
        expires: new Date(now + 5 * 86400000).toISOString(),
      };
    },
    /** @param {string} token */
    acceptInvite: async (token) => {
      if (token !== 'synthetic-share-invite')
        throw new Error('This invite can’t be used with your account.');
      return { status: /** @type {const} */ ('accepted') };
    },
    /** "None" deletes; anything else creates or replaces.
     * @param {AudienceChoice} audience @param {WireIntent} intent @param {string} [handle] */
    saveShare: async (audience, intent, handle) => {
      const store = storeOf(handle);
      const { stored } = store;
      const key =
        audience.type === 'family'
          ? 'family'
          : peopleOf(store.account).find((entry) => entry.handle === audience.person)?.account;
      if (!key) throw new Error('Choose someone from your people.');
      const core = toCore(
        intent,
        key === 'family'
          ? { type: 'family', familyId: family.id }
          : { type: 'person', account: key },
      );
      const existing = stored.get(key);
      const audienceOf = /** @type {CoreIntent['audience']} */ (core.audience);
      if (
        !intentSelectsNothing(core) &&
        !intentNarrows(existing ? toCore(existing.intent, audienceOf) : null, core)
      )
        needConsent(store);
      if (intentSelectsNothing(core)) stored.delete(key);
      else
        stored.set(key, {
          shareId: existing?.shareId ?? `share_${key}`,
          intent,
          revision: (existing?.revision ?? 0) + 1,
        });
      return list(handle);
    },
    /** @param {WireIntent} intent @param {string} [handle] */
    createShareInvite: async (intent, handle) => {
      const store = storeOf(handle);
      const { invites } = store;
      toCore(intent, { type: 'person', account: 'acct_invite' });
      needConsent(store);
      const invite = {
        invite_id: `inv_${invites.length + 1}`,
        intent,
        created: new Date(now).toISOString(),
        expires: new Date(now + 7 * 86400000).toISOString(),
        status: /** @type {const} */ ('open'),
      };
      invites.push(invite);
      return {
        ...list(handle),
        invite: {
          invite_id: invite.invite_id,
          link: `${/** @type {{location?:{origin:string}}} */ (globalThis).location?.origin ?? ''}/dashboard/invite#[INVITE CODE ${invites.length}]`,
          expires: invite.expires,
        },
      };
    },
    /** @param {string} inviteId @param {string} [handle] */
    withdrawInvite: async (inviteId, handle) => {
      const { invites } = storeOf(handle);
      const index = invites.findIndex((invite) => invite.invite_id === inviteId);
      if (index >= 0) invites.splice(index, 1);
      return list(handle);
    },
    /** @param {string} shareId @param {string} [handle] */
    revokeShare: async (shareId, handle) => {
      const { stored } = storeOf(handle);
      const key = [...stored].find(([, entry]) => entry.shareId === shareId)?.[0];
      if (key) stored.delete(key);
      return list(handle);
    },
    /** @param {string} [handle] */
    stopAllSharing: async (handle) => {
      const { stored, invites } = storeOf(handle);
      stored.clear();
      invites.length = 0;
      return list(handle);
    },
  };
}
