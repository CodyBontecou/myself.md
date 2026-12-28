// Sharing routes for the web pages and agents (docs/cloud/sharing-api.md): names, contacts,
// shares and invites, shared with me, reads and daily series, and the access log.
//
// Every decision about access is made in the owner's CloudStore (sharing-store.js, read.js);
// this file maps signed-in callers, opaque per-viewer handles and snake_case JSON onto it.
// People are never shown by account id, and nothing here can tell a stranger whether an account
// exists.
import { hostFor, linkOrigin } from '../../server/hosts.js';
import { z } from 'zod';
import { dailyUnit } from '../../core/daily-units.js';
import { combineDaily, dailyName, shiftDate } from '../../core/daily-names.js';
/** @typedef {import('../../core/daily-names.js').DailyItem} DailyItem */
import { sorted } from '../../core/collections.js';
import { shareCategories } from '../../core/metric-registry.js';
import { accountOf, existingAccount, regionOf, storeIn } from './accounts.js';
import {
  ageReachedOf,
  readDirectory,
  readSharesPage,
  refusalThrown,
  SharingError,
  tokenHash,
} from './sharing-store.js';
import {
  consentAgeReached,
  guardianConsentRequired,
  guardianConsentRequiredUntil,
  isBirthMonth,
  isCountry,
} from '../../core/consent-age.js';
import { gateFor, placeGates, refreshGates, tightenGates } from './consent-gate.js';
import {
  consentRecordOf,
  consentStateOf,
  guardianConsentState,
  requestConsentStatement,
  withdrawConsentStatement,
} from './guardian-consent.js';
import { noticeFor } from '../../core/parental-notice.js';
import { deleteAnswer, deleteRequest } from './storage.js';
import { explorerPath, explorerRequest } from './explorer-routes.js';
import {
  CardCheckRefused,
  CardCheckUnavailable,
  cardCheckAvailable,
  completeCardCheck,
  startCardCheck,
} from './guardian-card-check.js';

/** Clients whose tokens act for the person at the web page; every other OAuth client is an agent. */
const personClients = new Set(['myselfmd-dashboard']);
const handleLength = 22;
const maxSeriesDays = 3700;
const maxCompare = 6;
const encoder = new TextEncoder();

/** @typedef {{subject:string, client:string|null, country?:string|null}} Caller */
/** @typedef {{accountId:string, region:'us'|'eu'}} Account */
/** @typedef {{id:string, name:string|null, initial:string|null}} Person */

/** Who is reading, from the verified token: the person at the web page, or their assistant.
 * @param {Caller} caller @param {string} account @returns {import('./read.js').Viewer} */
export function viewerOf(caller, account) {
  const isPerson = caller.client !== null && personClients.has(caller.client);
  return {
    account,
    principal: isPerson ? 'person' : 'agent',
    client: {
      kind: isPerson ? 'web' : 'mcp',
      id: caller.client ?? 'unknown',
      name: isPerson ? 'myself.md' : (caller.client ?? 'Assistant'),
    },
  };
}

/** @param {unknown} body @param {number} status */
function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
/** @param {string} message */
const invalid = (message) => json({ error: 'invalid_request', message }, 400);
const notFound = () => json({ error: 'not_found' }, 404);
/** @param {Env} env @param {string} page @param {string} message */
function handoff(env, page, message) {
  return json({ error: 'handoff_required', message, manage_url: `${linkOrigin(env)}${page}` }, 403);
}
/** @param {unknown} error */
function cardCheckRefusal(error) {
  if (error instanceof CardCheckRefused)
    return json({ error: 'card_check_refused', message: error.message }, 409);
  if (error instanceof CardCheckUnavailable)
    return json({ error: 'unavailable', message: error.message }, 503);
  throw error;
}
/** Share management in the owner's store; a refusal there is thrown here again.
 * @param {any} store @param {unknown} who @param {unknown} action */
async function manageIn(store, who, action) {
  return refusalThrown(await store.manageShares(who, action));
}
/** A per-viewer read in the owner's store; a refusal there is thrown here again.
 * @param {any} store @param {unknown} viewer @param {unknown} operation */
async function readVia(store, viewer, operation) {
  return refusalThrown(await store.readAs(viewer, operation));
}
/** @param {unknown} error */
function refusal(error) {
  if (error instanceof SharingError) {
    if (error.status === 400) return invalid(error.message);
    if (error.status === 403) return json({ error: 'not_allowed', message: error.message }, 403);
    if (error.status === 404) return json({ error: 'not_found', message: error.message }, 404);
  }
  throw error;
}
/** @param {Request} request @param {number} max */
async function readJson(request, max = 65_536) {
  const text = await request.text();
  if (text.length > max) throw new SharingError(400, 'Request too large.');
  try {
    return JSON.parse(text);
  } catch {
    throw new SharingError(400, 'Invalid JSON.');
  }
}

// ---------------------------------------------------------------- handles and names

