/**
 * The share screen's choices ("intent") ↔ `healthmd.data_share` v1.
 *
 * People choose categories; the contract grants metric ids. A share's intent is stored next to
 * the share it produced. When the owner's catalog gains a metric in a chosen category, the owner
 * store calls `materializeShare` again and saves a new revision. The contract's explicit-metric
 * grant therefore follows the person's choice without ever widening to a category they did not
 * pick.
 *
 * Pure: the caller passes the owner's catalog (the metric ids in their store) and the time.
 */
import { sorted } from './collections.js';
import {
  activeShares,
  civilDate,
  DataShareError,
  instant,
  parseDataShare,
  sensitiveClasses,
} from './data-share.js';
import { metricCategory, shareCategories } from './metric-registry.js';

/** @typedef {import('./data-share.js').SensitiveClass} SensitiveClass */
/** @typedef {import('./data-share.js').DataShare} DataShare */
/** @typedef {import('./data-share.js').Directory} Directory */
/** @typedef {import('./metric-registry.js').ShareCategory} ShareCategory */
/**
 * @typedef {{
 *   audience: {type:'person',account:string}|{type:'family',familyId:string},
 *   what: {type:'all'}|{type:'some',categories:ShareCategory[],metricIds:string[]},
 *   sensitive: SensitiveClass[],
 *   from: string|null,
 *   until: string|null,
 *   detail: 'summary'|'full',
 *   bulkDownload: boolean,
 * }} ShareIntent
 * `what.metricIds` names single metrics, including unclassified ones (e.g. WHOOP), which
 * categories never include. `sensitive` lists the classes switched on; under "Some" a sensitive
 * category is chosen by listing its class here.
 */

/** Explicit grants are bounded by the contract (Agent Data v1 identifiers). */
const maxMetricIds = 512;
/** An open-ended "from" date: Agent Data v1 date selections always have an end. */
const openEnd = '9999-12-31';
const categoryIds = new Set(shareCategories.map((c) => c.id));
const categoryOfClass = new Map(
  shareCategories.flatMap((c) => (c.sensitive ? [[c.sensitive, c.id]] : [])),
);

/** @param {string} message @returns {never} */
function invalid(message) {
  throw new DataShareError(message);
}
/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** @param {unknown} value @param {(item:unknown)=>boolean} check */
function uniqueList(value, check) {
  return (
    Array.isArray(value) && new Set(value).size === value.length && value.every((v) => check(v))
  );
}

/**
 * Validate an intent from the web or MCP. Unknown fields, unknown categories and contradictory
 * choices are refused rather than repaired.
 * @param {unknown} value
 * @returns {ShareIntent}
 */
export function parseShareIntent(value) {
  if (!isObject(value)) return invalid('invalid share');
  const keys = ['audience', 'what', 'sensitive', 'from', 'until', 'detail', 'bulkDownload'];
  if (Object.keys(value).some((k) => !keys.includes(k)) || keys.some((k) => !(k in value)))
    invalid('invalid share fields');
  const audience = value.audience;
  /** @type {ShareIntent['audience']} */
  let parsedAudience;
  if (isObject(audience) && audience.type === 'person' && typeof audience.account === 'string')
    parsedAudience = { type: 'person', account: audience.account };
  else if (
    isObject(audience) &&
    audience.type === 'family' &&
    typeof audience.familyId === 'string'
  )
    parsedAudience = { type: 'family', familyId: audience.familyId };
  else return invalid('invalid audience');
  const what = value.what;
  /** @type {ShareIntent['what']} */
  let parsedWhat;
  if (isObject(what) && what.type === 'all' && Object.keys(what).length === 1)
    parsedWhat = { type: 'all' };
  else if (
    isObject(what) &&
    what.type === 'some' &&
    uniqueList(
      what.categories,
      (c) => typeof c === 'string' && categoryIds.has(/** @type {ShareCategory} */ (c)),
    ) &&
    uniqueList(what.metricIds, (m) => typeof m === 'string' && m.length > 0 && m.length <= 512)
  )
    parsedWhat = {
      type: 'some',
      categories: /** @type {ShareCategory[]} */ (what.categories),
      metricIds: /** @type {string[]} */ (what.metricIds),
    };
  else return invalid('invalid selection');
  if (!uniqueList(value.sensitive, (c) => sensitiveClasses.has(/** @type {SensitiveClass} */ (c))))
    invalid('invalid sensitive classes');
  const sensitive = /** @type {SensitiveClass[]} */ (value.sensitive);
  if (parsedWhat.type === 'some')
    for (const category of parsedWhat.categories)
      if (shareCategories.find((c) => c.id === category)?.sensitive)
        invalid('choose a sensitive category by switching on its class');
  const from = value.from === null ? null : civilDate(value.from);
  const until = value.until === null ? null : String(value.until);
  if (until !== null) instant(until);
  if (value.detail !== 'summary' && value.detail !== 'full') invalid('invalid detail');
  if (typeof value.bulkDownload !== 'boolean') invalid('invalid bulk download');
  // Agent Data v1: whole artifacts only with every selection unrestricted and full detail.
  if (value.bulkDownload && (parsedWhat.type !== 'all' || from !== null || value.detail !== 'full'))
    invalid('bulk download needs All, all history and every sample');
  return {
    audience: parsedAudience,
    what: parsedWhat,
    sensitive,
    from,
    until,
    detail: value.detail,
    bulkDownload: value.bulkDownload,
  };
}

