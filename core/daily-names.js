// Daily numbers by name, for the pages, MCP and agents alike (docs/cloud/sharing-api.md, series).
// Health.md writes the same thing under different ids depending on the export (sleep in seconds as
// `totalDuration`, or in hours as `total_hours`), and files a night under the day it ends in some
// schema versions. A name picks the source, converts it and dates nights by the evening they
// begin, so every caller shares one definition. What may be read is decided on the source records
// first, as they are stored; only then are they converted and re-dated.
import { sorted } from './collections.js';

/** @typedef {{metric:string, scale:number}} DailySource */
/** @typedef {{unit:'min'|'count', night:boolean, sources: readonly DailySource[]}} DailyName */
/** A source record as read: its stored date and its file's schema version.
 * @typedef {{date:string, sourceId:string, value:number, schemaVersion:number|null}} DailyItem */

/** @type {Readonly<Record<string, DailyName>>} */
const names = {
  'health.sleep_minutes': {
    unit: 'min',
    night: true,
    sources: [
      { metric: 'healthmd.health_data#/sleep/totalDuration', scale: 1 / 60 },
      { metric: 'healthmd.health_data#/sleep/total_hours', scale: 60 },
    ],
  },
  'health.steps': {
    unit: 'count',
    night: false,
    sources: [{ metric: 'healthmd.health_data#/activity/steps', scale: 1 }],
  },
};

/** The definition of a daily name, or null for any other metric. @param {string} metric @returns {DailyName|null} */
export function dailyName(metric) {
  return Object.hasOwn(names, metric) ? (names[metric] ?? null) : null;
}

/** Health.md daily JSON schema versions that file a night under the morning it ends. */
const morningEnds = new Set([6, 11]);

/** @param {string} date @param {number} days */
export function shiftDate(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The evening a night begins, from its stored date. @param {string} date @param {number|null} schemaVersion */
export function nightDate(date, schemaVersion) {
  return morningEnds.has(schemaVersion ?? 0) ? shiftDate(date, -1) : date;
}

/**
 * One value per date, start to end: a day takes the first source (in the name's order, then by
 * source id) that has it, scaled, nights re-dated to their evening. Days none has stay absent.
 * Read the sources from `start` to the day after `end`, so a night filed under its morning is
 * found.
 * @param {DailyName} name @param {ReadonlyArray<ReadonlyArray<DailyItem>>} perSource
 * @param {string} start @param {string} end
 * @returns {Array<{date:string, value:number}>}
 */
export function combineDaily(name, perSource, start, end) {
  /** @type {Map<string, {rank:number, sourceId:string, value:number}>} */
  const days = new Map();
  name.sources.forEach((source, rank) => {
    for (const item of perSource[rank] ?? []) {
      const date = name.night ? nightDate(item.date, item.schemaVersion) : item.date;
      if (date < start || date > end) continue;
      const current = days.get(date);
      if (
        !current ||
        rank < current.rank ||
        (rank === current.rank && item.sourceId < current.sourceId)
      )
        days.set(date, { rank, sourceId: item.sourceId, value: item.value * source.scale });
    }
  });
  return sorted([...days.entries()], ([a], [b]) => (a < b ? -1 : 1)).map(([date, day]) => ({
    date,
    value: day.value,
  }));
}
