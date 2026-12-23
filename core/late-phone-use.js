// Late phone use: myself.md's derived daily metric `screentime.late_phone_minutes`, worked out
// from the screentime.md device-day files the apps already upload (owner agreed 2026-12-23: no
// new upload kind). A port of screentime.md's reference, core/late-use.js `lateUse` (its PR
// #142); scripts/verify-late-phone-use.js runs that repository's vectors
// (scripts/fixtures/late-phone-minutes-vectors.json) against this port. Pure: no I/O; uses
// ECMAScript Intl for the file's time zone.
import { sorted } from './collections.js';

/** Local hours of the window: from 23:00 on the evening's date to 04:00 the next morning. */
const lateWindow = { startHour: 23, endHour: 4 };

/** The fields of one screentime.md device-day file (schema screentime.md.device-day) the measure
 * reads. @typedef {{date:string,timezone:string,partial:boolean,device:{kind:string},records:unknown[]}} LateDay */
/** `minutes` null: no measure (not a phone). `provisional`: the value can still grow (the
 * evening or the next morning is partial, or the next morning's file is missing).
 * @typedef {{date:string,minutes:number|null,provisional:boolean}} LateUse */

/** @param {string} date YYYY-MM-DD @param {number} days */
export function addDays(date, days) {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The instant of a local wall-clock hour in an IANA time zone. An hour repeated by a DST change
 * is its first instant; one skipped by a DST change resolves to the instant after the gap.
 * @param {string} date @param {number} hour @param {string} timeZone */
function zonedMs(date, hour, timeZone) {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d, hour);
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  /** Local wall time minus UTC at an instant. @param {number} ms */
  const offset = (ms) => {
    /** @type {Record<string,number>} */
    const p = {};
    for (const part of format.formatToParts(new Date(ms)))
      if (part.type !== 'literal') p[part.type] = Number(part.value);
    const local = Date.UTC(
      p.year ?? 0,
      (p.month ?? 1) - 1,
      p.day ?? 1,
      p.hour ?? 0,
      p.minute ?? 0,
      p.second ?? 0,
    );
    return local - Math.floor(ms / 1000) * 1000;
  };
  const candidates = [wall - offset(wall), wall - offset(wall - offset(wall))];
  const fits = sorted(
    candidates.filter((ms) => ms + offset(ms) === wall),
    (a, b) => a - b,
  );
  return fits[0] ?? Math.max(...candidates);
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Valid `applications` intervals, as screentime.md's usageRecordGroups keeps them: exact
 * duplicates once, and overlapping snapshots of one app in one series left out (conflicts).
 * @param {unknown[]} records */
function applicationRows(records) {
  const seen = new Set();
  /** @type {Map<string, Array<{start:number,end:number,durationMs:number,identifier:string,conflict:boolean}>>} */
  const groups = new Map();
  for (const record of records) {
    if (!isObject(record) || record.type !== 'applications') continue;
    const native = isObject(record.native) ? record.native : {};
    const start = Date.parse(typeof record.start === 'string' ? record.start : '');
    const end = Date.parse(typeof record.end === 'string' ? record.end : '');
    const durationMs = native.durationMs;
    const identifier = native.identifier ?? native.packageName ?? native.displayName;
    const source = typeof record.source === 'string' ? record.source : '';
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start ||
      typeof durationMs !== 'number' ||
      !Number.isFinite(durationMs) ||
      durationMs < 0 ||
      durationMs > end - start ||
      typeof identifier !== 'string' ||
      !identifier ||
      identifier.length > 512 ||
      source.length > 200
    )
      continue;
    const granularity = typeof native.granularity === 'string' ? native.granularity : 'unspecified';
    const device = typeof native.deviceName === 'string' ? native.deviceName : '';
    if (granularity.length > 100 || device.length > 200) continue;
    const key = JSON.stringify([source, 'applications', granularity, device]);
    const identity = JSON.stringify([key, identifier, start, end, durationMs]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const rows = groups.get(key) ?? [];
    rows.push({ start, end, durationMs, identifier, conflict: false });
    groups.set(key, rows);
  }
  for (const rows of groups.values()) {
    const ordered = sorted(
      rows,
      (a, b) => a.identifier.localeCompare(b.identifier) || a.start - b.start,
    );
    let active = ordered[0];
    for (const row of ordered.slice(1)) {
      if (active && active.identifier === row.identifier && row.start < active.end) {
        active.conflict = true;
        row.conflict = true;
      }
      if (!active || active.identifier !== row.identifier || row.end > active.end) active = row;
    }
  }
  return [...groups.values()].flat();
}

/** Minutes of phone screen time from 23:00 to 04:00 local time, under the date of the evening it
 * started. `evening` is the phone's file for that date, `next` its file for the next date (or
 * null). Only `applications` records count; a record crossing an edge counts by its overlap, pro
 * rata. The window uses the evening file's time zone. Rounded to the minute.
 * @param {LateDay|null} evening @param {LateDay|null} next @returns {LateUse|null} */
export function lateUse(evening, next) {
  if (!evening) return null;
  const date = evening.date;
  if (evening.device.kind !== 'phone') return { date, minutes: null, provisional: false };
  if (next && next.date !== addDays(date, 1)) throw new Error('next must be the following day.');
  const start = zonedMs(date, lateWindow.startHour, evening.timezone);
  const end = zonedMs(addDays(date, 1), lateWindow.endHour, evening.timezone);
  let ms = 0;
  for (const row of applicationRows([...evening.records, ...(next?.records ?? [])])) {
    if (row.conflict) continue;
    const overlap = Math.min(row.end, end) - Math.max(row.start, start);
    if (overlap > 0) ms += (row.durationMs * overlap) / (row.end - row.start);
  }
  return {
    date,
    minutes: Math.round(ms / 60000),
    provisional: evening.partial || !next || next.partial,
  };
}

/** The fields lateUse reads from a parsed device-day file, or null when it isn't one.
 * @param {unknown} value @returns {LateDay|null} */
export function lateDayOf(value) {
  if (!isObject(value) || !isObject(value.device)) return null;
  const { date, timezone, records } = value;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  if (typeof timezone !== 'string' || !Array.isArray(records)) return null;
  try {
    if (!new Intl.DateTimeFormat('en-US', { timeZone: timezone }).resolvedOptions().timeZone)
      return null;
  } catch {
    return null;
  }
  return {
    date,
    timezone,
    partial: value.partial === true,
    device: { kind: String(value.device.kind ?? '') },
    records,
  };
}