/** @param {Env} env */
async function handleKey(env) {
  const secrets = /** @type {{CLOUD_READ_SECRET?:string, IDENTITY_SECRET?:string}} */ (
    /** @type {unknown} */ (env)
  );
  const secret = secrets.CLOUD_READ_SECRET ?? secrets.IDENTITY_SECRET;
  if (!secret) throw new Error('Sharing handles are not configured.');
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(`myself.md cloud handles v1\n${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}
/** An opaque id for `account` that only `viewer` sees. @param {CryptoKey} key @param {string} viewer @param {string} account */
async function handleOf(key, viewer, account) {
  const mac = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(`${viewer}\n${account}`)),
  );
  return btoa(String.fromCharCode(...mac))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .slice(0, handleLength);
}

/**
 * The accounts `me` has a relationship with: family, people they share with, people who share
 * with them. Only these can be named or chosen.
 * @param {Env} env @param {string} me
 */
async function relatedAccounts(env, me) {
  const rows = await env.DIRECTORY.prepare(relatedQuery).bind(me).all();
  return new Set(rows.results.map((row) => String(row.id)).filter((id) => id !== me));
}
/** Sharing names of everyone `me` has a relationship with, those `me` hid included: Ask your data
 * keeps these from the model. Only for names nobody is shown.
 * @param {Env} env @param {string} me @returns {Promise<Map<string, string>>} by account */
export async function relatedNames(env, me) {
  const { results } = await env.DIRECTORY.prepare(
    `SELECT account_id, name FROM cloud_profiles WHERE account_id<>?1 AND account_id IN (${relatedQuery})
     ORDER BY account_id`,
  )
    .bind(me)
    .all();
  return new Map(results.map((row) => [String(row.account_id), String(row.name)]));
}
/** The accounts related to ?1 (relatedAccounts), as one query. */
const relatedQuery = `SELECT account_id AS id FROM family_members
     WHERE family_id=(SELECT family_id FROM family_members WHERE account_id=?1)
   UNION SELECT audience_id FROM share_edges WHERE owner=?1 AND audience_type='person'
   UNION SELECT owner FROM share_edges WHERE audience_type='person' AND audience_id=?1
   UNION SELECT owner FROM share_edges WHERE audience_type='family'
     AND audience_id=(SELECT family_id FROM family_members WHERE account_id=?1)`;

/**
 * Accounts with a share that reaches `me`, and whether `me` hid them. From the directory's hints:
 * the owner's store still decides what `me` may read.
 * @param {Env} env @param {string} me
 */
export async function sharedOwners(env, me) {
  // One round trip: the owners with their names and regions, and the ones `me` hid.
  const db = env.DIRECTORY;
  /** @type {Array<{results: Array<Record<string, unknown>>}>} */
  const [edges, hiddenRows] = await db.batch([
    db
      .prepare(
        `SELECT DISTINCT e.owner, a.region, p.name FROM share_edges e
         JOIN cloud_accounts a ON a.account_id=e.owner
         LEFT JOIN cloud_profiles p ON p.account_id=e.owner
         WHERE (e.audience_type='person' AND e.audience_id=?1)
            OR (e.audience_type='family' AND e.audience_id=(SELECT family_id FROM family_members WHERE account_id=?1))`,
      )
      .bind(me),
    db.prepare('SELECT owner FROM shared_hidden WHERE viewer=?').bind(me),
  ]);
  const hidden = new Set((hiddenRows?.results ?? []).map((row) => String(row.owner)));
  return (edges?.results ?? [])
    .map((row) => ({
      owner: String(row.owner),
      region: /** @type {'us'|'eu'} */ (String(row.region)),
      name: row.name === null || row.name === undefined ? null : String(row.name),
      hidden: hidden.has(String(row.owner)),
    }))
    .filter(({ owner }) => owner !== me);
}

/** Names and handles for `me`. @param {Env} env @param {string} me */
export async function people(env, me) {
  const key = await handleKey(env);
  /** @type {Map<string, string>} */
  const handles = new Map();
  /** @type {Map<string, string|null>} */
  const names = new Map();
  return {
    /** @param {string} account */
    async handle(account) {
      let handle = handles.get(account);
      if (!handle) {
        handle = await handleOf(key, me, account);
        handles.set(account, handle);
      }
      return handle;
    },
    /** A name already read with other rows, so describe needn't ask again.
     * @param {string} account @param {string|null} name */
    known(account, name) {
      names.set(account, name);
    },
    /** @param {readonly string[]} accounts @returns {Promise<Map<string, Person>>} */
    async describe(accounts) {
      const missing = [...new Set(accounts)].filter((a) => !names.has(a));
      if (missing.length) {
        const rows = await env.DIRECTORY.prepare(
          `SELECT account_id,name FROM cloud_profiles WHERE account_id IN (${missing.map(() => '?').join(',')})`,
        )
          .bind(...missing)
          .all();
        for (const account of missing) names.set(account, null);
        for (const row of rows.results) names.set(String(row.account_id), String(row.name));
      }
      /** @type {Map<string, Person>} */
      const result = new Map();
      for (const account of accounts) {
        const name = names.get(account) ?? null;
        result.set(account, {
          // oxlint-disable-next-line eslint/no-await-in-loop -- cached HMACs, cheap
          id: await this.handle(account),
          name,
          initial: name ? ([...name][0]?.toUpperCase() ?? null) : null,
        });
      }
      return result;
    },
    /** Resolve a handle among `candidates`; null if it names none of them.
     * @param {unknown} handle @param {Iterable<string>} candidates */
    async resolve(handle, candidates) {
      if (typeof handle !== 'string' || handle.length !== handleLength) return null;
      for (const account of candidates) if ((await this.handle(account)) === handle) return account;
      return null;
    },
  };
}

/**
 * The account a guardian acts for: `owner=<handle>` names one of the caller's own wards (children
 * under the age of digital consent whose guardian they are). The store's rules still decide what
 * the guardian may do. Without the parameter, the caller's own account.
 * @param {Env} env @param {Account} me @param {string|null} handle @returns {Promise<Account|null>}
 */
async function actingFor(env, me, handle) {
  if (!handle) return me;
  const wards = await env.DIRECTORY.prepare(
    'SELECT account_id FROM family_members WHERE guardian=?',
  )
    .bind(me.accountId)
    .all();
  const ward = await (
    await people(env, me.accountId)
  ).resolve(
    handle,
    wards.results.map((row) => String(row.account_id)),
  );
  if (!ward) return null;
  const region = await regionOf(env, ward);
  return region ? { accountId: ward, region } : null;
}

// ---------------------------------------------------------------- intents (snake_case on the wire)

/** @param {any} input @param {{type:'person', account:string}|{type:'family', familyId:string}|null} audience */
function intentIn(input, audience) {
  if (!input || typeof input !== 'object') throw new SharingError(400, 'Invalid share.');
  const what =
    input.what?.type === 'some'
      ? { type: 'some', categories: input.what.categories, metricIds: input.what.metric_ids ?? [] }
      : input.what;
  return {
    audience,
    what,
    sensitive: input.sensitive,
    from: input.from ?? null,
    until: input.until ?? null,
    detail: input.detail,
    bulkDownload: input.bulk_download ?? false,
  };
}
/** @param {any} intent */
function intentOut(intent) {
  return {
    what:
      intent.what.type === 'some'
        ? { type: 'some', categories: intent.what.categories, metric_ids: intent.what.metricIds }
        : { type: 'all' },
    sensitive: intent.sensitive,
    from: intent.from,
    until: intent.until,
    detail: intent.detail,
    bulk_download: intent.bulkDownload,
  };
}

// ---------------------------------------------------------------- routes

/**
 * Route the sharing paths for a verified caller. Returns null for other paths.
 * @param {Request} request @param {Env} env @param {Caller} caller
 */
export async function cloudSharingRequest(request, env, caller) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const isPerson = caller.client !== null && personClients.has(caller.client);
  const principal = isPerson ? 'person' : 'agent';
  /** @param {string} page @param {string} message */
  const personOnly = (page, message) => (isPerson ? null : handoff(env, page, message));
  /** @type {Account|null} */
  const me = await existingAccount(env, caller.subject);
  /** The caller's account, created on first need (invites, names). */
  const ensureMe = async () =>
    me ?? (await accountOf(env, caller.subject, caller.country ?? undefined));
  const actor = (/** @type {Account} */ account) => ({ account: account.accountId, principal });
  /** @param {Account} account */
  const ownStore = (account) => storeIn(env, account.accountId, account.region);

  try {
    // A child's assistant reads nothing until the child reaches the age of digital consent
    // (sharing-api.md, MCP; the parental notice). Not their family, their name or who shares
    // with them, and it changes nothing. Reads (`/read`, `/series`) apply the same rule in the
    // owner's store, so they skip this round trip; contacts answer an empty list, as before; the
    // consent notice is the same public text for everyone.
    if (
      !isPerson &&
      me &&
      path !== '/api/cloud/read' &&
      path !== '/api/cloud/series' &&
      path !== '/api/cloud/contacts' &&
      path !== '/api/cloud/family/consent-notice' &&
      (await readDirectory(env.DIRECTORY, me.accountId, [])).get(me.accountId)
        ?.consentAgeReached === false
    )
      return json(
        {
          error: 'not_allowed',
          message:
            'Assistants can’t use a child’s myself.md until they reach the age of digital consent.',
        },
        403,
      );
    // -------------------------------------------------------------- the health explorer
    if (explorerPath(path))
      return await explorerRequest(
        request,
        env,
        isPerson,
        me && viewerOf(caller, me.accountId),
        () => ownStore(/** @type {Account} */ (me)),
        async () => {
          const account = await ensureMe();
          return { viewer: viewerOf(caller, account.accountId), store: ownStore(account) };
        },
      );
    // -------------------------------------------------------------- profile
    if (path === '/api/cloud/profile') {
      if (method === 'GET') {
        if (!me) return json({ account: null, name: null });
        const row = await env.DIRECTORY.prepare(
          'SELECT name FROM cloud_profiles WHERE account_id=?',
        )
          .bind(me.accountId)
          .first();
        return json({ name: row ? String(row.name) : null });
      }
      if (method !== 'PUT') return json({ error: 'Use GET or PUT.' }, 405);
      const blocked = personOnly(
        '/dashboard/sharing',
        'Your sharing name is set by you on the web.',
      );
      if (blocked) return blocked;
      const input = z
        .object({ name: z.string().trim().min(1).max(40) })
        .strict()
        .safeParse(await readJson(request));
      if (!input.success) return invalid('A sharing name is 1 to 40 characters.');
      const account = await ensureMe();
      await env.DIRECTORY.prepare(
        'INSERT INTO cloud_profiles(account_id,name,updated) VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET name=excluded.name, updated=excluded.updated',
      )
        .bind(account.accountId, input.data.name, Date.now())
        .run();
      return json({ name: input.data.name });
    }

    // -------------------------------------------------------------- contacts
    if (path === '/api/cloud/contacts') {
      if (method !== 'GET') return json({ error: 'Use GET.' }, 405);
      if (!me) return json({ account: null, people: [] });
      const forWard = url.searchParams.get('owner');
      // Contacts are for choosing whom to share with, which only a person does. Assistants read
      // the person's own contacts when the person is past the age of digital consent; never a
      // child's, and never a ward's for the guardian (sharing-api.md: only shares?owner=).
      if (!isPerson && forWard !== null)
        return json(
          { error: 'not_allowed', message: 'Only the guardian chooses for their child.' },
          403,
        );
      if (
        !isPerson &&
        (await readDirectory(env.DIRECTORY, me.accountId, [])).get(me.accountId)
          ?.consentAgeReached === false
      )
        return json({ people: [] });
      // A guardian choosing for their child sees the child's contacts.
      const target = await actingFor(env, me, forWard);
      if (!target) return notFound();
      // From the age of digital consent the teen chooses alone: their contacts are theirs.
      // (Shares refuse the guardian in the store, with 403.)
      if (
        forWard !== null &&
        (await readDirectory(env.DIRECTORY, target.accountId, [])).get(target.accountId)
          ?.consentAgeReached !== false
      )
        return json({ error: 'not_allowed', message: 'They manage their own sharing now.' }, 403);
      // One round trip: related accounts with their names, the family, and share directions.
      const db = env.DIRECTORY;
      /** @type {Array<{results: Array<Record<string, unknown>>}>} */
      const [relatedRows, family, edges] = await db.batch([
        db
          .prepare(
            `SELECT r.id, p.name FROM (${relatedQuery}) r
             LEFT JOIN cloud_profiles p ON p.account_id=r.id`,
          )
          .bind(target.accountId),
        db
          .prepare(
            'SELECT account_id FROM family_members WHERE family_id=(SELECT family_id FROM family_members WHERE account_id=?)',
          )
          .bind(target.accountId),
        db
          .prepare(
            `SELECT audience_id AS other, 'out' AS way FROM share_edges WHERE owner=?1 AND audience_type='person'
             UNION SELECT owner, 'in' FROM share_edges WHERE audience_type='person' AND audience_id=?1
             UNION SELECT owner, 'in' FROM share_edges WHERE audience_type='family'
               AND audience_id=(SELECT family_id FROM family_members WHERE account_id=?1)`,
          )
          .bind(target.accountId),
      ]);
      const everyone = await people(env, me.accountId);
      const related = (relatedRows?.results ?? [])
        .filter((row) => row.id !== target.accountId)
        .map((row) => {
          everyone.known(String(row.id), row.name === null ? null : String(row.name));
          return String(row.id);
        });
      const inFamily = new Set((family?.results ?? []).map((row) => String(row.account_id)));
      /** @param {string} way */
      const direction = (way) =>
        new Set((edges?.results ?? []).filter((r) => r.way === way).map((r) => String(r.other)));
      const youShare = direction('out');
      const sharesWithYou = direction('in');
      /** @param {string} account */
      const sharing = (account) => {
        if (youShare.has(account)) return sharesWithYou.has(account) ? 'both' : 'you_share';
        return sharesWithYou.has(account) ? 'shares_with_you' : 'none';
      };
      const named = await everyone.describe(related);
      return json({
        people: sorted(
          related.map((account) =>
            Object.assign({}, named.get(account), {
              family: inFamily.has(account),
              sharing: sharing(account),
            }),
          ),
          // Named people first, by name; unnamed ones last.
          (a, b) =>
            a.name === null || b.name === null
              ? Number(a.name === null) - Number(b.name === null)
              : a.name.localeCompare(b.name),
        ),
      });
    }

    // -------------------------------------------------------------- shares (owner)
    if (path === '/api/cloud/shares' || path.startsWith('/api/cloud/shares/')) {
      if (path === '/api/cloud/shares' && method === 'GET') {
        if (!me)
          return json({
            account: null,
            shares: [],
            invites: [],
            effective: [],
            categories: shareCategories,
          });
        const target = await actingFor(env, me, url.searchParams.get('owner'));
        if (!target) return notFound();
        return json(
          await sharesOut(
            env,
            me,
            await manageIn(ownStore(target), actor(me), {
              owner: target.accountId,
              type: 'list',
              page: true,
            }),
          ),
        );
      }
      // Creating an invite shares more: the person's own. Stopping, narrowing and withdrawing are
      // open to their own assistant too; the store refuses anything that widens (a handoff here).
      if (path === '/api/cloud/shares/invites' && method === 'POST') {
        const blocked = personOnly('/dashboard/sharing', 'Inviting someone needs you on the web.');
        if (blocked) return blocked;
      }
      // An assistant only changes an account that exists; it never creates one.
      if (!isPerson && !me) return notFound();
      const account = await ensureMe();
      const target = await actingFor(env, account, url.searchParams.get('owner'));
      if (!target) return notFound();
      // An assistant changes only its own person's sharing, never a ward's.
      if (!isPerson && target.accountId !== account.accountId)
        return handoff(
          env,
          '/dashboard/sharing',
          'An assistant can change only its own person’s sharing.',
        );
      const store = ownStore(target);
      const owner = target.accountId;
      /** @param {Record<string, unknown>} action */
      const manage = async (action) => {
        try {
          return json(
            await sharesOut(
              env,
              account,
              await manageIn(store, actor(account), { owner, page: true, ...action }),
            ),
          );
        } catch (error) {
          // An assistant asked for more than it may do: the person finishes it on the web.
          if (!isPerson && error instanceof SharingError && error.status === 403)
            return handoff(env, '/dashboard/sharing', error.message);
          throw error;
        }
      };
      if (path === '/api/cloud/shares' && method === 'PUT') {
        const input = /** @type {any} */ (await readJson(request));
        const audience = input?.intent?.audience;
        /** @type {{type:'person', account:string}|{type:'family', familyId:string}} */
        let resolved;
        // The store fills in the owner's family from its directory read.
        if (audience?.type === 'family') resolved = { type: 'family', familyId: '' };
        else if (audience?.type === 'person') {
          // Handles are the caller's; the candidates are the owner's contacts.
          const person = await (
            await people(env, account.accountId)
          ).resolve(audience.person, await relatedAccounts(env, owner));
          if (!person) return invalid('Choose someone from your contacts, or invite them.');
          resolved = { type: 'person', account: person };
        } else return invalid('Choose who to share with.');
        return await manage({
          type: 'save',
          intent: intentIn(input.intent, resolved),
          ownFamily: resolved.type === 'family',
        });
      }
      if (path === '/api/cloud/shares/stop-all' && method === 'POST') {
        const input = /** @type {any} */ (await readJson(request));
        if (input?.confirm !== 'stop') return invalid('Confirm with "stop".');
        return await manage({ type: 'stop_all' });
      }
      if (path === '/api/cloud/shares/invites' && method === 'POST') {
        const input = /** @type {any} */ (await readJson(request));
        const result = /** @type {any} */ (
          await manageIn(store, actor(account), {
            owner,
            type: 'invite_create',
            intent: intentIn(input?.intent, null),
          })
        );
        return json({
          ...(await sharesOut(env, account, result)),
          invite: {
            invite_id: result.invite.inviteId,
            link: `${linkOrigin(env)}/dashboard/invite#${result.invite.token}`,
            expires: result.invite.expires,
          },
        });
      }
      const invite = /^\/api\/cloud\/shares\/invites\/([A-Za-z0-9_-]{1,40})$/.exec(path);
      if (invite && method === 'DELETE')
        return await manage({ type: 'invite_withdraw', inviteId: invite[1] });
      const one = /^\/api\/cloud\/shares\/([A-Za-z0-9_-]{1,40})$/.exec(path);
      if (one && method === 'DELETE') return await manage({ type: 'revoke', shareId: one[1] });
      return json({ error: 'Unknown sharing request.' }, 404);
    }

    // -------------------------------------------------------------- invites (recipient)
    const invite = /^\/api\/cloud\/invites\/([A-Za-z0-9_-]{43})(\/accept)?$/.exec(path);
    if (invite) {
      const blocked = personOnly('/dashboard/shared', 'Opening an invite needs you on the web.');
      if (blocked) return blocked;
      const hash = await tokenHash(/** @type {string} */ (invite[1]));
      const route = await env.DIRECTORY.prepare(
        'SELECT kind,owner FROM invite_routes WHERE token_hash=? AND expires>?',
      )
        .bind(hash, Date.now())
        .first();
      if (!route || route.kind !== 'share') {
        const family = await familyInvite(env, hash);
        if (!family)
          return json({ error: 'not_found', message: 'This invite link is no longer valid.' }, 404);
        return await familyInviteRequest(request, env, family, await ensureMe());
      }
      const ownerId = String(route.owner);
      const region = await regionOf(env, ownerId);
      if (!region) return notFound();
      const store = storeIn(env, ownerId, region);
      if (!invite[2]) {
        if (method !== 'GET') return json({ error: 'Use GET.' }, 405);
        const viewer = await ensureMe();
        const view = /** @type {any} */ (
          await manageIn(store, actor(viewer), {
            owner: ownerId,
            type: 'invite_view',
            tokenHash: hash,
          })
        );
        const from = (await (await people(env, viewer.accountId)).describe([ownerId])).get(ownerId);
        return json({
          kind: 'share',
          from,
          categories: view.grid,
          labels: shareCategories,
          expires: view.expires,
        });
      }
      if (method !== 'POST') return json({ error: 'Use POST.' }, 405);
      const viewer = await ensureMe();
      await manageIn(store, actor(viewer), {
        owner: ownerId,
        type: 'invite_accept',
        tokenHash: hash,
      });
      return json({ status: 'accepted' });
    }

    // -------------------------------------------------------------- family
    if (path === '/api/cloud/family' || path.startsWith('/api/cloud/family/')) {
      if (path === '/api/cloud/family' && method === 'GET') return json(await familyState(env, me));
      // The parental consent notice: the same text for the page and for agents, in the words of
      // the request's host (core/parental-notice.js `noticeFor`).
      if (path === '/api/cloud/family/consent-notice' && method === 'GET')
        return json(hostNotice(env));
      const blocked = personOnly('/dashboard/family', 'Family changes need you on the web.');
      if (blocked) return blocked;
      return await familyChange(request, env, await ensureMe(), path, method);
    }

    // -------------------------------------------------------------- shared with me
    if (path === '/api/cloud/shared-with-me') {
      if (method !== 'GET') return json({ error: 'Use GET.' }, 405);
      if (!me) return json({ account: null, owners: [] });
      const owners = await sharedOwners(env, me.accountId);
      const views = await Promise.all(
        owners.map(async ({ owner, region, hidden }) => ({
          owner,
          hidden,
          view: /** @type {any} */ (
            await manageIn(storeIn(env, owner, region), actor(me), {
              owner,
              type: 'viewer_summary',
            })
          ),
        })),
      );
      const covered = views.filter((v) => v.view.covered);
      const everyone = await people(env, me.accountId);
      for (const { owner, name } of owners) everyone.known(owner, name);
      const named = await everyone.describe(covered.map((v) => v.owner));
      return json({
        owners: covered.map((v) => ({
          person: named.get(v.owner),
          categories: v.view.categories,
          expires: v.view.expires,
          via: v.view.via,
          hidden: v.hidden,
        })),
      });
    }
    const hide = /^\/api\/cloud\/shared-with-me\/([A-Za-z0-9_-]{22})\/hidden$/.exec(path);
    if (hide) {
      if (method !== 'PUT') return json({ error: 'Use PUT.' }, 405);
      // Viewer-only: it changes what the caller sees, grants nothing, so agents may set it too.
      if (!me) return notFound();
      const input = z
        .object({ hidden: z.boolean() })
        .strict()
        .safeParse(await readJson(request));
      if (!input.success) return invalid('Send {"hidden": true|false}.');
      const owner = await (
        await people(env, me.accountId)
      ).resolve(hide[1], await relatedAccounts(env, me.accountId));
      if (!owner) return notFound();
      await env.DIRECTORY.prepare(
        input.data.hidden
          ? 'INSERT OR IGNORE INTO shared_hidden(viewer,owner) VALUES(?,?)'
          : 'DELETE FROM shared_hidden WHERE viewer=? AND owner=?',
      )
        .bind(me.accountId, owner)
        .run();
      return json({ hidden: input.data.hidden });
    }

    // -------------------------------------------------------------- reads
    if (path === '/api/cloud/read' || path === '/api/cloud/series') {
      if (!me) return json({ account: null, error: 'not_found' }, 404);
      const viewer = viewerOf(caller, me.accountId);
      /** Owner by handle, or the viewer. An unknown handle reads as an empty store. @param {unknown} handle */
      const ownerOf = async (handle) => {
        if (handle === null || handle === undefined || handle === '') return me;
        const account = await (
          await people(env, me.accountId)
        ).resolve(handle, await relatedAccounts(env, me.accountId));
        if (!account) return null;
        const region = await regionOf(env, account);
        return region ? { accountId: account, region } : null;
      };
      if (path === '/api/cloud/read') {
        if (method !== 'POST') return json({ error: 'Use POST.' }, 405);
        const input = /** @type {any} */ (await readJson(request));
        const owner = await ownerOf(input?.owner);
        // Handles are per viewer: an unknown one names nobody this viewer knows.
        if (!owner) return notFound();
        const { response } = /** @type {any} */ (
          await readVia(ownStore(owner), viewer, { owner: owner.accountId, query: input?.query })
        );
        return json(response);
      }
      if (method !== 'GET') return json({ error: 'Use GET.' }, 405);
      const params = Object.fromEntries(url.searchParams);
      const dates = z
        .object({
          metric: z.string().min(1).max(512),
          start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        })
        .safeParse(params);
      if (!dates.success) return invalid('Give metric, start and end dates.');
      const { metric, start, end } = dates.data;
      const span = (Date.parse(end) - Date.parse(start)) / 86_400_000;
      if (!(span >= 0 && span <= maxSeriesDays))
        return invalid('Choose a range of up to 10 years.');
      const owners = url.searchParams.getAll('owner').slice(0, maxCompare + 1);
      if (owners.length > maxCompare) return invalid(`Compare up to ${maxCompare} people.`);
      const started = performance.now();
      /** @type {Array<Record<string, number>>} */
      const timings = [];
      const series = await Promise.all(
        (owners.length ? owners : ['']).map(async (handle) => {
          const owner = await ownerOf(handle);
          return {
            owner: handle || null,
            days: owner
              ? await dailySeries(
                  ownStore(owner),
                  viewer,
                  owner.accountId,
                  metric,
                  start,
                  end,
                  timings,
                )
              : [],
          };
        }),
      );
      // Where the time went (measure-first): counts and milliseconds only, never values.
      /** @type {Record<string, number>} */
      const spent = { span_days: span + 1, owners: series.length, reads: timings.length };
      for (const timing of timings)
        for (const [name, value] of Object.entries(timing))
          if (typeof value === 'number') spent[name] = (spent[name] ?? 0) + value;
      for (const [name, value] of Object.entries(spent)) spent[name] = Math.round(value);
      spent.total_ms = Math.round(performance.now() - started);
      console.log('cloud series', JSON.stringify(spent));
      if (series.some((s) => s.days === null)) return invalid('That metric isn’t a daily number.');
      return json({
        metric_id: metric,
        unit: dailyName(metric)?.unit ?? dailyUnit(metric),
        series,
      });
    }

    // -------------------------------------------------------------- access log
    if (path === '/api/cloud/access-log') {
      if (method !== 'GET') return json({ error: 'Use GET.' }, 405);
      if (!me) return json({ account: null, entries: [], next_before: null });
      const names = await people(env, me.accountId);
      const store = ownStore(me);
      const all = /** @type {any} */ (
        await manageIn(store, actor(me), { owner: me.accountId, type: 'access_log', limit: 1 })
      );
      /** @type {string|null} */
      let viewerFilter = null;
      const viewerParam = url.searchParams.get('viewer');
      if (viewerParam) {
        viewerFilter = await names.resolve(viewerParam, all.viewers);
        if (!viewerFilter) return json({ entries: [], next_before: null });
      }
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 200);
      const before = Number(url.searchParams.get('before'));
      const log = /** @type {any} */ (
        await manageIn(store, actor(me), {
          owner: me.accountId,
          type: 'access_log',
          viewer: viewerFilter ?? undefined,
          assistantsOnly: url.searchParams.get('assistants_only') === '1',
          before: Number.isSafeInteger(before) && before > 0 ? before : undefined,
          limit,
        })
      );
      const named = await names.describe(log.entries.map((/** @type {any} */ e) => e.viewer));
      return json({
        entries: log.entries.map((/** @type {any} */ e) => ({
          id: e.id,
          at: new Date(e.at).toISOString(),
          viewer: named.get(e.viewer),
          principal: e.principal,
          client: { kind: e.clientKind, name: e.clientName },
          operation: e.operation,
          categories: e.categories,
          first_date: e.firstDate,
          last_date: e.lastDate,
          records: e.records,
          artifacts: e.artifacts,
        })),
        next_before: log.entries.length === limit ? log.entries.at(-1).id : null,
      });
    }
  } catch (error) {
    return refusal(error);
  }
  return null;
}

