// Sharing entry points, owned by the sharing workstream (docs/cloud/read-api.md).
//
// CloudStore delegates `manageShares` here. Everything that decides access is in core/
// (data-share.js is the contract port, share-intent.js turns the share screen's choices into
// contract shares). This file stores shares in the owner's CloudStore and keeps the D1 hints
// (share_edges) in step. Health values never pass through it.
import { sorted } from '../../core/collections.js';
import { mayManage, operationAllowed, parseDataShare } from '../../core/data-share.js';
import {
  effectiveAccess,
  intentApps,
  intentNarrows,
  intentSelectsNothing,
  materializeShare,
  parseShareIntent,
  shareGridRow,
} from '../../core/share-intent.js';

/** @typedef {import('./sharing-schema.js').SqlLike} SqlLike */
/** @typedef {import('../../core/share-intent.js').ShareIntent} ShareIntent */
/** @typedef {import('../../core/data-share.js').Directory} Directory */
/** @typedef {import('../../core/data-share.js').DirectoryAccount} DirectoryAccount */
/** The D1 surface sharing uses, so checks can run it on node:sqlite.
 * @typedef {{prepare(query:string):{bind(...values:Array<string|number|null>):{first():Promise<Record<string,unknown>|null>, all():Promise<{results:Array<Record<string,unknown>>}>, run():Promise<unknown>}}}} D1Like */
/** What sharing needs from CloudStore.
 * @typedef {{sql:SqlLike, ctx:{storage:{transactionSync<T>(action:()=>T):T}}, env:{DIRECTORY:D1Like}, coverage?:()=>Array<{metric_id:string}>}} SharingHost */
/** The signed-in caller, resolved by the Worker from the session, never from a request body.
 * @typedef {{account:string, principal:'person'|'agent'|'upload_token'}} Actor */

/** A refusal the Worker turns into an HTTP or MCP error. `status` follows HTTP. */
export class SharingError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.name = 'SharingError';
    this.status = status;
  }
}

const accessLogDays = 365;
const day = 86_400_000;

/** @returns {string} 22 base64url characters. */
function newShareId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}
/** @param {ShareIntent['audience']} audience */
function audienceKey(audience) {
  return audience.type === 'person' ? `person:${audience.account}` : `family:${audience.familyId}`;
}

// ---------------------------------------------------------------- directory (D1)

/**
 * Directory rows for the given accounts, plus every member of the owner's family. An account
 * that is not a myself.md Cloud account is absent, so no share reaches it.
 * @param {D1Like} db @param {string} owner @param {readonly string[]} others
 * @returns {Promise<Map<string, DirectoryAccount>>}
 */
export async function readDirectory(db, owner, others) {
  const ids = sorted([...new Set([owner, ...others])]);
  const marks = ids.map(() => '?').join(',');
  const rows = await db
    .prepare(
      `SELECT a.account_id, m.family_id, m.guardian, m.consent_age_reached FROM cloud_accounts a
       LEFT JOIN family_members m ON m.account_id=a.account_id
       WHERE a.account_id IN (${marks})
          OR m.family_id=(SELECT family_id FROM family_members WHERE account_id=?)`,
    )
    .bind(...ids, owner)
    .all();
  /** @type {Map<string, DirectoryAccount>} */
  const directory = new Map();
  for (const row of rows.results)
    directory.set(String(row.account_id), {
      familyId: row.family_id === null ? null : String(row.family_id),
      guardian: row.guardian === null || row.guardian === undefined ? null : String(row.guardian),
      // No family row: an adult account on its own. Children always have a family row.
      consentAgeReached: row.family_id === null ? true : Number(row.consent_age_reached) === 1,
    });
  return directory;
}

// ---------------------------------------------------------------- shares in CloudStore

/** @typedef {{shareId:string, audienceKey:string, intent:ShareIntent, document:Record<string,unknown>|null, revision:number, created:number, updated:number}} ShareRow */

