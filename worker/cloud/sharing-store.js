// Sharing state in the owner's CloudStore (docs/cloud/read-api.md): shares, share management,
// D1 directory rows and hints, and the access log.
//
// CloudStore reaches this through sharing.js. Everything that decides access is in core/
// (data-share.js is the contract port, share-intent.js turns the share screen's choices into
// contract shares). This file stores shares in the owner's CloudStore and keeps the D1 hints
// (share_edges) in step. Health values never pass through it.
import { sorted } from '../../core/collections.js';
import { consentAgeReached } from '../../core/consent-age.js';
import { guardianConsentState } from './guardian-consent.js';
import {
  activeShares,
  mayManage,
  operationAllowed,
  parseDataShare,
} from '../../core/data-share.js';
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
 * @typedef {{bind(...values:Array<string|number|null>):{first():Promise<Record<string,unknown>|null>, all():Promise<{results:Array<Record<string,unknown>>}>, run():Promise<unknown>}}} D1Prepared
 * @typedef {ReturnType<D1Prepared['bind']>} D1Statement
 * @typedef {{prepare(query:string):D1Prepared, batch(statements:D1Statement[]):Promise<Array<{results?:Array<Record<string,unknown>>}>>}} D1Like */
/** What sharing needs from CloudStore.
 * @typedef {{sql:SqlLike, ctx:{storage:{transactionSync<T>(action:()=>T):T}}, env:{DIRECTORY:D1Like}, coverage?:()=>Array<{metric_id:string}>}} SharingHost */
/** The signed-in caller, resolved by the Worker from the session, never from a request body.
 * `system` is the Worker itself acting on a membership change; clients never reach the store.
 * @typedef {{account:string, principal:'person'|'agent'|'upload_token'|'system'}} Actor */

/** A refusal the Worker turns into an HTTP or MCP error. `status` follows HTTP. */
export class SharingError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.name = 'SharingError';
    this.status = status;
  }
}

/** @typedef {{value:unknown}|{refused:{status:number, message:string}}} Refusable */

/**
 * Durable Object RPC keeps a thrown error's message but not its class or status, so a caller
 * would see every refusal as an unexpected error (503). The store's RPC methods answer a refusal
 * as data instead, and the caller throws it again with `refusalThrown`.
 * @param {() => Promise<unknown>} action @returns {Promise<Refusable>}
 */
export async function refusalAsData(action) {
  try {
    return { value: await action() };
  } catch (error) {
    if (error instanceof SharingError)
      return { refused: { status: error.status, message: error.message } };
    throw error;
  }
}

/** @param {unknown} result The answer of a store RPC method wrapped by `refusalAsData`. */
export function refusalThrown(result) {
  const answer = /** @type {Refusable} */ (result);
  if ('refused' in answer) throw new SharingError(answer.refused.status, answer.refused.message);
  return answer.value;
}

/** The access log ("Who looked at my data") is kept one year, then deleted (privacy policy). */
export const accessLogDays = 365;
const day = 86_400_000;
const inviteDays = 7;
/** What the owner's own agent may change: stopping and narrowing, never sharing more. */
const agentNarrowActions = new Set(['save', 'revoke', 'stop_all', 'invite_withdraw']);
/** Actions a person or agent may take on someone else's store: their own view of it. */
const viewerActions = new Set(['viewer_summary', 'invite_view', 'invite_accept']);