/** The owner's list in wire shape: people as handles with names, intents in snake_case.
 * @param {Env} env @param {Account} me @param {any} state */
async function sharesOut(env, me, state) {
  const names = await people(env, me.accountId);
  const accounts = [
    ...state.shares.flatMap((/** @type {any} */ s) =>
      s.audience.type === 'person' ? [s.audience.account] : [],
    ),
    ...state.effective.map((/** @type {any} */ e) => e.viewer),
  ];
  const unique = [...new Set(accounts)];
  // Names and the family's size: read with the store's directory read (`page`), or here in
  // one round trip.
  const db = env.DIRECTORY;
  const { family: familyRows, names: nameRows } =
    state.page ?? (await readSharesPage(db, me.accountId, unique));
  for (const account of unique) names.known(account, null);
  for (const row of nameRows?.results ?? []) names.known(String(row.account_id), String(row.name));
  const named = await names.describe(accounts);
  const family = familyRows?.results?.[0] ?? null;
  return {
    shares: state.shares.map((/** @type {any} */ s) => ({
      share_id: s.shareId,
      audience:
        s.audience.type === 'person'
          ? { type: 'person', person: named.get(s.audience.account) }
          : {
              type: 'family',
              family: {
                id: family ? String(family.family_id) : null,
                name: null,
                size: family ? Number(family.size) : 0,
              },
            },
      intent: intentOut(s.intent),
      revision: s.revision,
      pending: s.pending,
      grid: s.grid,
    })),
    invites: state.invites.map((/** @type {any} */ i) => ({
      invite_id: i.inviteId,
      intent: intentOut(i.intent),
      created: i.created,
      expires: i.expires,
      status: i.status,
    })),
    effective: state.effective.map((/** @type {any} */ e) => ({
      person: named.get(e.viewer),
      categories: e.categories,
      share_ids: e.shareIds,
    })),
    categories: shareCategories,
  };
}