/** @param {SqlLike} sql @returns {ShareRow[]} */
function shareRows(sql) {
  return sql
    .exec(
      'SELECT share_id,audience_key,intent,document,revision,created,updated FROM sharing_shares ORDER BY share_id',
    )
    .toArray()
    .map((row) => ({
      shareId: String(row.share_id),
      audienceKey: String(row.audience_key),
      intent: parseShareIntent(JSON.parse(String(row.intent))),
      document: row.document === null ? null : JSON.parse(String(row.document)),
      revision: Number(row.revision),
      created: Number(row.created),
      updated: Number(row.updated),
    }));
}
/**
 * The owner's active contract shares, parsed. Readers use only these; a row whose intent has no
 * matching data yet (document null) shares nothing.
 * @param {SqlLike} sql
 */
export function ownerShares(sql) {
  return shareRows(sql).flatMap((row) => (row.document ? [parseDataShare(row.document)] : []));
}
/**
 * The account this store belongs to. The first caller records it; any later mismatch is a
 * routing bug and fails closed.
 * @param {SqlLike} sql @param {string} owner
 */
export function bindOwner(sql, owner) {
  const row = sql.exec('SELECT account_id FROM sharing_owner').toArray()[0];
  if (!row) sql.exec('INSERT INTO sharing_owner(account_id) VALUES(?)', owner);
  else if (String(row.account_id) !== owner)
    throw new SharingError(500, 'This store belongs to another account.');
}
/** Metric ids present in the owner's store (the owner index's coverage). @param {SharingHost} host */
function catalogOf(host) {
  return [...new Set((host.coverage?.() ?? []).map((c) => c.metric_id))];
}

/** @param {D1Like} db @param {string} owner @param {ShareRow} row */
async function writeEdge(db, owner, row) {
  const audience = row.intent.audience;
  const type = audience.type;
  const id = audience.type === 'person' ? audience.account : audience.familyId;
  if (!row.document) {
    await db
      .prepare('DELETE FROM share_edges WHERE owner=? AND audience_type=? AND audience_id=?')
      .bind(owner, type, id)
      .run();
    return;
  }
  const expires = row.intent.until === null ? null : Date.parse(row.intent.until);
  await db
    .prepare(
      `INSERT INTO share_edges(owner,audience_type,audience_id,share_id,revision,expires,apps) VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(owner,audience_type,audience_id) DO UPDATE SET share_id=excluded.share_id,
       revision=excluded.revision, expires=excluded.expires, apps=excluded.apps`,
    )
    .bind(
      owner,
      type,
      id,
      row.shareId,
      row.revision,
      expires,
      JSON.stringify(intentApps(row.intent)),
    )
    .run();
}
/** Make D1's hints match the owner's shares exactly. @param {D1Like} db @param {string} owner @param {ShareRow[]} rows */
async function reconcileEdges(db, owner, rows) {
  const live = rows.filter((r) => r.document);
  const keep = new Set(live.map((r) => r.audienceKey));
  const edges = await db
    .prepare('SELECT audience_type,audience_id FROM share_edges WHERE owner=?')
    .bind(owner)
    .all();
  await Promise.all(
    edges.results
      .filter((edge) => !keep.has(`${String(edge.audience_type)}:${String(edge.audience_id)}`))
      .map((edge) =>
        db
          .prepare('DELETE FROM share_edges WHERE owner=? AND audience_type=? AND audience_id=?')
          .bind(owner, String(edge.audience_type), String(edge.audience_id))
          .run(),
      ),
  );
  await Promise.all(live.map((row) => writeEdge(db, owner, row)));
}

/** @param {ShareRow} row @param {string[]} catalog */
function presentRow(row, catalog) {
  const parsed = row.document ? parseDataShare(row.document) : null;
  return {
    shareId: row.shareId,
    audience: row.intent.audience,
    intent: row.intent,
    revision: row.revision,
    pending: parsed === null,
    grid: parsed ? shareGridRow(parsed, catalog) : null,
    updated: row.updated,
  };
}