/** @param {number} size */
function randomToken(size) {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}
/** Invite tokens are stored only as this digest. @param {string} token */
export async function tokenHash(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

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
 * `also` runs in the same batch (one round trip), after the read.
 * @param {D1Like} db @param {string} owner @param {readonly string[]} others @param {D1Statement[]} [also]
 * @returns {Promise<Map<string, DirectoryAccount>>}
 */
export async function readDirectory(db, owner, others, also = []) {
  return (await readDirectoryWith(db, owner, others, also)).directory;
}
/**
 * `readDirectory`, also returning the results of `also` (in order).
 * @param {D1Like} db @param {string} owner @param {readonly string[]} others @param {D1Statement[]} also
 * @returns {Promise<{directory: Map<string, DirectoryAccount>, also: Array<{results: Array<Record<string, unknown>>}>}>}
 */
async function readDirectoryWith(db, owner, others, also) {
  const ids = sorted([...new Set([owner, ...others])]);
  const marks = ids.map(() => '?').join(',');
  const read = db
    .prepare(
      `SELECT a.account_id, m.family_id, m.guardian, m.consent_age_reached, y.birth_month, y.country
       FROM cloud_accounts a
       LEFT JOIN family_members m ON m.account_id=a.account_id
       LEFT JOIN minor_ages y ON y.account_id=a.account_id
       WHERE a.account_id IN (${marks})
          OR m.family_id=(SELECT family_id FROM family_members WHERE account_id=?)`,
    )
    .bind(...ids, owner);
  const results = (also.length ? await db.batch([read, ...also]) : [await read.all()]).map(
    (result) => ({ results: result.results ?? [] }),
  );
  const rows = { results: results[0]?.results ?? [] };
  /** @type {Map<string, DirectoryAccount>} */
  const directory = new Map();
  for (const row of rows.results)
    directory.set(String(row.account_id), {
      familyId: row.family_id === null ? null : String(row.family_id),
      guardian: row.guardian === null || row.guardian === undefined ? null : String(row.guardian),
      consentAgeReached: ageReachedOf(row, Date.now()),
    });
  return { directory, also: results.slice(1) };
}

/**
 * The shares page's family row and name rows (see `sharesPageStatements`), in one round trip.
 * @param {D1Like} db @param {string} owner @param {readonly string[]} persons
 * @returns {Promise<{family: {results: Array<Record<string, unknown>>}, names: {results: Array<Record<string, unknown>>}}>}
 */
export async function readSharesPage(db, owner, persons) {
  const [family, names] = await db.batch(sharesPageStatements(db, owner, persons));
  return { family: { results: family?.results ?? [] }, names: { results: names?.results ?? [] } };
}
/**
 * What the shares page shows beside the shares: the owner's family and its size, and the names
 * of the people shared with (`persons`) and of the owner's family. Two statements, for a batch.
 * @param {D1Like} db @param {string} owner @param {readonly string[]} persons
 */
function sharesPageStatements(db, owner, persons) {
  const unique = [...new Set(persons)];
  return [
    db
      .prepare(
        `SELECT family_id, (SELECT COUNT(*) FROM family_members f WHERE f.family_id=m.family_id) AS size
         FROM family_members m WHERE account_id=?`,
      )
      .bind(owner),
    db
      .prepare(
        `SELECT account_id, name FROM cloud_profiles
         WHERE account_id IN (SELECT account_id FROM family_members
                              WHERE family_id=(SELECT family_id FROM family_members WHERE account_id=?))${
                                unique.length
                                  ? ` OR account_id IN (${unique.map(() => '?').join(',')})`
                                  : ''
                              }`,
      )
      .bind(owner, ...unique),
  ];
}

/**
 * Whether an account is past the age of digital consent, from its directory row. A recorded
 * birth month decides, with or without a family: a child removed from their family (or whose
 * family ended) is still a child, and reaches the age by date. Otherwise the family row's flag;
 * no family and no age is an adult account on its own.
 * @param {Record<string, unknown>} row family_id, consent_age_reached, birth_month, country
 * @param {number} nowMs
 */
export function ageReachedOf(row, nowMs) {
  return row.birth_month !== null && row.birth_month !== undefined
    ? consentAgeReached(String(row.birth_month), String(row.country), nowMs)
    : row.family_id === null ||
        row.family_id === undefined ||
        Number(row.consent_age_reached) === 1;
}

// ---------------------------------------------------------------- shares in CloudStore

/**
 * Drop shares to people whose account was deleted (absent from the directory). Account deletion
 * ends the ones it can find by their edges; a share that had no edge yet (nothing to share when
 * it was made) is dropped here, the next time the owner's sharing is read or rematerialized.
 * Returns whether anything was dropped.
 * @param {SqlLike} sql @param {readonly ShareRow[]} rows @param {Map<string, DirectoryAccount>} directory
 */
function dropGone(sql, rows, directory) {
  let dropped = false;
  for (const row of rows)
    if (row.intent.audience.type === 'person' && !directory.has(row.intent.audience.account)) {
      sql.exec('DELETE FROM sharing_shares WHERE share_id=?', row.shareId);
      dropped = true;
    }
  return dropped;
}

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
function edgeUpsert(db, owner, row) {
  const audience = row.intent.audience;
  const type = audience.type;
  const id = audience.type === 'person' ? audience.account : audience.familyId;
  const expires = row.intent.until === null ? null : Date.parse(row.intent.until);
  return db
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
    );
}
/** Statements that make D1's hints match the owner's shares exactly, for one batch.
 * @param {D1Like} db @param {string} owner @param {ShareRow[]} rows */