/**
 * One number per owner date for a daily metric, as the viewer may read it. Days without a record
 * are absent. Returns null when the metric's records aren't numbers.
 * @param {any} store @param {object} viewer @param {string} owner @param {string} metric @param {string} start @param {string} end
 * @param {Array<Record<string, number>>} [timings] each read's timing is added here
 * @returns {Promise<Array<{date:string, value:number, provisional?:boolean}>|null>}
 */
async function dailySeries(store, viewer, owner, metric, start, end, timings = []) {
  // A daily name (core/daily-names.js): each source read as itself, with its own checks, from
  // `start` to the day after `end` (a night filed under its morning), then converted and
  // re-dated. A source whose records aren't numbers makes the name fail like the metric would.
  const name = dailyName(metric);
  if (name) {
    const perSource = await Promise.all(
      name.sources.map((source) =>
        dailyItems(store, viewer, owner, source.metric, start, shiftDate(end, 1), timings),
      ),
    );
    if (perSource.some((items) => items === null)) return null;
    return combineDaily(name, /** @type {DailyItem[][]} */ (perSource), start, end);
  }
  // Derived in the store, judged there against the records it comes from (read.js lateUseAs).
  if (metric === 'screentime.late_phone_minutes')
    return /** @type {Array<{date:string, value:number, provisional:boolean}>} */ (
      refusalThrown(await store.lateUseAs(viewer, { owner, start, end }))
    );
  const items = await dailyItems(store, viewer, owner, metric, start, end, timings);
  if (items === null) return null;
  /** @type {Map<string, {source:string, value:number}>} */
  const days = new Map();
  for (const item of items) {
    const current = days.get(item.date);
    // Several sources for one day: the first source by id, so the choice is stable.
    if (!current || item.sourceId < current.source)
      days.set(item.date, { source: item.sourceId, value: item.value });
  }
  return sorted([...days.entries()], ([a], [b]) => (a < b ? -1 : 1)).map(([date, { value }]) => ({
    date,
    value,
  }));
}