/**
 * The sharing state an owner (or a minor's guardian) sees: every share, its grid row, and what
 * each person ends up seeing.
 * @param {SharingHost} host @param {string} owner @param {Directory} directory @param {number} nowMs
 */
function sharingState(host, owner, directory, nowMs) {
  const catalog = catalogOf(host);
  const rows = shareRows(host.sql);
  return {
    shares: rows.map((row) => presentRow(row, catalog)),
    effective: effectiveAccess(owner, ownerShares(host.sql), directory, catalog, nowMs * 1000),
  };
}

/**
 * Share management by a signed-in person: list, save (create, change or set to None), revoke,
 * stop all sharing, and read the access log. Agents and upload credentials are refused
 * (contract: only a person may manage). Below the age of digital consent the guardian widens;
 * the child and the guardian may narrow.
 * @param {unknown} store CloudStore (see SharingHost) @param {unknown} actorInput @param {unknown} actionInput
 */
export async function manageShares(store, actorInput, actionInput) {
  const host = /** @type {SharingHost} */ (store);
  const actor = /** @type {Actor} */ (actorInput);
  const action = /** @type {Record<string, unknown>} */ (actionInput);
  if (!actor || typeof actor.account !== 'string' || !action || typeof action.owner !== 'string')
    throw new SharingError(400, 'Invalid sharing request.');
  if (!operationAllowed(actor.principal, 'manage'))
    throw new SharingError(403, 'Only a signed-in person can change sharing.');
  const owner = action.owner;
  const nowMs = Date.now();
  bindOwner(host.sql, owner);
  const db = host.env.DIRECTORY;
  const rows = shareRows(host.sql);
  const audiences = rows.flatMap((r) =>
    r.intent.audience.type === 'person' ? [r.intent.audience.account] : [],
  );
  /** @type {ShareIntent|null} */
  let intent = null;
  if (action.type === 'save') {
    try {
      intent = parseShareIntent(action.intent);
    } catch (error) {
      throw new SharingError(400, error instanceof Error ? error.message : 'Invalid share.');
    }
    if (intent.audience.type === 'person') audiences.push(intent.audience.account);
  }
  const directory = await readDirectory(db, owner, [actor.account, ...audiences]);
  /** @param {'share_widen'|'share_narrow'|'delete'} kind */
  const allowed = (kind) => mayManage(actor.account, actor.principal, kind, owner, directory);
  const denied = () => new SharingError(403, 'You cannot change this person’s sharing.');

  switch (action.type) {
    case 'list': {
      if (!allowed('share_narrow')) throw denied();
      await reconcileEdges(db, owner, rows);
      return sharingState(host, owner, directory, nowMs);
    }
    case 'save': {
      const chosen = /** @type {ShareIntent} */ (intent);
      const key = audienceKey(chosen.audience);
      const previous = rows.find((r) => r.audienceKey === key) ?? null;
      const narrowing =
        intentSelectsNothing(chosen) || intentNarrows(previous?.intent ?? null, chosen);
      if (!allowed(narrowing ? 'share_narrow' : 'share_widen')) throw denied();
      const ownerFamily = directory.get(owner)?.familyId ?? null;
      if (chosen.audience.type === 'family' && chosen.audience.familyId !== ownerFamily)
        throw new SharingError(400, 'You can only share with your own family.');
      if (chosen.audience.type === 'person') {
        if (chosen.audience.account === owner)
          throw new SharingError(400, 'You can’t share with yourself.');
        if (!directory.has(chosen.audience.account))
          throw new SharingError(404, 'No myself.md account with that id.');
      }
      if (intentSelectsNothing(chosen)) {
        if (previous)
          host.sql.exec('DELETE FROM sharing_shares WHERE share_id=?', previous.shareId);
        await reconcileEdges(db, owner, shareRows(host.sql));
        return sharingState(host, owner, directory, nowMs);
      }
      const shareId = previous?.shareId ?? newShareId();
      const revision = (previous?.revision ?? 0) + 1;
      /** @type {Record<string, unknown>|null} */
      let document;
      try {
        document = materializeShare(chosen, { shareId, owner, revision, catalog: catalogOf(host) });
      } catch (error) {
        throw new SharingError(400, error instanceof Error ? error.message : 'Invalid share.');
      }
      host.ctx.storage.transactionSync(() => {
        host.sql.exec(
          `INSERT INTO sharing_shares(share_id,audience_key,intent,document,revision,created,updated)
           VALUES(?,?,?,?,?,?,?) ON CONFLICT(audience_key) DO UPDATE SET intent=excluded.intent,
           document=excluded.document, revision=excluded.revision, updated=excluded.updated`,
          shareId,
          key,
          JSON.stringify(chosen),
          document === null ? null : JSON.stringify(document),
          revision,
          previous?.created ?? nowMs,
          nowMs,
        );
      });
      await reconcileEdges(db, owner, shareRows(host.sql));
      return sharingState(host, owner, directory, nowMs);
    }
    case 'revoke': {
      if (!allowed('share_narrow')) throw denied();
      if (typeof action.shareId !== 'string') throw new SharingError(400, 'Choose a share.');
      host.sql.exec('DELETE FROM sharing_shares WHERE share_id=?', action.shareId);
      await reconcileEdges(db, owner, shareRows(host.sql));
      return sharingState(host, owner, directory, nowMs);
    }
    case 'stop_all': {
      if (!allowed('share_narrow')) throw denied();
      host.sql.exec('DELETE FROM sharing_shares');
      await reconcileEdges(db, owner, []);
      return sharingState(host, owner, directory, nowMs);
    }
    case 'access_log': {
      if (!allowed('share_narrow')) throw denied();
      return { entries: readAccessLog(host.sql, action, nowMs) };
    }
    default:
      throw new SharingError(400, 'Unknown sharing action.');
  }
}