/**
 * The metric ids a "Some" intent grants from this catalog: every catalog metric in a chosen
 * category or of a switched-on sensitive class, plus the metrics named one by one. Sorted.
 * @param {ShareIntent} intent @param {Iterable<string>} catalog
 */
export function intentMetricIds(intent, catalog) {
  if (intent.what.type !== 'some') return null;
  const chosen = new Set(
    /** @type {Array<ShareCategory|undefined>} */ ([
      ...intent.what.categories,
      ...intent.sensitive.map((c) => categoryOfClass.get(c)),
    ]),
  );
  const ids = new Set(intent.what.metricIds);
  for (const id of catalog) {
    const category = metricCategory(id);
    if (category !== null && chosen.has(category)) ids.add(id);
  }
  return sorted([...ids]);
}

/**
 * Build the `healthmd.data_share` v1 document for an intent, or `null` when it selects nothing
 * (which means "None": no share exists). The result is checked by the contract parser.
 * @param {ShareIntent} intent
 * @param {{shareId:string, owner:string, revision:number, catalog:Iterable<string>}} context
 * @returns {Record<string, unknown>|null}
 */
export function materializeShare(intent, { shareId, owner, revision, catalog }) {
  const metricIds = intentMetricIds(intent, catalog);
  if (metricIds !== null && metricIds.length === 0) return null;
  if (metricIds !== null && metricIds.length > maxMetricIds)
    invalid(`a share can name at most ${maxMetricIds} metrics; choose All or fewer categories`);
  const document = {
    schema: 'healthmd.data_share',
    schema_version: 1,
    share_id: shareId,
    owner,
    audience:
      intent.audience.type === 'person'
        ? { type: 'person', account: intent.audience.account }
        : { type: 'family', family_id: intent.audience.familyId },
    revision,
    expires_at: intent.until,
    grant: {
      schema: 'healthmd.agent_data_grant',
      schema_version: 1,
      metrics:
        metricIds === null
          ? { type: 'all_available' }
          : { type: 'explicit', metric_ids: metricIds },
      sources: { type: 'all_available' },
      dates:
        intent.from === null
          ? { type: 'all_available' }
          : { type: 'exact', start_date: intent.from, end_date: openEnd },
      times: { type: 'all_available' },
      detail_levels: intent.detail === 'full' ? ['common', 'lossless'] : ['common'],
      bulk_download: intent.bulkDownload,
    },
    sensitive_classes: sorted(intent.sensitive),
  };
  parseDataShare(document);
  return document;
}

/** @typedef {'all'|'some'|'off'} CategoryState */

/**
 * One share as the sharing grid shows it: a state per category for this owner's catalog.
 * "All" for a category means every metric of it the owner has; "Some" means part of it.
 * @param {DataShare} share @param {Iterable<string>} catalog
 * @returns {Record<ShareCategory, CategoryState>}
 */
export function shareGridRow(share, catalog) {
  /** @type {Map<ShareCategory, {granted:number, total:number}>} */
  const counts = new Map();
  for (const id of catalog) {
    const category = metricCategory(id);
    if (category === null) continue;
    const entry = counts.get(category) ?? { granted: 0, total: 0 };
    entry.total += 1;
    const metrics = share.grant.metrics;
    if (metrics.kind === 'all_available' || metrics.values.has(id)) entry.granted += 1;
    counts.set(category, entry);
  }
  /** @type {Partial<Record<ShareCategory, CategoryState>>} */
  const row = {};
  for (const { id, sensitive } of shareCategories) {
    const count = counts.get(id);
    const open = sensitive === null || share.sensitiveClasses.has(sensitive);
    const all = share.grant.metrics.kind === 'all_available';
    row[id] = !open
      ? 'off'
      : all
        ? 'all'
        : !count || count.granted === 0
          ? 'off'
          : count.granted === count.total
            ? 'all'
            : 'some';
  }
  return /** @type {Record<ShareCategory, CategoryState>} */ (row);
}