/**
 * A metric's numeric `common` records from start to end, as the viewer may read them, with their
 * stored date and file schema version. Null when they aren't numbers.
 * @param {any} store @param {object} viewer @param {string} owner @param {string} metric @param {string} start @param {string} end
 * @param {Array<Record<string, number>>} [timings]
 * @returns {Promise<DailyItem[]|null>}
 */
async function dailyItems(store, viewer, owner, metric, start, end, timings = []) {
  /** @type {DailyItem[]} */
  const items = [];
  /** @type {string|null} */
  let cursor = null;
  for (let page = 0; page < 100; page += 1) {
    const { response, timing } = /** @type {any} */ (
      // oxlint-disable-next-line eslint/no-await-in-loop -- each page needs the previous cursor
      await readVia(store, viewer, {
        owner,
        query: {
          schema: 'healthmd.agent_data_query',
          schema_version: 1,
          operation: {
            type: 'records',
            metrics: { type: 'explicit', metric_ids: [metric] },
            sources: { type: 'all_available' },
            dates: { type: 'exact', start_date: start, end_date: end },
            times: { type: 'all_available' },
            detail_level: 'common',
          },
          page: { max_items: 1000, max_bytes: 1_048_576, cursor },
        },
      })
    );
    if (timing) timings.push(timing);
    for (const item of response.items) {
      if (!item.owner_date || !item.inline) continue;
      if (typeof item.value !== 'number' || !Number.isFinite(item.value)) return null;
      items.push({
        date: item.owner_date,
        sourceId: item.source_id,
        value: item.value,
        schemaVersion: item.artifact?.schema_version ?? null,
      });
    }
    cursor = response.next_cursor;
    if (cursor === null) break;
  }
  return items;
}

// ---------------------------------------------------------------- family

const familyInviteDays = 7;
/** @param {number} size */
function randomId(size) {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}
/** @param {Env} env @param {string} account */
async function membershipOf(env, account) {
  const row = await env.DIRECTORY.prepare(
    'SELECT family_id, role, guardian FROM family_members WHERE account_id=?',
  )
    .bind(account)
    .first();
  return row
    ? {
        familyId: String(row.family_id),
        role: String(row.role),
        guardian: row.guardian === null ? null : String(row.guardian),
      }
    : null;
}
/** End an account's own family shares after it left or was removed. @param {Env} env @param {string} account */
async function familySharesEnd(env, account) {
  const region = await regionOf(env, account);
  if (!region) return;
  await manageIn(
    storeIn(env, account, region),
    { account, principal: 'system' },
    { owner: account, type: 'family_left' },
  );
}

/**
 * The caller's family as the Family page shows it. Birth months of children who have reached
 * the age of digital consent are dropped here, so they are kept only while needed.
 * @param {Env} env @param {Account|null} me
 */
async function familyState(env, me) {
  if (!me) return { account: null, family: null, you: null };
  return familyStateOf(env, me, await familySnapshot(env, me));
}

/** @typedef {Array<Record<string, unknown>>} Rows */
/**
 * Everything the Family page and the family changes need about the caller's family, in one round
 * trip to the directory (eu-directory-plan.md), keyed on the caller. `writes` run first in the
 * same batch, so the rows show their effect; their results come back as `written`.
 * @param {Env} env @param {Account} me @param {any[]} [writes]
 */
async function familySnapshot(env, me, writes = []) {
  const db = env.DIRECTORY;
  const now = Date.now();
  const family = '(SELECT family_id FROM family_members WHERE account_id=?1)';
  const results = /** @type {Array<{results: Rows, meta?: {changes?: number}}>} */ (
    await db.batch([
      ...writes,
      db
        .prepare('SELECT family_id, role, guardian FROM family_members WHERE account_id=?1')
        .bind(me.accountId),
      db
        .prepare(
          `SELECT m.account_id, m.family_id, m.role, m.guardian, m.joined, m.consent_age_reached,
             y.birth_month, y.country, p.name, a.region
           FROM family_members m
           LEFT JOIN minor_ages y ON y.account_id=m.account_id
           LEFT JOIN cloud_profiles p ON p.account_id=m.account_id
           LEFT JOIN cloud_accounts a ON a.account_id=m.account_id
           WHERE m.family_id=${family} ORDER BY m.joined`,
        )
        .bind(me.accountId),
      db
        .prepare(
          `SELECT child, guardian, purpose, status, notice_version, method, requested, verified
           FROM guardian_consents WHERE child IN
             (SELECT account_id FROM family_members WHERE family_id=${family})
           ORDER BY requested DESC`,
        )
        .bind(me.accountId),
      db.prepare(`SELECT name FROM family_names WHERE family_id=${family}`).bind(me.accountId),
      db
        .prepare(
          `SELECT invite_id, role, created, expires FROM family_invites
           WHERE family_id=${family} AND status='open' AND expires>?2 ORDER BY created`,
        )
        .bind(me.accountId, now),
      db
        .prepare('SELECT birth_month, country FROM minor_ages WHERE account_id=?1')
        .bind(me.accountId),
    ])
  );
  const written = results.slice(0, writes.length);
  const [mineRows, memberRows, consentRows, nameRows, inviteRows, myAgeRows] =
    /** @type {[Rows, Rows, Rows, Rows, Rows, Rows]} */ (
      results.slice(writes.length).map((result) => result.results)
    );
  const mineRow = mineRows[0];
  const mine = mineRow
    ? {
        familyId: String(mineRow.family_id),
        role: String(mineRow.role),
        guardian: mineRow.guardian === null ? null : String(mineRow.guardian),
      }
    : null;
  // Children who reached the age of digital consent: their age goes (rare, so a second trip).
  const grown = memberRows.filter(
    (row) =>
      row.birth_month !== null &&
      consentAgeReached(String(row.birth_month), String(row.country), now),
  );
  if (grown.length)
    await db.batch(
      grown.flatMap((row) => [
        db
          .prepare('UPDATE family_members SET consent_age_reached=1 WHERE account_id=?')
          .bind(String(row.account_id)),
        db.prepare('DELETE FROM minor_ages WHERE account_id=?').bind(String(row.account_id)),
      ]),
    );
  const rows = memberRows.map((row) =>
    grown.includes(row)
      ? Object.assign({}, row, { birth_month: null, country: null, consent_age_reached: 1 })
      : row,
  );
  const myAge = myAgeRows[0] ?? null;
  /** @param {unknown} account */
  const member = (account) => rows.find((row) => row.account_id === account) ?? null;
  return {
    now,
    written,
    mine,
    rows,
    consentRows,
    nameRows,
    inviteRows,
    /** Whether the caller is under the age of digital consent (readDirectory's rule). */
    minor: !ageReachedOf(
      Object.assign(
        { family_id: mine?.familyId ?? null },
        member(me.accountId) ?? {},
        myAge ?? {
          birth_month: null,
        },
      ),
      now,
    ),
    member,
    /** A member's consent state (guardianConsentState's rule), from the rows. @param {Record<string, unknown>} row */
    consentState: (row) =>
      consentStateOf(
        {
          birthMonth: row.birth_month === null ? null : String(row.birth_month),
          country: row.country === null ? null : String(row.country),
          guardian: row.guardian === null ? null : String(row.guardian),
        },
        new Set(
          consentRows
            .filter(
              (c) =>
                c.child === row.account_id &&
                c.guardian === row.guardian &&
                c.status === 'verified',
            )
            .map((c) => String(c.purpose)),
        ),
        now,
      ),
  };
}

