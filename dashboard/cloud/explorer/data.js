// What the explorer pages read (docs/cloud/explorer.md): the person's own daily numbers, one day,
// their notes and pins, from the live routes or the synthetic preview, kept while the tab is open.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { sorted } from '../../../core/collections.js';
import { shiftDate } from '../../../core/daily-names.js';
import { historyOf } from '../../../core/explore.js';
import { call } from '../live-source.js';
import { syntheticExplorer } from './synthetic.js';

/** @typedef {import('../source.js').CloudSource} CloudSource */
/** @typedef {import('../../../core/explore.js').History} History */
/** @typedef {{date:string, text:string}} Note */
/** GET /api/cloud/daily. @typedef {{metrics:Array<{metric_id:string, days:Array<{date:string, value:number}>}>, pending_days:number, pins:string[], first_date:string|null, sent_by:string[]}} Daily */
/** @typedef {{start:string, end:string, metrics?:readonly string[]}} DailyQuery */
/** @typedef {{daily(query:DailyQuery):Promise<Daily>, day(date:string):Promise<import('../../../core/day-timeline.js').DayTimeline>,
 *   notes():Promise<Note[]>, setNote(date:string, text:string):Promise<void>, setPins(pins:string[]):Promise<void>}} Reads */
/** What every page shares: notes and pins as last read or saved, null until then.
 * @typedef {{notes:Note[]|null, pins:string[]|null}} Shared */
/** @typedef {{today:string, reads:Reads, get():Shared, set(change:Partial<Shared>):void,
 *   subscribe(listener:()=>void):()=>void, held:Map<string, {at:number, daily:Daily, history:History}>}} Explorer */

/** Days every page that shows all metrics reads: a 90-day chart, and the 90 days before its first
 * day for the usual range. One range, so Me, Metrics, Patterns and a recent day share one read. */
const recentDays = 181;
/** How long a read is used again before asking for new data. */
const heldFor = 10 * 60_000;

/** @returns {Reads} */
const liveReads = () => ({
  daily: ({ start, end, metrics = [] }) => {
    const query = new URLSearchParams({ start, end });
    for (const metric of metrics) query.append('metric', metric);
    return call(`/api/cloud/daily?${query}`);
  },
  day: (date) => {
    const query = new URLSearchParams({ date });
    // Only used when the day's file doesn't name its own.
    query.set('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone);
    return call(`/api/cloud/day?${query}`);
  },
  notes: async () => /** @type {{notes:Note[]}} */ (await call('/api/cloud/notes')).notes,
  setNote: async (date, text) => {
    await call(`/api/cloud/notes/${date}`, 'PUT', { text });
  },
  setPins: async (pins) => {
    await call('/api/cloud/pins', 'PUT', { pins });
  },
});

/** Today on the person's own clock. */
function localToday() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
}

/** @type {WeakMap<CloudSource, Explorer>} */
const explorers = new WeakMap();
/** @param {CloudSource} source @returns {Explorer} */
export function explorerOf(source) {
  const known = explorers.get(source);
  if (known) return known;
  /** @type {Shared} */
  let shared = { notes: null, pins: null };
  /** @type {Set<() => void>} */
  const listeners = new Set();
  /** @type {Explorer} */
  const explorer = {
    today: source.synthetic ? source.today : localToday(),
    reads: source.synthetic ? syntheticExplorer(source.today) : liveReads(),
    held: new Map(),
    get: () => shared,
    set: (change) => {
      shared = { ...shared, ...change };
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  explorers.set(source, explorer);
  return explorer;
}

/** The read shared by the pages with every metric. @param {Explorer} explorer @returns {DailyQuery} */
export const recent = ({ today }) => ({
  start: shiftDate(today, -recentDays),
  end: shiftDate(today, -1),
});

/** @param {unknown} reason */
export const messageOf = (reason) =>
  reason instanceof Error && reason.message
    ? reason.message
    : 'Your data could not be loaded. Reload the page to try again.';

/**
 * Daily numbers for a range; null until the first answer. Days the server hasn't read yet arrive
 * in further answers (`pending` says how many are left), newest first.
 * @param {Explorer} explorer @param {DailyQuery} query
 * @returns {{daily:Daily|null, history:History, pending:number, error:string}}
 */
export function useDaily(explorer, { start, end, metrics }) {
  const wanted = metrics?.join(' ') ?? '';
  const key = `${start} ${end} ${wanted}`;
  const [, render] = useState(0);
  const [failure, setFailure] = useState({ key: '', message: '' });
  useEffect(() => {
    let active = true;
    const read = async () => {
      let before = Infinity;
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- each answer says whether to ask again
        const daily = await explorer.reads.daily({
          start,
          end,
          ...(wanted ? { metrics: wanted.split(' ') } : {}),
        });
        explorer.held.set(key, { at: Date.now(), daily, history: historyOf(daily.metrics) });
        if (!explorer.get().pins) explorer.set({ pins: daily.pins });
        if (!active) return;
        render((count) => count + 1);
        // Done, or the rest can't be read: never ask forever.
        if (!daily.pending_days || daily.pending_days >= before) return;
        before = daily.pending_days;
      }
    };
    const held = explorer.held.get(key);
    if (!held || held.daily.pending_days || Date.now() - held.at > heldFor)
      read().catch((/** @type {unknown} */ reason) => {
        if (active) setFailure({ key, message: messageOf(reason) });
      });
    return () => {
      active = false;
    };
  }, [explorer, key, start, end, wanted]);
  const held = explorer.held.get(key);
  return {
    daily: held?.daily ?? null,
    history: held?.history ?? nothing,
    pending: held?.daily.pending_days ?? 0,
    error: failure.key === key ? failure.message : '',
  };
}
/** @type {History} */
const nothing = new Map();

/** The person's notes, oldest first, and their pins. @param {Explorer} explorer */
export function useShared(explorer) {
  const shared = useSyncExternalStore(explorer.subscribe, explorer.get);
  const missing = shared.notes === null;
  useEffect(() => {
    if (!missing) return;
    explorer.reads
      .notes()
      .then((notes) => explorer.set({ notes }))
      // Pages work without them; saving one says what is wrong.
      .catch(() => explorer.set({ notes: [] }));
  }, [explorer, missing]);
  const saveNote = useCallback(
    async (/** @type {string} */ date, /** @type {string} */ text) => {
      await explorer.reads.setNote(date, text);
      const others = (explorer.get().notes ?? []).filter((note) => note.date !== date);
      explorer.set({
        notes: sorted([...others, ...(text ? [{ date, text }] : [])], (a, b) =>
          a.date < b.date ? -1 : 1,
        ),
      });
    },
    [explorer],
  );
  const savePins = useCallback(
    async (/** @type {string[]} */ pins) => {
      const before = explorer.get().pins;
      explorer.set({ pins });
      try {
        await explorer.reads.setPins(pins);
      } catch (reason) {
        explorer.set({ pins: before });
        throw reason;
      }
    },
    [explorer],
  );
  return { notes: shared.notes ?? [], pins: shared.pins ?? [], saveNote, savePins };
}