/**
 * "What each person ends up seeing": for each viewer, the shares that cover them now and the
 * combined category states (shares add up). Viewers are the owner's family and every person
 * audience. The owner is never listed.
 * @param {string} owner @param {readonly DataShare[]} shares @param {Directory} directory @param {Iterable<string>} catalog @param {number} now
 * @returns {Array<{viewer:string, shareIds:string[], categories:Record<ShareCategory, CategoryState>}>}
 */
export function effectiveAccess(owner, shares, directory, catalog, now) {
  const ownerFamily = directory.get(owner)?.familyId ?? null;
  const viewers = new Set();
  for (const [account, entry] of directory)
    if (account !== owner && ownerFamily !== null && entry.familyId === ownerFamily)
      viewers.add(account);
  for (const share of shares)
    if (share.owner === owner && share.audience.type === 'person')
      viewers.add(share.audience.account);
  const ids = [...catalog];
  const rank = { off: 0, some: 1, all: 2 };
  /** @type {Array<{viewer:string, shareIds:string[], categories:Record<ShareCategory, CategoryState>}>} */
  const result = [];
  for (const viewer of sorted([...viewers])) {
    const covering = activeShares(shares, directory, owner, viewer, now);
    if (covering.length === 0) continue;
    /** @type {Record<string, CategoryState>} */
    const categories = {};
    for (const { id } of shareCategories) categories[id] = 'off';
    for (const share of covering) {
      const row = shareGridRow(share, ids);
      for (const { id } of shareCategories) {
        const current = /** @type {CategoryState} */ (categories[id]);
        if (rank[row[id]] > rank[current]) categories[id] = row[id];
      }
    }
    result.push({
      viewer,
      shareIds: sorted(covering.map((s) => s.shareId)),
      categories: /** @type {Record<ShareCategory, CategoryState>} */ (categories),
    });
  }
  return result;
}

/** An intent that selects nothing is "None": the share is removed. @param {ShareIntent} intent */
export function intentSelectsNothing(intent) {
  return (
    intent.what.type === 'some' &&
    intent.what.categories.length === 0 &&
    intent.what.metricIds.length === 0 &&
    intent.sensitive.length === 0
  );
}

/** @param {string|null} from */
const fromKey = (from) => from ?? '0000-00-00';

/**
 * Whether `next` shows nothing that `previous` did not, for the same audience. Only such a change
 * counts as narrowing; anything else (including a new share) widens, which below the age of
 * digital consent only the guardian may do.
 * @param {ShareIntent|null} previous @param {ShareIntent} next
 */
export function intentNarrows(previous, next) {
  if (previous === null) return false;
  const sameAudience =
    previous.audience.type === next.audience.type &&
    (previous.audience.type === 'person'
      ? next.audience.type === 'person' && previous.audience.account === next.audience.account
      : next.audience.type === 'family' && previous.audience.familyId === next.audience.familyId);
  if (!sameAudience) return false;
  if (!next.sensitive.every((c) => previous.sensitive.includes(c))) return false;
  if (fromKey(next.from) < fromKey(previous.from)) return false;
  if (
    previous.until !== null &&
    (next.until === null || instant(next.until) > instant(previous.until))
  )
    return false;
  if (next.detail === 'full' && previous.detail !== 'full') return false;
  if (next.bulkDownload && !previous.bulkDownload) return false;
  if (next.what.type === 'all') return previous.what.type === 'all';
  if (previous.what.type === 'all')
    // "All" never includes unclassified metrics, so naming one widens.
    return next.what.metricIds.every((id) => metricCategory(id) !== null);
  const before = previous.what;
  return (
    next.what.categories.every((c) => before.categories.includes(c)) &&
    next.what.metricIds.every(
      (id) =>
        before.metricIds.includes(id) ||
        (metricCategory(id) !== null &&
          before.categories.includes(/** @type {ShareCategory} */ (metricCategory(id)))),
    )
  );
}

/** @typedef {import('./data-share.js').UploadApp} UploadApp */
/**
 * Which apps' data an intent can show, for each app's "what's shared" line.
 * @param {ShareIntent} intent
 * @returns {UploadApp[]}
 */
export function intentApps(intent) {
  /** @type {Set<UploadApp>} */
  const apps = new Set();
  /** @param {ShareCategory|null} category */
  const add = (category) => {
    if (category === null) return;
    apps.add(
      category === 'places'
        ? 'whereday'
        : category === 'screen_time'
          ? 'screentime_md'
          : 'health_md',
    );
  };
  if (intent.what.type === 'all') {
    apps.add('health_md');
    apps.add('screentime_md');
  } else {
    for (const category of intent.what.categories) add(category);
    for (const id of intent.what.metricIds) {
      const category = metricCategory(id);
      if (category === null) apps.add('health_md');
      else add(category);
    }
  }
  for (const sensitive of intent.sensitive) add(categoryOfClass.get(sensitive) ?? null);
  return sorted([...apps]);
}