/**
 * Re-materialize every share after the owner's catalog changed (called by the store after
 * promotion or deletion). A share whose granted metrics change gets a new revision.
 * @param {unknown} store CloudStore (see SharingHost) @param {string} owner
 */
export async function sharingCatalogChanged(store, owner) {
  const host = /** @type {SharingHost} */ (store);
  bindOwner(host.sql, owner);
  const catalog = catalogOf(host);
  const nowMs = Date.now();
  const rows = shareRows(host.sql);
  for (const row of rows) {
    let next;
    try {
      next = materializeShare(row.intent, {
        shareId: row.shareId,
        owner,
        revision: row.revision,
        catalog,
      });
    } catch {
      // Over the contract's metric limit: keep the previous, narrower share until the owner
      // chooses again. Never widen past what was saved.
      continue;
    }
    const same = JSON.stringify(next) === JSON.stringify(row.document);
    if (same) continue;
    const revision = row.revision + 1;
    const document = next === null ? null : { ...next, revision };
    host.sql.exec(
      'UPDATE sharing_shares SET document=?, revision=?, updated=? WHERE share_id=?',
      document === null ? null : JSON.stringify(document),
      revision,
      nowMs,
      row.shareId,
    );
  }
  await reconcileEdges(host.env.DIRECTORY, owner, shareRows(host.sql));
}

// ---------------------------------------------------------------- access log

/** One read by someone other than the owner. Never values, never individual record dates.
 * @typedef {{viewer:string, principal:'person'|'agent', clientKind:'web'|'mcp'|'in_app_agent'|'scheduled', clientName:string, operation:string, categories:string[], firstDate:string|null, lastDate:string|null, records:number, artifacts:number, shareIds:string[]}} AccessEntry */