/**
 * The Family page from a snapshot.
 * @param {Env} env @param {Account} me @param {Awaited<ReturnType<typeof familySnapshot>>} snapshot
 */
async function familyStateOf(env, me, snapshot) {
  const { now, mine, rows, nameRows, inviteRows } = snapshot;
  if (!mine) return { family: null, you: { role: null, under_consent_age: false, guardian: null } };
  const ageReached = new Map(rows.map((row) => [String(row.account_id), ageReachedOf(row, now)]));
  const records = new Map(
    rows
      .filter((row) => row.guardian === me.accountId)
      .map((row) => [
        String(row.account_id),
        snapshot.consentRows
          .filter((c) => c.child === row.account_id && c.guardian === me.accountId)
          .map((c) => consentRecordOf(c)),
      ]),
  );
  const consents = new Map(rows.map((row) => [String(row.account_id), snapshot.consentState(row)]));
  const directory = {
    /** @param {string} account */
    get: (account) =>
      ageReached.has(account) ? { consentAgeReached: ageReached.get(account) } : undefined,
  };
  const everyone = await people(env, me.accountId);
  for (const row of rows)
    everyone.known(String(row.account_id), row.name === null ? null : String(row.name));
  const named = await everyone.describe(
    rows.flatMap((row) => [
      String(row.account_id),
      ...(row.guardian ? [String(row.guardian)] : []),
    ]),
  );
  /** @param {unknown} account */
  const who = (account) =>
    account === null || account === undefined ? null : (named.get(String(account)) ?? null);
  const storage = await storageOf(env, me, rows, ageReached);
  const name = nameRows[0];
  const organizer = mine.role === 'organizer';
  const invites = organizer
    ? inviteRows.map((row) => ({
        invite_id: String(row.invite_id),
        role: String(row.role),
        created: new Date(Number(row.created)).toISOString(),
        expires: new Date(Number(row.expires)).toISOString(),
      }))
    : [];
  return {
    family: {
      id: mine.familyId,
      name: name ? String(name.name) : null,
      members: rows.map((row) =>
        Object.assign({}, who(row.account_id), {
          you: row.account_id === me.accountId,
          role: String(row.role),
          guardian: who(row.guardian),
          under_consent_age: directory.get(String(row.account_id))?.consentAgeReached === false,
          // Only the child and their guardian see it.
          guardian_consent:
            row.account_id === me.accountId || row.guardian === me.accountId
              ? Object.assign(
                  {},
                  consents.get(String(row.account_id)),
                  // The guardian also sees the consent history.
                  row.guardian === me.accountId
                    ? {
                        records: records.get(String(row.account_id)) ?? [],
                        verification: cardCheckAvailable(env) ? 'card_check' : 'unavailable',
                      }
                    : {},
                )
              : null,
          storage_bytes: storage.get(String(row.account_id)) ?? null,
        }),
      ),
      invites,
    },
    you: {
      role: mine.role,
      under_consent_age: directory.get(me.accountId)?.consentAgeReached === false,
      guardian: who(mine.guardian),
    },
  };
}

/**
 * Bytes stored, for the members whose use `me` may see: their own, and their wards' while under
 * the age of digital consent. Never another adult's or a teen's past that age. Read from each
 * store in parallel; a store that doesn't answer shows null.
 * @param {Env} env @param {Account} me @param {Array<Record<string, unknown>>} rows
 * @param {Map<string, boolean>} ageReached
 * @returns {Promise<Map<string, number>>}
 */
async function storageOf(env, me, rows, ageReached) {
  const seen = rows.flatMap((row) => {
    const account = String(row.account_id);
    if (account === me.accountId) return [{ accountId: account, region: me.region }];
    if (row.guardian === me.accountId && ageReached.get(account) === false && row.region)
      return [{ accountId: account, region: /** @type {'us'|'eu'} */ (String(row.region)) }];
    return [];
  });
  const used = await Promise.all(
    seen.map(async ({ accountId, region }) => {
      try {
        return Number(await /** @type {any} */ (storeIn(env, accountId, region)).usedBytes());
      } catch {
        console.error('family storage: a store did not answer');
        return null;
      }
    }),
  );
  /** @type {Map<string, number>} */
  const storage = new Map();
  for (const [index, { accountId }] of seen.entries()) {
    const bytes = used[index];
    if (typeof bytes === 'number' && Number.isFinite(bytes)) storage.set(accountId, bytes);
  }
  return storage;
}

/** @param {Env} env @param {string} hash */
async function familyInvite(env, hash) {
  const row = await env.DIRECTORY.prepare(
    "SELECT * FROM family_invites WHERE token_hash=? AND status='open' AND expires>?",
  )
    .bind(hash, Date.now())
    .first();
  return row
    ? {
        inviteId: String(row.invite_id),
        familyId: String(row.family_id),
        createdBy: String(row.created_by),
        role: /** @type {'member'|'child'} */ (String(row.role)),
        birthMonth: row.birth_month === null ? null : String(row.birth_month),
        country: row.country === null ? null : String(row.country),
      }
    : null;
}

/**
 * Preview or accept a family invite. Joining as a child gives the inviter guardian rights over
 * the joiner's sharing, so the joiner confirms that role explicitly.
 * @param {Request} request @param {Env} env @param {NonNullable<Awaited<ReturnType<typeof familyInvite>>>} invite @param {Account} me
 */
