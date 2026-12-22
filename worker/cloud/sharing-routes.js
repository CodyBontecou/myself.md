// Sharing routes for the web pages and agents (docs/cloud/sharing-api.md): names, contacts,
// shares and invites, shared with me, reads and daily series, and the access log.
//
// Every decision about access is made in the owner's CloudStore (sharing-store.js, read.js);
// this file maps signed-in callers, opaque per-viewer handles and snake_case JSON onto it.
// People are never shown by account id, and nothing here can tell a stranger whether an account
// exists.
import { z } from 'zod';
import { sorted } from '../../core/collections.js';
import { shareCategories } from '../../core/metric-registry.js';
import { accountOf, existingAccount, regionOf, storeIn } from './accounts.js';
import { SharingError, tokenHash } from './sharing-store.js';

/** Clients whose tokens act for the person at the web page; every other OAuth client is an agent. */
const personClients = new Set(['myselfmd-dashboard']);
const handleLength = 22;
const maxSeriesDays = 3700;
const maxCompare = 6;
const encoder = new TextEncoder();

/** @typedef {{subject:string, client:string|null, country?:string|null}} Caller */
/** @typedef {{accountId:string, region:'us'|'eu'}} Account */
/** @typedef {{id:string, name:string|null, initial:string|null}} Person */

/** @param {unknown} body @param {number} status */
function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
/** @param {string} message */
const invalid = (message) => json({ error: 'invalid_request', message }, 400);
const notFound = () => json({ error: 'not_found' }, 404);
/** @param {Env} env @param {string} page @param {string} message */
function handoff(env, page, message) {
  return json({ error: 'handoff_required', message, manage_url: `${env.PUBLIC_URL}${page}` }, 403);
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
  const db = env.DIRECTORY;
  const rows = await db
    .prepare(
      `SELECT account_id AS id FROM family_members
         WHERE family_id=(SELECT family_id FROM family_members WHERE account_id=?1)
       UNION SELECT audience_id FROM share_edges WHERE owner=?1 AND audience_type='person'
       UNION SELECT owner FROM share_edges WHERE audience_type='person' AND audience_id=?1
       UNION SELECT owner FROM share_edges WHERE audience_type='family'
         AND audience_id=(SELECT family_id FROM family_members WHERE account_id=?1)`,
    )
    .bind(me)
    .all();
  return new Set(rows.results.map((row) => String(row.id)).filter((id) => id !== me));
}

