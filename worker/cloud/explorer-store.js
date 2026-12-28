// The health explorer inside the owner's CloudStore (docs/cloud/explorer.md): their own daily
// numbers, one day hour by hour, their notes and their pinned metrics. Only ever the owner's own
// data: nothing here takes another account, so a share can't reach it, notes least of all.
import { combineDaily, shiftDate } from '../../core/daily-names.js';
import { daySamples, dayTimeline, fileTimezone, isTimezone } from '../../core/day-timeline.js';
import { defaultPins, explorerMetric, explorerMetrics } from '../../core/explorer-metrics.js';
import { member, valueOf, wholeFile } from '../../core/json-slices.js';
import { sorted } from '../../core/collections.js';
import { boundedPool } from './bounded.js';
import { openDayNote, openRecordValue, sealDayNote } from './crypto.js';
import { fileHidden } from './delete-jobs.js';
import { dailyRuns } from './owner-index.js';
import { bindOwner, readDirectory, SharingError } from './sharing-store.js';

/** @typedef {import('./sharing-schema.js').SqlLike} SqlLike */
/** @typedef {import('./read.js').Viewer} Viewer */
/** @typedef {import('./read.js').SeriesRun} SeriesRun */
/** @typedef {import('../../core/daily-names.js').DailyItem} DailyItem */
/** CloudStore's parts used here.
 * @typedef {{sql:SqlStorage, env:Env, explorerValues?:Map<string, Map<string, unknown>>,
 *   reader():import('./owner-index.js').ArtifactReader,
 *   dataKey(accountId:string):Promise<import('node:crypto').webcrypto.CryptoKey>,
 *   consentGateRefuses(now:number):boolean}} ExplorerHost */

const noteLimit = 4000;
const pinLimit = 12;
/** Metric-days one request may ask for: all metrics over about two years, or one over ten. */
const maxDays = 3700;
/** Files read in one request for values that aren't sealed next to the index yet (series-index.md,
 * "Sealed values"). The newest days come first; the answer says how many are still to be read and
 * the page asks again. */
const maxFiles = 24;
const maxFileBytes = 48 * 1024 * 1024;
const keptFiles = 1500;
const day = /^\d{4}-\d{2}-\d{2}$/;