function edgeStatements(db, owner, rows) {
  const live = rows.filter((r) => r.document);
  const keep = live.map((r) => r.audienceKey);
  return [
    keep.length
      ? db
          .prepare(
            `DELETE FROM share_edges WHERE owner=? AND audience_type||':'||audience_id NOT IN (${keep.map(() => '?').join(',')})`,
          )
          .bind(owner, ...keep)
      : db.prepare('DELETE FROM share_edges WHERE owner=?').bind(owner),
    ...live.map((row) => edgeUpsert(db, owner, row)),
  ];
}
/** Make D1's hints match the owner's shares exactly. @param {D1Like} db @param {string} owner @param {ShareRow[]} rows */
async function reconcileEdges(db, owner, rows) {
  await db.batch(edgeStatements(db, owner, rows));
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
    invites: host.sql
      .exec('SELECT invite_id,intent,created,expires,status FROM sharing_invites ORDER BY created')
      .toArray()
      .map((row) => {
        const intent = JSON.parse(String(row.intent));
        delete intent.audience;
        const expired = row.status === 'open' && Number(row.expires) <= nowMs;
        return {
          inviteId: String(row.invite_id),
          intent,
          created: new Date(Number(row.created)).toISOString(),
          expires: new Date(Number(row.expires)).toISOString(),
          status: expired ? 'expired' : String(row.status),
        };
      }),
    effective: effectiveAccess(owner, ownerShares(host.sql), directory, catalog, nowMs * 1000),
  };
}

/**
 * Create or replace the share for the intent's audience (permission already checked). "None"
 * deletes it.
 * @param {SharingHost} host @param {string} owner @param {ShareIntent} chosen @param {ShareRow[]} rows @param {number} nowMs
 */