/** Names and handles for `me`. @param {Env} env @param {string} me */
async function people(env, me) {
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
      const blocked = personOnly('/cloud/sharing', 'Your sharing name is set by you on the web.');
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
      const related = [...(await relatedAccounts(env, me.accountId))];
      const family = await env.DIRECTORY.prepare(
        'SELECT account_id FROM family_members WHERE family_id=(SELECT family_id FROM family_members WHERE account_id=?)',
      )
        .bind(me.accountId)
        .all();
      const inFamily = new Set(family.results.map((row) => String(row.account_id)));
      const edges = await env.DIRECTORY.prepare(
        `SELECT audience_id AS other, 'out' AS way FROM share_edges WHERE owner=?1 AND audience_type='person'
         UNION SELECT owner, 'in' FROM share_edges WHERE audience_type='person' AND audience_id=?1
         UNION SELECT owner, 'in' FROM share_edges WHERE audience_type='family'
           AND audience_id=(SELECT family_id FROM family_members WHERE account_id=?1)`,
      )
        .bind(me.accountId)
        .all();
      /** @param {string} way */
      const direction = (way) =>
        new Set(edges.results.filter((r) => r.way === way).map((r) => String(r.other)));
      const youShare = direction('out');
      const sharesWithYou = direction('in');
      /** @param {string} account */
      const sharing = (account) => {
        if (youShare.has(account)) return sharesWithYou.has(account) ? 'both' : 'you_share';
        return sharesWithYou.has(account) ? 'shares_with_you' : 'none';
      };
      const named = await (await people(env, me.accountId)).describe(related);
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
        return json(
          await sharesOut(
            env,
            me,
            await ownStore(me).manageShares(actor(me), { owner: me.accountId, type: 'list' }),
          ),
        );
      }
      const blocked = personOnly('/cloud/sharing', 'Changing what you share needs you on the web.');
      if (blocked) return blocked;
      const account = await ensureMe();
      const store = ownStore(account);
      const owner = account.accountId;
      /** @param {Record<string, unknown>} action */
      const manage = async (action) =>
        json(
          await sharesOut(
            env,
            account,
            await store.manageShares(actor(account), { owner, ...action }),
          ),
        );
      if (path === '/api/cloud/shares' && method === 'PUT') {
        const input = /** @type {any} */ (await readJson(request));
        const audience = input?.intent?.audience;
        /** @type {{type:'person', account:string}|{type:'family', familyId:string}} */
        let resolved;
        if (audience?.type === 'family') {
          const row = await env.DIRECTORY.prepare(
            'SELECT family_id FROM family_members WHERE account_id=?',
          )
            .bind(owner)
            .first();
          if (!row) return invalid('You are not in a family yet.');
          resolved = { type: 'family', familyId: String(row.family_id) };
        } else if (audience?.type === 'person') {
          const target = await (
            await people(env, owner)
          ).resolve(audience.person, await relatedAccounts(env, owner));
          if (!target) return invalid('Choose someone from your contacts, or invite them.');
          resolved = { type: 'person', account: target };
        } else return invalid('Choose who to share with.');
        return await manage({ type: 'save', intent: intentIn(input.intent, resolved) });
      }
      if (path === '/api/cloud/shares/stop-all' && method === 'POST') {
        const input = /** @type {any} */ (await readJson(request));
        if (input?.confirm !== 'stop') return invalid('Confirm with "stop".');
        return await manage({ type: 'stop_all' });
      }
      if (path === '/api/cloud/shares/invites' && method === 'POST') {
        const input = /** @type {any} */ (await readJson(request));
        const result = /** @type {any} */ (
          await store.manageShares(actor(account), {
            owner,
            type: 'invite_create',
            intent: intentIn(input?.intent, null),
          })
        );
        return json({
          ...(await sharesOut(env, account, result)),
          invite: {
            invite_id: result.invite.inviteId,
            link: `${env.PUBLIC_URL}/cloud/invite#${result.invite.token}`,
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
      const blocked = personOnly('/cloud/shared', 'Opening an invite needs you on the web.');
      if (blocked) return blocked;
      const hash = await tokenHash(/** @type {string} */ (invite[1]));
      const route = await env.DIRECTORY.prepare(
        'SELECT kind,owner FROM invite_routes WHERE token_hash=? AND expires>?',
      )
        .bind(hash, Date.now())
        .first();
      if (!route || route.kind !== 'share')
        return json({ error: 'not_found', message: 'This invite link is no longer valid.' }, 404);
      const ownerId = String(route.owner);
      const region = await regionOf(env, ownerId);
      if (!region) return notFound();
      const store = storeIn(env, ownerId, region);
      if (!invite[2]) {
        if (method !== 'GET') return json({ error: 'Use GET.' }, 405);
        const viewer = await ensureMe();
        const view = /** @type {any} */ (
          await store.manageShares(actor(viewer), {
            owner: ownerId,
            type: 'invite_view',
            tokenHash: hash,
          })
        );
        const from = (await (await people(env, viewer.accountId)).describe([ownerId])).get(ownerId);
        return json({ kind: 'share', from, categories: view.grid, expires: view.expires });
      }
      if (method !== 'POST') return json({ error: 'Use POST.' }, 405);
      const viewer = await ensureMe();
      await store.manageShares(actor(viewer), {
        owner: ownerId,
        type: 'invite_accept',
        tokenHash: hash,
      });
      return json({ status: 'accepted' });
    }

    // -------------------------------------------------------------- shared with me
    if (path === '/api/cloud/shared-with-me') {
      if (method !== 'GET') return json({ error: 'Use GET.' }, 405);
      if (!me) return json({ account: null, owners: [] });
      const edges = await env.DIRECTORY.prepare(
        `SELECT DISTINCT e.owner, a.region FROM share_edges e JOIN cloud_accounts a ON a.account_id=e.owner
         WHERE (e.audience_type='person' AND e.audience_id=?1)
            OR (e.audience_type='family' AND e.audience_id=(SELECT family_id FROM family_members WHERE account_id=?1))`,
      )
        .bind(me.accountId)
        .all();
      const hidden = new Set(
        (
          await env.DIRECTORY.prepare('SELECT owner FROM shared_hidden WHERE viewer=?')
            .bind(me.accountId)
            .all()
        ).results.map((row) => String(row.owner)),
      );
      const views = await Promise.all(
        edges.results
          .map((row) => [String(row.owner), /** @type {'us'|'eu'} */ (String(row.region))])
          .filter(([owner]) => owner !== me.accountId)
          .map(async ([owner, region]) => ({
            owner: /** @type {string} */ (owner),
            view: /** @type {any} */ (
              await storeIn(
                env,
                /** @type {string} */ (owner),
                /** @type {'us'|'eu'} */ (region),
              ).manageShares(actor(me), { owner, type: 'viewer_summary' })
            ),
          })),
      );
      const covered = views.filter((v) => v.view.covered);
      const named = await (await people(env, me.accountId)).describe(covered.map((v) => v.owner));
      return json({
        owners: covered.map((v) => ({
          person: named.get(v.owner),
          categories: v.view.categories,
          expires: v.view.expires,
          via: v.view.via,
          hidden: hidden.has(v.owner),
        })),
      });
    }
    const hide = /^\/api\/cloud\/shared-with-me\/([A-Za-z0-9_-]{22})\/hidden$/.exec(path);
    if (hide) {
      if (method !== 'PUT') return json({ error: 'Use PUT.' }, 405);
      const blocked = personOnly('/cloud/shared', 'Hiding someone needs you on the web.');
      if (blocked) return blocked;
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
      const viewer = {
        account: me.accountId,
        principal,
        client: {
          kind: isPerson ? 'web' : 'mcp',
          id: caller.client ?? 'unknown',
          name: isPerson ? 'myself.md' : (caller.client ?? 'Assistant'),
        },
      };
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
          await ownStore(owner).readAs(viewer, { owner: owner.accountId, query: input?.query })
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
      const series = await Promise.all(
        (owners.length ? owners : ['']).map(async (handle) => {
          const owner = await ownerOf(handle);
          return {
            owner: handle || null,
            days: owner
              ? await dailySeries(ownStore(owner), viewer, owner.accountId, metric, start, end)
              : [],
          };
        }),
      );
      if (series.some((s) => s.days === null)) return invalid('That metric isn’t a daily number.');
      return json({ metric_id: metric, unit: null, series });
    }

    // -------------------------------------------------------------- access log
    if (path === '/api/cloud/access-log') {
      if (method !== 'GET') return json({ error: 'Use GET.' }, 405);
      if (!me) return json({ account: null, entries: [], next_before: null });
      const names = await people(env, me.accountId);
      const store = ownStore(me);
      const all = /** @type {any} */ (
        await store.manageShares(actor(me), { owner: me.accountId, type: 'access_log', limit: 1 })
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
        await store.manageShares(actor(me), {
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
  const named = await names.describe(accounts);
  const family = await env.DIRECTORY.prepare(
    `SELECT family_id, (SELECT COUNT(*) FROM family_members f WHERE f.family_id=m.family_id) AS size
     FROM family_members m WHERE account_id=?`,
  )
    .bind(me.accountId)
    .first();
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
 * @returns {Promise<Array<{date:string, value:number}>|null>}
 */
async function dailySeries(store, viewer, owner, metric, start, end) {
  /** @type {Map<string, {source:string, value:number}>} */
  const days = new Map();
  /** @type {string|null} */
  let cursor = null;
  for (let page = 0; page < 100; page += 1) {
    const { response } = /** @type {any} */ (
      // oxlint-disable-next-line eslint/no-await-in-loop -- each page needs the previous cursor
      await store.readAs(viewer, {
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
    for (const item of response.items) {
      if (!item.owner_date || !item.inline) continue;
      if (typeof item.value !== 'number' || !Number.isFinite(item.value)) return null;
      const current = days.get(item.owner_date);
      // Several sources for one day: the first source by id, so the choice is stable.
      if (!current || item.source_id < current.source)
        days.set(item.owner_date, { source: item.source_id, value: item.value });
    }
    cursor = response.next_cursor;
    if (cursor === null) break;
  }
  return sorted([...days.entries()], ([a], [b]) => (a < b ? -1 : 1)).map(([date, { value }]) => ({
    date,
    value,
  }));
}