/** @param {SqlLike} sql */
export function explorerSchema(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS day_notes(
      date TEXT PRIMARY KEY, sealed BLOB NOT NULL, updated INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS explorer_pins(
      position INTEGER PRIMARY KEY, metric_id TEXT NOT NULL);`);
}
/** Deleting everything takes the notes and pins with it; deleting some days or an app doesn't.
 * @param {SqlLike} sql */
export function clearExplorer(sql) {
  sql.exec('DELETE FROM day_notes');
  sql.exec('DELETE FROM explorer_pins');
}

/** The owner themselves, or their assistant once they are past the age of digital consent.
 * @param {ExplorerHost} host @param {Viewer} viewer */
async function own(host, viewer) {
  bindOwner(host.sql, viewer.account);
  if (viewer.principal === 'person') return;
  const directory = await readDirectory(host.env.DIRECTORY, viewer.account, []);
  if (directory.get(viewer.account)?.consentAgeReached === false)
    throw new SharingError(403, 'Assistants can’t read a child’s data.');
}
/** @param {unknown} value @returns {value is string} */
const isDate = (value) =>
  typeof value === 'string' &&
  day.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
/** @param {{start?:unknown, end?:unknown}} input */
function rangeOf({ start, end }) {
  if (!isDate(start) || !isDate(end) || start > end)
    throw new SharingError(400, 'Give start and end dates.');
  if (Date.parse(end) - Date.parse(start) > maxDays * 86_400_000)
    throw new SharingError(400, 'Choose a range of up to 10 years.');
  return { start, end };
}

// ---------------------------------------------------------------- daily numbers

const allFields = [
  ...new Set(
    explorerMetrics.flatMap(({ sources, skipWhen }) => [
      ...sources.map(({ metric }) => metric),
      ...(skipWhen ? [skipWhen] : []),
    ]),
  ),
];
/** @param {string} locator a run's locator JSON */
const pathOf = (locator) =>
  String(JSON.parse(locator).pointer)
    .split('/')
    .slice(1)
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));

/**
 * The person's own daily numbers: for each metric with data, one value per date, nights dated by
 * the evening they begin. Days without data are absent.
 * @param {ExplorerHost} host @param {Viewer} viewer
 * @param {{start?:unknown, end?:unknown, metrics?:unknown}} input metric ids; all when left out
 */
export async function dailyAs(host, viewer, input) {
  await own(host, viewer);
  const { start, end } = rangeOf(input);
  const asked = Array.isArray(input.metrics) ? input.metrics.map(String) : null;
  const metrics = asked
    ? asked.map((id) => {
        const metric = explorerMetric(id);
        if (!metric) throw new SharingError(400, `There is no metric ${id.slice(0, 80)}.`);
        return metric;
      })
    : explorerMetrics;
  const started = performance.now();
  const fields = metrics.flatMap(({ sources, skipWhen }) => [
    ...sources.map(({ metric }) => metric),
    ...(skipWhen ? [skipWhen] : []),
  ]);
  // To the day after `end`: some files put a night under the morning it ends.
  const runs = dailyRuns(host.sql, [...new Set(fields)], start, shiftDate(end, 1));
  const indexed = performance.now();
  const { values, pending, files } = await valuesOf(host, viewer.account, runs);
  /** @type {Map<string, Array<{run:SeriesRun, value:unknown}>>} */
  const byField = new Map();
  for (const run of runs) {
    if (!values.has(run.series_id)) continue;
    const field = String(run.metric_ids[0]);
    const list = byField.get(field) ?? [];
    list.push({ run, value: values.get(run.series_id) });
    byField.set(field, list);
  }
  const out = metrics.flatMap((metric) => {
    const skipped = new Set(
      (byField.get(metric.skipWhen ?? '') ?? []).flatMap(({ run, value }) =>
        value === true ? [run.owner_date] : [],
      ),
    );
    const items = metric.sources.map((source) =>
      (byField.get(source.metric) ?? []).flatMap(({ run, value }) =>
        typeof value === 'number' && Number.isFinite(value) && !skipped.has(run.owner_date)
          ? [
              /** @type {DailyItem} */ ({
                date: String(run.owner_date),
                sourceId: run.source_id,
                value,
                schemaVersion: run.schema_version,
              }),
            ]
          : [],
      ),
    );
    // combineDaily needs the name's unit only for its type.
    const days = combineDaily({ ...metric, unit: 'count' }, items, start, end);
    return days.length || asked
      ? [{ metric_id: metric.id, name: metric.name, group: metric.group, unit: metric.unit, days }]
      : [];
  });
  // Counts and milliseconds only, never values (measure-first).
  console.log(
    'cloud daily',
    JSON.stringify({
      runs: runs.length,
      files,
      pending,
      index_ms: Math.round(indexed - started),
      total_ms: Math.round(performance.now() - started),
    }),
  );
  return {
    start,
    end,
    metrics: out,
    /** Days whose files haven't been read yet: ask again for the rest. */
    pending_days: pending,
    pins: pinsOf(host.sql),
    first_date: firstDate(host.sql),
    sent_by: devicesOf(host.sql, runs),
  };
}

/**
 * Each run's value: from its sealed copy, else from its file. Values found in files are kept in
 * memory while the store is awake, so asking again gets further.
 * @param {ExplorerHost} host @param {string} accountId @param {readonly SeriesRun[]} runs
 */
async function valuesOf(host, accountId, runs) {
  /** @type {Map<number, unknown>} */
  const values = new Map();
  if (!runs.length) return { values, pending: 0, files: 0 };
  const held = (host.explorerValues ??= new Map());
  const key = await host.dataKey(accountId);
  const decoder = new TextDecoder();
  /** @type {Map<string, SeriesRun[]>} */
  const unread = new Map();
  await Promise.all(
    runs.map(async (run) => {
      if (run.sealed)
        try {
          const opened = await openRecordValue(
            key,
            accountId,
            run.artifact_id,
            run.pointer,
            run.sealed,
          );
          values.set(run.series_id, JSON.parse(decoder.decode(opened)).v);
          return;
        } catch {
          // Read from the file instead, as every reader does (owner-index.js fromSealed).
        }
      const list = unread.get(run.artifact_id) ?? [];
      list.push(run);
      unread.set(run.artifact_id, list);
    }),
  );
  const missing = sorted(
    [...unread.keys()].filter((id) => !held.has(id)),
    (a, b) =>
      String(unread.get(b)?.[0]?.owner_date).localeCompare(String(unread.get(a)?.[0]?.owner_date)),
  );
  /** @type {Array<{id:string, bytes:number}>} */
  const batch = [];
  let bytes = 0;
  for (const id of missing.slice(0, maxFiles)) {
    const size = Number(
      host.sql.exec('SELECT byte_count FROM blobs WHERE sha256=?', id).toArray()[0]?.byte_count ??
        0,
    );
    if (batch.length && bytes + size > maxFileBytes) break;
    bytes += size;
    batch.push({ id, bytes: size });
  }
  const read = await boundedPool(
    batch,
    (file) => file.bytes,
    { count: 4, bytes: 16 * 1024 * 1024 },
    async ({ id }) => {
      const file = wholeFile(await host.reader().fetchPlain(id));
      /** @type {Map<string, unknown>} */
      const found = new Map();
      // Every named field at once, so the next metric asked for doesn't read the file again.
      for (const row of host.sql.exec(
        `SELECT s.pointer FROM series s WHERE s.artifact_id=? AND s.idx_base IS NULL
           AND json_extract(s.metric_ids, '$[0]') IN (SELECT value FROM json_each(?))`,
        id,
        JSON.stringify(allFields),
      ))
        found.set(String(row.pointer), valueOf(member(file, ...pathOf(String(row.pointer)))));
      return found;
    },
  );
  if (read.failed) throw read.error;
  for (const { item, result } of read.results) held.set(item.id, result);
  for (const id of held.keys()) {
    if (held.size <= keptFiles) break;
    held.delete(id);
  }
  for (const [id, list] of unread)
    for (const run of list) {
      const value = held.get(id)?.get(run.pointer);
      if (value !== undefined) values.set(run.series_id, value);
    }
  return { values, pending: missing.length - batch.length, files: batch.length };
}

/** The first day Health.md sent. @param {SqlStorage} sql */
function firstDate(sql) {
  const row = sql
    .exec(
      `SELECT MIN(v.owner_date) first FROM revisions v JOIN connections c ON c.id=v.connection_id
       WHERE v.authoritative=1 AND c.app='health_md' AND NOT ${fileHidden('v.sha256', true)}`,
    )
    .toArray()[0];
  return row?.first ? String(row.first) : null;
}
/** The devices that sent the newest of these runs. @param {SqlStorage} sql @param {readonly SeriesRun[]} runs */
function devicesOf(sql, runs) {
  const files = [...new Set(runs.map((run) => run.artifact_id))].slice(-30);
  return [
    ...new Set(
      sql
        .exec(
          `SELECT DISTINCT c.device_name FROM revisions v JOIN connections c ON c.id=v.connection_id
           WHERE v.authoritative=1 AND v.sha256 IN (SELECT value FROM json_each(?))`,
          JSON.stringify(files),
        )
        .toArray()
        .map((row) => String(row.device_name)),
    ),
  ];
}

// ---------------------------------------------------------------- one day

/**
 * One day from 6 am to 9 am the next morning. Its clock is the zone the day's own file names, else
 * the one the page gives, else UTC.
 * @param {ExplorerHost} host @param {Viewer} viewer @param {{date?:unknown, timezone?:unknown}} input
 */
export async function dayAs(host, viewer, input) {
  await own(host, viewer);
  const { date } = input;
  if (!isDate(date)) throw new SharingError(400, 'Give a date.');
  const files = host.sql
    .exec(
      `SELECT DISTINCT v.sha256, v.owner_date FROM revisions v JOIN connections c ON c.id=v.connection_id
       WHERE v.authoritative=1 AND c.app='health_md' AND v.artifact_schema='healthmd.health_data'
         AND v.owner_date IN (?, ?) AND NOT ${fileHidden('v.sha256')}
       ORDER BY v.owner_date, v.seq LIMIT 6`,
      date,
      shiftDate(date, 1),
    )
    .toArray();
  /** @type {ReturnType<typeof daySamples>[]} */
  const parts = [];
  let zone = null;
  for (const file of files) {
    // One at a time and not kept: a detailed day can be 30 MB.
    // oxlint-disable-next-line no-await-in-loop
    const bytes = await host.reader().fetchPlain(String(file.sha256));
    zone ??= fileTimezone(bytes);
    parts.push(daySamples(bytes));
  }
  return dayTimeline(date, zone ?? (isTimezone(input.timezone) ? input.timezone : 'UTC'), parts);
}

// ---------------------------------------------------------------- notes and pins

/** Notes from `start` to `end` (all when left out), oldest first.
 * @param {ExplorerHost} host @param {Viewer} viewer @param {{start?:unknown, end?:unknown}} input */
export async function notesAs(host, viewer, input) {
  await own(host, viewer);
  const { start, end } =
    input.start || input.end ? rangeOf(input) : { start: '0000-00-00', end: '9999-99-99' };
  return { notes: await openNotes(host, viewer.account, start, end) };
}
/** @param {Pick<ExplorerHost, 'sql'|'dataKey'>} host @param {string} accountId @param {string} [start] @param {string} [end]
 * @returns {Promise<Array<{date:string, text:string, updated_at:string}>>} */
export async function openNotes(host, accountId, start = '0000-00-00', end = '9999-99-99') {
  const rows = host.sql
    .exec(
      'SELECT date, sealed, updated FROM day_notes WHERE date BETWEEN ? AND ? ORDER BY date',
      start,
      end,
    )
    .toArray();
  if (!rows.length) return [];
  const key = await host.dataKey(accountId);
  return Promise.all(
    rows.map(async (row) => {
      const date = String(row.date);
      const sealed = new Uint8Array(/** @type {ArrayBuffer} */ (row.sealed));
      return {
        date,
        text: new TextDecoder().decode(await openDayNote(key, accountId, date, sealed)),
        updated_at: new Date(Number(row.updated)).toISOString(),
      };
    }),
  );
}
/** Write the day's note, or remove it with an empty text. The person's own, on the web only.
 * @param {ExplorerHost} host @param {Viewer} viewer @param {{date?:unknown, text?:unknown}} input */
export async function setNote(host, viewer, input) {
  if (viewer.principal !== 'person')
    throw new SharingError(403, 'Notes are written by the person, on the web.');
  bindOwner(host.sql, viewer.account);
  const now = Date.now();
  const { date } = input;
  // A day ahead of UTC is already today somewhere.
  if (!isDate(date) || date > new Date(now + 86_400_000).toISOString().slice(0, 10))
    throw new SharingError(400, 'Give a date that isn’t in the future.');
  const text = typeof input.text === 'string' ? input.text.trim() : null;
  if (text === null || text.length > noteLimit)
    throw new SharingError(400, `A note is up to ${noteLimit.toLocaleString('en')} characters.`);
  if (!text) {
    host.sql.exec('DELETE FROM day_notes WHERE date=?', date);
    return { date, text: '' };
  }
  // Storing a child's words needs the same consent as storing their data (consent-gate.js).
  const directory = await readDirectory(host.env.DIRECTORY, viewer.account, []);
  if (directory.get(viewer.account)?.consentAgeReached === false && host.consentGateRefuses(now))
    throw new SharingError(403, 'A guardian needs to agree before notes can be stored.');
  const sealed = await sealDayNote(
    await host.dataKey(viewer.account),
    viewer.account,
    date,
    new TextEncoder().encode(text),
  );
  host.sql.exec(
    'INSERT INTO day_notes(date,sealed,updated) VALUES(?,?,?) ON CONFLICT(date) DO UPDATE SET sealed=excluded.sealed, updated=excluded.updated',
    date,
    /** @type {any} */ (sealed),
    now,
  );
  return { date, text, updated_at: new Date(now).toISOString() };
}

/** The pinned metric ids in order; null until the person changes them (`defaultPins` then).
 * @param {SqlLike} sql */
export function chosenPins(sql) {
  const rows = sql.exec('SELECT metric_id FROM explorer_pins ORDER BY position').toArray();
  return rows.length ? rows.map((row) => String(row.metric_id)).filter(Boolean) : null;
}
/** @param {SqlLike} sql */
const pinsOf = (sql) => (chosenPins(sql) ?? defaultPins).filter((id) => explorerMetric(id));

/** @param {ExplorerHost} host @param {Viewer} viewer @param {{pins?:unknown}} input */
export async function setPins(host, viewer, input) {
  if (viewer.principal !== 'person')
    throw new SharingError(403, 'Pins are chosen by the person, on the web.');
  bindOwner(host.sql, viewer.account);
  const pins = Array.isArray(input.pins) ? [...new Set(input.pins.map(String))] : null;
  if (!pins || pins.length > pinLimit || pins.some((id) => !explorerMetric(id)))
    throw new SharingError(400, `Pin up to ${pinLimit} metrics.`);
  host.sql.exec('DELETE FROM explorer_pins');
  // An empty row stands for "none", so removing every pin doesn't bring the defaults back.
  for (const [position, id] of (pins.length ? pins : ['']).entries())
    host.sql.exec('INSERT INTO explorer_pins(position,metric_id) VALUES(?,?)', position, id);
  return { pins };
}