async function storeShare(host, owner, chosen, rows, nowMs) {
  const key = audienceKey(chosen.audience);
  const previous = rows.find((r) => r.audienceKey === key) ?? null;
  if (intentSelectsNothing(chosen)) {
    if (previous) host.sql.exec('DELETE FROM sharing_shares WHERE share_id=?', previous.shareId);
    await reconcileEdges(host.env.DIRECTORY, owner, shareRows(host.sql));
    return;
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
  await reconcileEdges(host.env.DIRECTORY, owner, shareRows(host.sql));
}

/** The open, unexpired invite for a token digest, or a 404. @param {SqlLike} sql @param {unknown} hash @param {number} nowMs */
function openInvite(sql, hash, nowMs) {
  const row =
    typeof hash === 'string'
      ? sql.exec('SELECT * FROM sharing_invites WHERE token_hash=?', hash).toArray()[0]
      : undefined;
  if (!row || row.status !== 'open' || Number(row.expires) <= nowMs)
    throw new SharingError(404, 'This invite link is no longer valid.');
  return { inviteId: String(row.invite_id), intent: JSON.parse(String(row.intent)) };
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
  const owner = action.owner;
  // Membership changed (the Worker, after a leave or removal): the owner's family shares end.
  // Only Worker code reaches the store, so the `system` principal can't come from a client.
  // A person the owner shares with deleted their account: that share ends. A child's guardian
  // consent ended (their guardian deleted their account): all of the child's sharing stops.
  if (
    action.type === 'family_left' ||
    action.type === 'audience_deleted' ||
    action.type === 'consent_ended'
  ) {
    if (actor.principal !== /** @type {string} */ ('system') || actor.account !== owner)
      throw new SharingError(403, 'Not allowed.');
    bindOwner(host.sql, owner);
    const db = host.env.DIRECTORY;
    if (action.type === 'family_left')
      host.sql.exec("DELETE FROM sharing_shares WHERE audience_key LIKE 'family:%'");
    if (action.type === 'audience_deleted') {
      if (typeof action.account !== 'string') throw new SharingError(400, 'Invalid request.');
      host.sql.exec('DELETE FROM sharing_shares WHERE audience_key=?', `person:${action.account}`);
    }
    if (action.type === 'consent_ended') {
      const open = host.sql
        .exec("SELECT token_hash FROM sharing_invites WHERE status='open'")
        .toArray();
      host.sql.exec('DELETE FROM sharing_shares');
      host.sql.exec("DELETE FROM sharing_invites WHERE status='open'");
      for (const row of open)
        // oxlint-disable-next-line no-await-in-loop -- a handful of open invites
        await db
          .prepare('DELETE FROM invite_routes WHERE token_hash=?')
          .bind(String(row.token_hash))
          .run();
    }
    await reconcileEdges(db, owner, shareRows(host.sql));
    return { status: 'ok' };
  }
  // Reads of the owner's own sharing (list, access log) are open to the owner's agents too;
  // a viewer's own view of someone's store needs no management right at all.
  // A guardian's agent may also list a ward's sharing (checked against the directory below), as
  // the guardian sees it on the web.
  // The owner's own agent may also stop or narrow shares and withdraw invites (owner decision,
  // 24 December 2026): never widen, never invite, never for a ward. Checked in `allowed` below.
  const ownRead =
    actor.account === owner && (action.type === 'list' || action.type === 'access_log');
  const ownNarrowing = actor.account === owner && agentNarrowActions.has(String(action.type));
  const viewerOnly = viewerActions.has(String(action.type));
  if (
    !viewerOnly &&
    !((ownRead || ownNarrowing || action.type === 'list') && actor.principal === 'agent')
  )
    if (!operationAllowed(actor.principal, 'manage'))
      throw new SharingError(403, 'Only a signed-in person can change sharing.');
  if (viewerOnly && actor.principal !== 'person' && actor.principal !== 'agent')
    throw new SharingError(403, 'This credential cannot read.');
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
    else if (action.ownFamily !== true && !intent.audience.familyId)
      throw new SharingError(400, 'Invalid share.');
  }
  // Listing heals D1's hints in the same round trip as the directory read. With `page`, the
  // shares page's names and family size come in it too (`page` in the result).
  const heal = action.type === 'list' ? edgeStatements(db, owner, rows) : [];
  const page =
    action.page === true && (action.type === 'list' || action.type === 'save')
      ? sharesPageStatements(db, owner, audiences)
      : [];
  const read = await readDirectoryWith(
    db,
    owner,
    [actor.account, ...audiences],
    [...heal, ...page],
  );
  const { directory } = read;
  const pageRows = page.length
    ? { family: read.also[heal.length], names: read.also[heal.length + 1] }
    : undefined;
  // A share with "my family" (`ownFamily`): the family is the owner's, read just now.
  if (intent && action.ownFamily === true) {
    if (intent.audience.type !== 'family') throw new SharingError(400, 'Invalid share.');
    const familyId = directory.get(owner)?.familyId ?? null;
    if (!familyId) throw new SharingError(400, 'Not in a family yet.');
    intent = { ...intent, audience: { type: 'family', familyId } };
  }
  if (dropGone(host.sql, rows, directory)) {
    rows.splice(0, rows.length, ...shareRows(host.sql));
    await reconcileEdges(db, owner, rows);
  }
  /** @param {'share_widen'|'share_narrow'|'delete'} kind */
  const allowed = (kind) =>
    actor.principal === 'agent'
      ? // An agent reads and narrows its own person's sharing, unless that person is under the
        // consent age, and lists a ward's sharing for their guardian. It never widens.
        kind === 'share_narrow' &&
        (ownNarrowing
          ? directory.get(owner)?.consentAgeReached === true
          : ownRead
            ? directory.get(owner)?.consentAgeReached !== false
            : action.type === 'list' &&
              directory.get(owner)?.consentAgeReached === false &&
              directory.get(owner)?.guardian === actor.account)
      : mayManage(actor.account, actor.principal, kind, owner, directory);
  const denied = () =>
    new SharingError(
      403,
      actor.principal !== 'agent'
        ? 'You cannot change this person’s sharing.'
        : actor.account === owner && directory.get(owner)?.consentAgeReached === true
          ? 'Sharing more needs you on the web.'
          : 'An assistant can change only its own person’s sharing.',
    );
  /** Below the consent age, nothing is shared until a guardian has recorded consent. */
  /** A child the law protects shares nothing until a guardian's consent to sharing is verified. */
  const consentRecorded = async () =>
    (await guardianConsentState(db, owner, Date.now())).disclosure;
  const needsConsent = () =>
    new SharingError(
      403,
      'A guardian’s verified consent is needed before this child shares anything.',
    );

  switch (action.type) {
    case 'list': {
      if (!allowed('share_narrow')) throw denied();
      return { ...sharingState(host, owner, directory, nowMs), page: pageRows };
    }
    case 'save': {
      const chosen = /** @type {ShareIntent} */ (intent);
      const previous = rows.find((r) => r.audienceKey === audienceKey(chosen.audience)) ?? null;
      const narrowing =
        intentSelectsNothing(chosen) || intentNarrows(previous?.intent ?? null, chosen);
      if (!allowed(narrowing ? 'share_narrow' : 'share_widen')) throw denied();
      if (!narrowing && !(await consentRecorded())) throw needsConsent();
      // Judge again against the share as stored now, in the same synchronous step as the write:
      // the person may have changed it on the web during the awaits above, and an assistant's
      // narrowing of the old share must never widen the new one.
      const current = shareRows(host.sql);
      const stored = current.find((r) => r.audienceKey === audienceKey(chosen.audience)) ?? null;
      if (
        actor.principal === 'agent' &&
        !(intentSelectsNothing(chosen) || intentNarrows(stored?.intent ?? null, chosen))
      )
        throw denied();
      const ownerFamily = directory.get(owner)?.familyId ?? null;
      if (chosen.audience.type === 'family' && chosen.audience.familyId !== ownerFamily)
        throw new SharingError(400, 'You can only share with your own family.');
      if (chosen.audience.type === 'person') {
        if (chosen.audience.account === owner)
          throw new SharingError(400, 'You can’t share with yourself.');
        if (!directory.has(chosen.audience.account))
          throw new SharingError(404, 'No myself.md account with that id.');
      }
      await storeShare(host, owner, chosen, current, nowMs);
      return { ...sharingState(host, owner, directory, nowMs), page: pageRows };
    }
    case 'invite_create': {
      if (!allowed('share_widen')) throw denied();
      if (!(await consentRecorded())) throw needsConsent();
      /** @type {ShareIntent} */
      let chosen;
      try {
        // The audience is filled in on acceptance; a 14-character placeholder (real ids are 22) stands in.
        chosen = parseShareIntent({
          .../** @type {object} */ (action.intent),
          audience: { type: 'person', account: 'invite-pending' },
        });
        materializeShare(chosen, {
          shareId: 'invite',
          owner,
          revision: 1,
          catalog: catalogOf(host),
        });
      } catch (error) {
        throw new SharingError(400, error instanceof Error ? error.message : 'Invalid share.');
      }
      if (intentSelectsNothing(chosen)) throw new SharingError(400, 'Choose what to share.');
      const token = randomToken(32);
      const hash = await tokenHash(token);
      const inviteId = newShareId();
      const expires = nowMs + inviteDays * day;
      host.sql.exec(
        "INSERT INTO sharing_invites(invite_id,token_hash,intent,created,expires,status) VALUES(?,?,?,?,?,'open')",
        inviteId,
        hash,
        JSON.stringify(chosen),
        nowMs,
        expires,
      );
      await db
        .prepare("INSERT INTO invite_routes(token_hash,kind,owner,expires) VALUES(?,'share',?,?)")
        .bind(hash, owner, expires)
        .run();
      return {
        ...sharingState(host, owner, directory, nowMs),
        invite: { inviteId, token, expires: new Date(expires).toISOString() },
      };
    }
    case 'invite_withdraw': {
      if (!allowed('share_narrow')) throw denied();
      const row = host.sql
        .exec('SELECT token_hash FROM sharing_invites WHERE invite_id=?', String(action.inviteId))
        .toArray()[0];
      if (row) {
        host.sql.exec('DELETE FROM sharing_invites WHERE invite_id=?', String(action.inviteId));
        await db
          .prepare('DELETE FROM invite_routes WHERE token_hash=?')
          .bind(String(row.token_hash))
          .run();
      }
      return sharingState(host, owner, directory, nowMs);
    }
    case 'invite_view': {
      if (actor.principal !== 'person') throw new SharingError(403, 'Sign in to open this invite.');
      const invite = openInvite(host.sql, action.tokenHash, nowMs);
      const preview = materializeShare(
        { ...invite.intent, audience: { type: 'person', account: actor.account } },
        { shareId: 'preview', owner, revision: 1, catalog: catalogOf(host) },
      );
      return {
        from: owner,
        grid: preview ? shareGridRow(parseDataShare(preview), catalogOf(host)) : null,
        expires: new Date(
          Number(
            host.sql
              .exec('SELECT expires FROM sharing_invites WHERE invite_id=?', invite.inviteId)
              .toArray()[0]?.expires,
          ),
        ).toISOString(),
      };
    }
    case 'invite_accept': {
      if (actor.principal !== 'person')
        throw new SharingError(403, 'Sign in to accept this invite.');
      const invite = openInvite(host.sql, action.tokenHash, nowMs);
      const recipient = directory.get(actor.account);
      const ownerFamily = directory.get(owner)?.familyId ?? null;
      // Contract: no sharing with yourself; a minor receives shares only from their own family.
      // (No family is not the same family: a child outside any family receives nothing.)
      const forbidden =
        actor.account === owner ||
        !recipient ||
        (recipient.consentAgeReached === false &&
          (recipient.familyId === null || recipient.familyId !== ownerFamily));
      const hash = String(action.tokenHash);
      // One use: the invite is claimed in the same synchronous step that found it open, before
      // anything awaits, so a second accept arriving meanwhile finds it used.
      host.sql.exec(
        'UPDATE sharing_invites SET status=? WHERE invite_id=?',
        forbidden ? 'not_accepted' : 'accepted',
        invite.inviteId,
      );
      if (forbidden) {
        await db.prepare('DELETE FROM invite_routes WHERE token_hash=?').bind(hash).run();
        throw new SharingError(403, 'This invite can’t be used with your account.');
      }
      try {
        await storeShare(
          host,
          owner,
          { ...invite.intent, audience: { type: 'person', account: actor.account } },
          rows,
          nowMs,
        );
      } catch (error) {
        // Not shared after all: the invite stays usable.
        host.sql.exec(
          "UPDATE sharing_invites SET status='open' WHERE invite_id=?",
          invite.inviteId,
        );
        throw error;
      }
      await db.prepare('DELETE FROM invite_routes WHERE token_hash=?').bind(hash).run();
      return { status: 'accepted' };
    }
    case 'viewer_summary': {
      const viewer = actor.account;
      const entry = directory.get(viewer);
      // Below the consent age, a viewer's assistants see nothing (as in readAs).
      if (actor.principal === 'agent' && entry?.consentAgeReached === false)
        return { covered: false };
      const covering = activeShares(ownerShares(host.sql), directory, owner, viewer, nowMs * 1000);
      if (covering.length === 0) return { covered: false };
      const view = effectiveAccess(owner, covering, directory, catalogOf(host), nowMs * 1000).find(
        (e) => e.viewer === viewer,
      );
      const ends = covering.map((share) => share.expiresAt);
      return {
        covered: true,
        categories: view?.categories ?? null,
        expires: ends.includes(null)
          ? null
          : new Date(Math.max(...ends.map((e) => Number(e) / 1000))).toISOString(),
        via: sorted([...new Set(covering.map((share) => share.audience.type))]),
      };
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
      const invites = host.sql.exec('SELECT token_hash FROM sharing_invites').toArray();
      host.sql.exec('DELETE FROM sharing_shares');
      host.sql.exec("DELETE FROM sharing_invites WHERE status='open'");
      await Promise.all(
        invites.map((row) =>
          db
            .prepare('DELETE FROM invite_routes WHERE token_hash=?')
            .bind(String(row.token_hash))
            .run(),
        ),
      );
      await reconcileEdges(db, owner, []);
      return sharingState(host, owner, directory, nowMs);
    }
    case 'access_log': {
      if (!allowed('share_narrow')) throw denied();
      pruneAccessLog(host.sql, nowMs);
      return {
        entries: readAccessLog(host.sql, action, nowMs),
        // Everyone who appears in the kept log, so the Worker can name them and filter by them.
        viewers: host.sql
          .exec(
            'SELECT DISTINCT viewer FROM sharing_access_log WHERE at>=?',
            nowMs - accessLogDays * day,
          )
          .toArray()
          .map((row) => String(row.viewer)),
      };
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
  const all = shareRows(host.sql);
  dropGone(
    host.sql,
    all,
    await readDirectory(
      host.env.DIRECTORY,
      owner,
      all.flatMap((r) => (r.intent.audience.type === 'person' ? [r.intent.audience.account] : [])),
    ),
  );
  const rows = shareRows(host.sql);
  for (const row of rows) {
    const next = materializeShare(row.intent, {
      shareId: row.shareId,
      owner,
      revision: row.revision,
      catalog,
    });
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
  pruneAccessLog(sql, nowMs);
}

/**
 * Delete access log entries older than a year. Returns when the next one turns a year old (the
 * store's alarm runs this again then, so a log nobody reads or adds to is still deleted on time),
 * or null when the log is empty.
 * @param {SqlLike} sql @param {number} nowMs @returns {number|null}
 */
export function pruneAccessLog(sql, nowMs) {
  sql.exec('DELETE FROM sharing_access_log WHERE at<=?', nowMs - accessLogDays * day);
  const oldest = sql.exec('SELECT MIN(at) at FROM sharing_access_log').toArray()[0]?.at;
  return oldest === null || oldest === undefined ? null : Number(oldest) + accessLogDays * day;
}

/**
 * "Who looked at my data", newest first. Filters: one viewer, assistants only (anything but the
 * person on the web), entries before an id (paging).
 * @param {SqlLike} sql @param {Record<string, unknown>} filter @param {number} nowMs
 */
function readAccessLog(sql, filter, nowMs) {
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