async function familyInviteRequest(request, env, invite, me) {
  const db = env.DIRECTORY;
  const accept = new URL(request.url).pathname.endsWith('/accept');
  if (!accept) {
    if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
    const name = await db
      .prepare('SELECT name FROM family_names WHERE family_id=?')
      .bind(invite.familyId)
      .first();
    const from = (await (await people(env, me.accountId)).describe([invite.createdBy])).get(
      invite.createdBy,
    );
    return json({
      kind: 'family',
      family: { name: name ? String(name.name) : null },
      from,
      role: invite.role,
      // Joining as a child: the inviter becomes your guardian and manages your sharing.
      guardian: invite.role === 'child' ? from : null,
    });
  }
  if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
  const input = /** @type {any} */ (await readJson(request).catch(() => ({})));
  if (invite.role === 'child' && input?.confirm_role !== 'child')
    return invalid('Joining as a child gives the inviter guardian rights. Confirm with "child".');
  if (await membershipOf(env, me.accountId))
    return json({ error: 'conflict', message: 'You’re already in a family. Leave it first.' }, 409);
  const now = Date.now();
  const child = invite.role === 'child';
  const stores = { regionOf, storeIn };
  // The store-held consent gate stops counting consent before the directory says "child", and is
  // refreshed from the directory after (consent-gate.js), whether or not this accept wins.
  await tightenGates(
    env,
    stores,
    [me.accountId],
    now,
    child
      ? {
          requiredUntil: guardianConsentRequired(
            String(invite.birthMonth),
            String(invite.country),
            now,
          )
            ? guardianConsentRequiredUntil(String(invite.birthMonth), String(invite.country))
            : null,
        }
      : {},
  );
  // One use, even when several people accept at once: a batch is one transaction, and each
  // write happens only while the invite is still open, so only the first batch joins.
  const stillOpen = "EXISTS (SELECT 1 FROM family_invites WHERE invite_id=? AND status='open')";
  const [joined] = await db.batch([
    db
      .prepare(
        `INSERT INTO family_members(account_id,family_id,role,guardian,consent_age_reached,joined) SELECT ?,?,?,?,?,? WHERE ${stillOpen}`,
      )
      .bind(
        me.accountId,
        invite.familyId,
        'member',
        child ? invite.createdBy : null,
        child ? 0 : 1,
        now,
        invite.inviteId,
      ),
    ...(child
      ? [
          db
            .prepare(
              `INSERT OR REPLACE INTO minor_ages(account_id,birth_month,country) SELECT ?,?,? WHERE ${stillOpen}`,
            )
            .bind(me.accountId, String(invite.birthMonth), String(invite.country), invite.inviteId),
        ]
      : []),
    db
      .prepare("UPDATE family_invites SET status='accepted' WHERE invite_id=? AND status='open'")
      .bind(invite.inviteId),
  ]);
  await refreshGates(env, stores, [me.accountId], now);
  if (!joined?.meta?.changes)
    return json({ error: 'not_found', message: 'This invite link is no longer valid.' }, 404);
  return json({ status: 'joined' });
}

/** The parental notice of the host this request came to (myself.md's or Health.md's words).
 * @param {Env} env */
const hostNotice = (env) => noticeFor(hostFor(env, linkOrigin(env)).brand);

/**
 * Family changes by a signed-in person.
 * @param {Request} request @param {Env} env @param {Account} me @param {string} path @param {string} method
 */