/** @param {SqlLike} sql @param {AccessEntry} entry @param {number} nowMs */
export function logAccess(sql, entry, nowMs) {
  sql.exec(
    `INSERT INTO sharing_access_log(at,viewer,principal,client_kind,client_name,operation,categories,first_date,last_date,records,artifacts,share_ids)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    nowMs,
    entry.viewer,
    entry.principal,
    entry.clientKind,
    entry.clientName.slice(0, 80),
    entry.operation,
    JSON.stringify(sorted(entry.categories)),
    entry.firstDate,
    entry.lastDate,
    entry.records,
    entry.artifacts,
    JSON.stringify(sorted(entry.shareIds)),
  );
  sql.exec('DELETE FROM sharing_access_log WHERE at<?', nowMs - accessLogDays * day);
}

/**
 * "Who looked at my data", newest first. Filters: one viewer, assistants only (anything but the
 * person on the web), entries before an id (paging).
 * @param {SqlLike} sql @param {Record<string, unknown>} filter @param {number} nowMs
 */
export function readAccessLog(sql, filter, nowMs) {
  const limit = Math.min(Math.max(Number(filter.limit) || 50, 1), 200);
  const conditions = ['at>=?'];
  /** @type {Array<string|number>} */
  const values = [nowMs - accessLogDays * day];
  if (typeof filter.viewer === 'string') {
    conditions.push('viewer=?');
    values.push(filter.viewer);
  }
  if (filter.assistantsOnly === true) conditions.push("client_kind<>'web'");
  if (Number.isSafeInteger(filter.before)) {
    conditions.push('id<?');
    values.push(Number(filter.before));
  }
  return sql
    .exec(
      `SELECT * FROM sharing_access_log WHERE ${conditions.join(' AND ')} ORDER BY id DESC LIMIT ${limit}`,
      ...values,
    )
    .toArray()
    .map((row) => ({
      id: Number(row.id),
      at: Number(row.at),
      viewer: String(row.viewer),
      principal: String(row.principal),
      clientKind: String(row.client_kind),
      clientName: String(row.client_name),
      operation: String(row.operation),
      categories: /** @type {string[]} */ (JSON.parse(String(row.categories))),
      firstDate: row.first_date === null ? null : String(row.first_date),
      lastDate: row.last_date === null ? null : String(row.last_date),
      records: Number(row.records),
      artifacts: Number(row.artifacts),
      shareIds: /** @type {string[]} */ (JSON.parse(String(row.share_ids))),
    }));
}

// ---------------------------------------------------------------- summaries and reads

/**
 * Health-free count of who can see any of this app's data, for the app's status line. Built
 * from D1 hints; a family share counts only while the owner is still in that family.
 * @param {{DIRECTORY:D1Like}} env @param {string} ownerAccountId @param {string} app
 * @returns {Promise<{people:number,family:boolean}>}
 */
export async function sharingSummary(env, ownerAccountId, app) {
  const now = Date.now();
  const rows = await env.DIRECTORY.prepare(
    `SELECT e.audience_type, e.apps FROM share_edges e
     WHERE e.owner=? AND (e.expires IS NULL OR e.expires>?)
       AND (e.audience_type='person' OR e.audience_id=(SELECT family_id FROM family_members WHERE account_id=e.owner))`,
  )
    .bind(ownerAccountId, now)
    .all();
  let people = 0;
  let family = false;
  for (const row of rows.results) {
    if (!(/** @type {string[]} */ (JSON.parse(String(row.apps))).includes(app))) continue;
    if (row.audience_type === 'person') people += 1;
    else family = true;
  }
  return { people, family };
}

/** Per-viewer read through the owner's store. The Read API lands in the next sharing PR.
 * @param {unknown} _store @param {unknown} _viewer @param {unknown} _operation @returns {Promise<never>} */
export async function readAs(_store, _viewer, _operation) {
  throw new SharingError(503, 'Sharing reads are not available yet.');
}