async function familyChange(request, env, me, path, method) {
  const db = env.DIRECTORY;
  // One round trip for what every change checks; the answer comes from a second one that runs
  // the change's own writes first (familySnapshot).
  const snapshot = await familySnapshot(env, me);
  const { mine, minor } = snapshot;
  const familyIds = snapshot.rows.map((row) => String(row.account_id));
  /** A member's store-held gate with no consent to storing counted (consent-gate.js).
   * @param {Record<string, unknown>|null} row */
  const noConsentGate = (row) =>
    gateFor(
      row?.birth_month === null || row?.birth_month === undefined ? null : String(row.birth_month),
      row?.country === null || row?.country === undefined ? null : String(row.country),
      false,
      now,
    );
  /** The Family page after `writes`, and their results. @param {any[]} writes */
  const stateAfter = async (writes) => {
    const after = await familySnapshot(env, me, writes);
    return { state: await familyStateOf(env, me, after), written: after.written };
  };
  const conflict = (/** @type {string} */ message) => json({ error: 'conflict', message }, 409);
  const notAllowed = (/** @type {string} */ message) =>
    json({ error: 'not_allowed', message }, 403);
  const now = Date.now();

  if (path === '/api/cloud/family' && method === 'POST') {
    const input = z
      .object({ name: z.string().trim().min(1).max(60) })
      .strict()
      .safeParse(await readJson(request));
    if (!input.success) return invalid('A family name is 1 to 60 characters.');
    if (mine) return conflict('You’re already in a family.');
    const familyId = randomId(16);
    await db.batch([
      db
        .prepare('INSERT INTO families(family_id,organizer,created) VALUES(?,?,?)')
        .bind(familyId, me.accountId, now),
      db
        .prepare('INSERT INTO family_names(family_id,name) VALUES(?,?)')
        .bind(familyId, input.data.name),
      db
        .prepare(
          'INSERT INTO family_members(account_id,family_id,role,guardian,consent_age_reached,joined) VALUES(?,?,?,?,?,?)',
        )
        .bind(me.accountId, familyId, 'organizer', null, 1, now),
    ]);
    // Every family member gets a consent gate marker, so the marker doesn't reveal a child.
    await refreshGates(env, { regionOf, storeIn }, [me.accountId], now);
    return json(await familyState(env, me));
  }
  if (!mine) return notFound();
  const organizer = mine.role === 'organizer';

  if (path === '/api/cloud/family/invites' && method === 'POST') {
    if (!organizer) return notAllowed('Only the organizer invites people.');
    const input = /** @type {any} */ (await readJson(request));
    const role = input?.role;
    if (role !== 'member' && role !== 'child') return invalid('Invite a member or a child.');
    if (role === 'child') {
      if (!isBirthMonth(input.birth_month) || !isCountry(input.country))
        return invalid('Give the child’s birth month (YYYY-MM) and country.');
      if (consentAgeReached(input.birth_month, input.country, now))
        return invalid('They’ve reached the age of digital consent: invite them as a member.');
    }
    const token = randomId(32);
    const inviteId = randomId(16);
    const expires = now + familyInviteDays * 86_400_000;
    await db
      .prepare(
        "INSERT INTO family_invites(invite_id,token_hash,family_id,created_by,role,birth_month,country,created,expires,status) VALUES(?,?,?,?,?,?,?,?,?,'open')",
      )
      .bind(
        inviteId,
        await tokenHash(token),
        mine.familyId,
        me.accountId,
        role,
        role === 'child' ? input.birth_month : null,
        role === 'child' ? String(input.country).toUpperCase() : null,
        now,
        expires,
      )
      .run();
    return json({
      ...(await familyState(env, me)),
      invite: {
        invite_id: inviteId,
        link: `${linkOrigin(env)}/dashboard/invite#${token}`,
        expires: new Date(expires).toISOString(),
      },
    });
  }
  const withdraw = /^\/api\/cloud\/family\/invites\/([A-Za-z0-9_-]{1,40})$/.exec(path);
  if (withdraw && method === 'DELETE') {
    if (!organizer) return notAllowed('Only the organizer manages invites.');
    await db
      .prepare("UPDATE family_invites SET status='withdrawn' WHERE invite_id=? AND family_id=?")
      .bind(withdraw[1], mine.familyId)
      .run();
    return json(await familyState(env, me));
  }

  /** Remove `account` from the family, ending its family shares. @param {string} account */
  const removeMember = async (account) => {
    if (snapshot.rows.some((row) => row.guardian === account))
      return { refused: conflict('A guardian stays while their children are in the family.') };
    // Outside the family there's no guardian, so no consent counts: the store-held gate says so
    // before the directory does (consent-gate.js). It is also the state after the commit.
    const row = snapshot.member(account);
    await placeGates(env, { regionOf, storeIn }, [[account, noConsentGate(row)]], now);
    // The child's age stays (minor_ages): leaving doesn't end what we know (child-data-law.md).
    const { state } = await stateAfter([
      db.prepare('DELETE FROM family_members WHERE account_id=?').bind(account),
    ]);
    await familySharesEnd(env, account);
    return { state };
  };

  if (path === '/api/cloud/family/leave' && method === 'POST') {
    const input = /** @type {any} */ (await readJson(request));
    if (input?.confirm !== 'leave') return invalid('Confirm with "leave".');
    if (minor) return notAllowed('Your guardian can remove you from the family.');
    const others = await db
      .prepare('SELECT COUNT(*) AS n FROM family_members WHERE family_id=? AND account_id<>?')
      .bind(mine.familyId, me.accountId)
      .first();
    if (organizer && Number(others?.n) > 0)
      return conflict('Remove the other members first, or ask one of them to organize.');
    const removed = await removeMember(me.accountId);
    if (removed.refused) return removed.refused;
    if (organizer)
      await db.batch([
        db.prepare('DELETE FROM families WHERE family_id=?').bind(mine.familyId),
        db.prepare('DELETE FROM family_names WHERE family_id=?').bind(mine.familyId),
        db
          .prepare("UPDATE family_invites SET status='withdrawn' WHERE family_id=?")
          .bind(mine.familyId),
      ]);
    return json(await familyState(env, me));
  }

  const member = /^\/api\/cloud\/family\/members\/([A-Za-z0-9_-]{22})$/.exec(path);
  if (member && method === 'DELETE') {
    const target = await (await people(env, me.accountId)).resolve(member[1], familyIds);
    if (!target || target === me.accountId) return notFound();
    const theirs = snapshot.member(target);
    if (!organizer && theirs?.guardian !== me.accountId)
      return notAllowed('Only the organizer, or a child’s guardian, removes members.');
    const removed = await removeMember(target);
    if (removed.refused) return removed.refused;
    return json(removed.state);
  }

  if (path === '/api/cloud/family/consents' && method === 'POST') {
    const input = z
      .object({
        child: z.string().length(handleLength),
        purpose: z.enum(['collection', 'disclosure']),
        notice_version: z.string().trim().min(1).max(60),
      })
      .strict()
      .safeParse(await readJson(request));
    if (!input.success)
      return invalid(
        'Give the child, the purpose (collection or disclosure) and the notice version.',
      );
    // A consent names the notice that was shown: only this host's current one
    // (core/parental-notice.js), so a record always names the text the guardian read.
    const { version: noticeVersion } = hostNotice(env);
    if (input.data.notice_version !== noticeVersion)
      return json(
        {
          error: 'invalid_request',
          message: 'The consent notice has changed: show the current one.',
          notice_version: noticeVersion,
        },
        400,
      );
    const child = await (await people(env, me.accountId)).resolve(input.data.child, familyIds);
    if (!child) return notFound();
    const theirs = snapshot.member(child);
    if (theirs?.guardian !== me.accountId) return notAllowed('Only the child’s guardian consents.');
    const state = snapshot.consentState(theirs);
    if (!state.required) return conflict('This child doesn’t need a guardian’s consent.');
    if (state[input.data.purpose]) return conflict('Consent for this is already verified.');
    const consentId = randomId(16);
    const { state: after } = await stateAfter([
      requestConsentStatement(db, {
        consentId,
        child,
        guardian: me.accountId,
        purpose: input.data.purpose,
        noticeVersion: input.data.notice_version,
        nowMs: now,
      }),
    ]);
    // Consent counts once a verification method completes (docs/cloud/child-data-law.md): a card
    // check (POST /api/cloud/family/consents/card-check) when Stripe is configured.
    return json(
      Object.assign(after, {
        consent: {
          consent_id: consentId,
          status: 'pending',
          verification: cardCheckAvailable(env) ? 'card_check' : 'unavailable',
        },
      }),
      202,
    );
  }

  if (path === '/api/cloud/family/consents/card-check' && method === 'POST') {
    const input = z
      .object({ child: z.string().length(handleLength) })
      .strict()
      .safeParse(await readJson(request));
    if (!input.success) return invalid('Give the child.');
    if (!cardCheckAvailable(env))
      return json({ error: 'unavailable', message: 'Card checks are not available yet.' }, 503);
    const family = (
      await db
        .prepare('SELECT account_id FROM family_members WHERE family_id=?')
        .bind(mine.familyId)
        .all()
    ).results.map((row) => String(row.account_id));
    const child = await (await people(env, me.accountId)).resolve(input.data.child, family);
    if (!child) return notFound();
    const theirs = await membershipOf(env, child);
    if (theirs?.guardian !== me.accountId) return notAllowed('Only the child’s guardian consents.');
    const age = await db
      .prepare('SELECT country FROM minor_ages WHERE account_id=?')
      .bind(child)
      .first();
    if (!age || !(await guardianConsentState(db, child, now)).required)
      return conflict('This child doesn’t need a guardian’s consent.');
    try {
      const check = await startCardCheck(env, db, {
        child,
        childHandle: input.data.child,
        guardian: me.accountId,
        country: String(age.country),
        nowMs: now,
      });
      return json({ card_check: check }, 201);
    } catch (error) {
      return cardCheckRefusal(error);
    }
  }

  if (path === '/api/cloud/family/consents/card-check/complete' && method === 'POST') {
    const input = z
      .object({ session_id: z.string().min(1).max(250) })
      .strict()
      .safeParse(await readJson(request));
    if (!input.success) return invalid('Give the card check’s session_id.');
    try {
      const done = await completeCardCheck(env, db, input.data.session_id, {
        guardian: me.accountId,
        nowMs: now,
      });
      return json(
        Object.assign(await familyState(env, me), {
          card_check: { status: 'verified', refunded: true, purposes: done.verified },
        }),
      );
    } catch (error) {
      return cardCheckRefusal(error);
    }
  }
  /** The caller's ward named by `handle` (per viewer), or a refusal. @param {string} handle */
  const wardOf = async (handle) => {
    if (!mine) return { refused: notFound() };
    const child = await (await people(env, me.accountId)).resolve(handle, familyIds);
    if (!child) return { refused: notFound() };
    const theirs = snapshot.member(child);
    if (theirs?.guardian !== me.accountId)
      return { refused: notAllowed('Only the child’s guardian can do this.') };
    return { child };
  };

  if (path === '/api/cloud/family/consents/withdraw' && method === 'POST') {
    const input = z
      .object({
        child: z.string().length(handleLength),
        purpose: z.enum(['collection', 'disclosure']),
      })
      .strict()
      .safeParse(await readJson(request));
    if (!input.success)
      return invalid('Give the child and the purpose (collection or disclosure).');
    const ward = await wardOf(input.data.child);
    if (ward.refused) return ward.refused;
    const child = /** @type {string} */ (ward.child);
    // A withdrawal reaches the store-held gate first (consent-gate.js): no consent to storing
    // counts, which is also the state after the commit.
    if (input.data.purpose === 'collection') {
      const row = snapshot.member(child);
      await placeGates(env, { regionOf, storeIn }, [[child, noConsentGate(row)]], now);
    }
    const { state: after, written } = await stateAfter([
      withdrawConsentStatement(db, { child, guardian: me.accountId, purpose: input.data.purpose }),
    ]);
    const withdrawn = Number(written[0]?.meta?.changes ?? 0);
    // Withdrawing consent to sharing stops every share of the child's data at once. Withdrawing
    // consent to storing stops uploads (ingest's gate); deleting is a separate choice.
    if (input.data.purpose === 'disclosure') {
      const region = await regionOf(env, child);
      if (region)
        await manageIn(
          storeIn(env, child, region),
          { account: me.accountId, principal: 'person' },
          { owner: child, type: 'stop_all' },
        );
    }
    return json(
      Object.assign(after, {
        withdrawn: { purpose: input.data.purpose, consents: withdrawn },
      }),
    );
  }

  const childDelete = /^\/api\/cloud\/family\/children\/([A-Za-z0-9_-]{22})\/delete$/.exec(path);
  if (childDelete && method === 'POST') {
    const ward = await wardOf(String(childDelete[1]));
    if (ward.refused) return ward.refused;
    const child = /** @type {string} */ (ward.child);
    // Only while the guardian manages the child (under the age of digital consent).
    if ((await readDirectory(db, child, [])).get(child)?.consentAgeReached !== false)
      return notAllowed('They manage their own data now.');
    const selection = deleteRequest(await readJson(request));
    if (!selection)
      return invalid(
        'Send {"selection": {...}, "confirm": "delete"}; selection type all, dates, metrics or app.',
      );
    // A guardian deletes a child's data but has no route to disconnect the child's devices;
    // "disconnect and delete" stays the person's own (storage.js) until that is decided.
    if (selection.type === 'app' && selection.disconnect)
      return invalid('"disconnect" is not available for a child\'s data.');
    const region = await regionOf(env, child);
    if (!region) return json({ error: 'Nothing is stored.' }, 404);
    // The same answer as the person's own delete: 200, 202 with the job, or 429.
    return deleteAnswer(() =>
      /** @type {any} */ (storeIn(env, child, region)).deleteData(selection, child, now),
    );
  }
  // The guardian follows a delete of the child's data (a 202 from the route above): only delete
  // jobs, with the same rule as the delete; an unknown id, another child's or an export is 404.
  const childJob =
    /^\/api\/cloud\/family\/children\/([A-Za-z0-9_-]{22})\/jobs\/(job_[A-Za-z0-9_-]{1,40})$/.exec(
      path,
    );
  if (childJob && method === 'GET') {
    const ward = await wardOf(String(childJob[1]));
    if (ward.refused) return ward.refused;
    const child = /** @type {string} */ (ward.child);
    if ((await readDirectory(db, child, [])).get(child)?.consentAgeReached !== false)
      return notFound();
    const region = await regionOf(env, child);
    const job = region
      ? await /** @type {any} */ (storeIn(env, child, region)).job(String(childJob[2]))
      : null;
    if (!job || job.kind !== 'delete') return notFound();
    return json(job);
  }
  return json({ error: 'Unknown family request.' }, 404);
}
