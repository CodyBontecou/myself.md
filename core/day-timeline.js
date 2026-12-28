// One day as it went by (docs/cloud/explorer.md): sleep stages, heart rate, steps and workouts from
// 6 am until 9 am the next morning, so a day ends with the night that follows it (owner,
// 2026-12-28). Read from the day's file and the next one; times are the person's own clock.
import { items, member, valueOf, wholeFile } from './json-slices.js';
import { shiftDate } from './daily-names.js';
import { sorted } from './collections.js';

export const timelineMinutes = 27 * 60;
export const heartStep = 5;
export const stepsStep = 30;
/** Sleep before noon belongs to the night before. */
const nightFrom = 6 * 60;

/** @typedef {'awake'|'rem'|'light'|'deep'|'asleep'} Stage */
/** Minutes are counted from 6 am. `heart` has one value per 5 minutes and `steps` one per half
 * hour; null is no data.
 * @typedef {{date:string, timezone:string, starts_at:string,
 *   sleep:Array<{stage:Stage, from:number, to:number}>, heart:Array<number|null>,
 *   steps:Array<number|null>, workouts:Array<{name:string, from:number, to:number, distance_m:number|null, average_heart_rate:number|null}>}} DayTimeline */

/** `asleep`: the source didn't say which stage. In-bed time isn't sleep. @type {Record<string, Stage>} */
const stages = {
  awake: 'awake',
  wake: 'awake',
  rem: 'rem',
  core: 'light',
  light: 'light',
  deep: 'deep',
  unspecified: 'asleep',
  asleep: 'asleep',
  sleeping: 'asleep',
};

/** @param {unknown} zone @returns {zone is string} */
export function isTimezone(zone) {
  if (typeof zone !== 'string' || zone.length > 64) return false;
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone: zone }));
  } catch {
    return false;
  }
}
/** Minutes the clock in `zone` is ahead of UTC at `time`. @param {number} time @param {string} zone */
function offsetAt(time, zone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    })
      .formatToParts(time)
      .map(({ type, value }) => [type, Number(value)]),
  );
  const { year = 0, month = 1, day = 1, hour = 0, minute = 0 } = parts;
  return Math.round((Date.UTC(year, month - 1, day, hour, minute) - time) / 60_000);
}
/** The instant a clock in `zone` shows this hour on `date`. @param {string} date @param {number} hour @param {string} zone */
export function clockInstant(date, hour, zone) {
  const wall = Date.parse(`${date}T00:00:00Z`) + hour * 3_600_000;
  const first = wall - offsetAt(wall, zone) * 60_000;
  return wall - offsetAt(first, zone) * 60_000;
}

/** Times with nanoseconds too, which Date.parse may refuse. @param {unknown} text */
const instant = (text) =>
  typeof text === 'string' ? Date.parse(text.replace(/(\.\d{3})\d+/, '$1')) : NaN;
/** @param {unknown} value @returns {value is number} */
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

/** @typedef {{from:number, to:number, value:number, source:string}} Sample */

/** The zone a file's day is in, if it says. @param {Uint8Array} bytes */
export function fileTimezone(bytes) {
  const zone = valueOf(member(wholeFile(bytes), 'time_context', 'calendar_timezone'));
  return isTimezone(zone) ? zone : null;
}

const stepType = 'HKQuantityTypeIdentifierStepCount';
const heartType = 'HKQuantityTypeIdentifierHeartRate';

/** @param {any} item @returns {Sample} */
const plain = (item) => ({
  from: instant(item.timestamp),
  to: instant(item.endDate ?? item.timestamp),
  value: item.value,
  source: String(item.source ?? item.sourceName ?? ''),
});

/** A file's timed samples. The archive of raw records is searched only for what the file's own
 * lists don't have. @param {Uint8Array} bytes */
export function daySamples(bytes) {
  const file = wholeFile(bytes);
  /** @param {...string} path */
  const list = (...path) => {
    const value = valueOf(member(file, ...path));
    return Array.isArray(value) ? value : [];
  };
  const heart = list('heart', 'heartRateSamples').map(plain);
  const steps = [
    ...list('activity', 'stepSamples'),
    ...list('activity', 'detailSamples').filter((item) => item?.healthKitType === stepType),
  ].map(plain);
  const wanted = new Set([
    ...(heart.length ? [] : [heartType]),
    ...(steps.length ? [] : [stepType]),
  ]);
  if (wanted.size)
    for (const record of items(member(file, 'healthkit_record_archive', 'records'))) {
      const type = valueOf(member(record, 'object_type_identifier'));
      if (!wanted.has(type)) continue;
      const { payload, start_date, end_date, source_revision, device } = valueOf(record);
      const source = `${source_revision?.bundle_identifier ?? ''}|${device?.model ?? source_revision?.product_type ?? ''}`;
      if (type === stepType)
        steps.push({
          from: instant(start_date),
          to: instant(end_date),
          value: payload?.sum?.value ?? payload?.value,
          source,
        });
      else if (Array.isArray(payload?.series) && payload.series.length)
        for (const part of payload.series)
          heart.push({
            from: instant(part.date_interval?.start_date),
            to: instant(part.date_interval?.end_date),
            value: heartRate(part.quantity),
            source,
          });
      else
        heart.push({
          from: instant(start_date),
          to: instant(end_date),
          value: heartRate(payload),
          source,
        });
    }
  return {
    sleep: list('sleep', 'sleepStages'),
    workouts: workoutsOf(file),
    heart,
    steps,
  };
}
/** Beats a minute; HealthKit may store beats a second. @param {any} quantity */
const heartRate = (quantity) =>
  isNumber(quantity?.value) ? quantity.value * (quantity.unit === 'count/s' ? 60 : 1) : Number.NaN;
/** A workout's own fields, without its route and samples. @param {import('./json-slices.js').Slice} file */
const workoutsOf = (file) =>
  [...items(member(file, 'workouts'))].map((workout) => {
    /** @param {string} key */
    const field = (key) => valueOf(member(workout, key));
    return {
      type: field('type'),
      start: field('startTimeISO'),
      end: field('endTimeISO'),
      duration: field('duration'),
      distance: field('distance'),
      heart: field('avgHeartRate'),
    };
  });

/** @param {readonly number[]} values */
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Steps per half hour. A phone and a watch count the same walk, so each half hour takes the
 * source that counted most, never the sum of them. @param {readonly Sample[]} samples minutes since 6 am */
function stepBuckets(samples) {
  const count = timelineMinutes / stepsStep;
  /** @type {Map<string, Array<number|null>>} */
  const bySource = new Map();
  for (const { from, to, value, source } of samples) {
    const buckets = bySource.get(source) ?? Array.from({ length: count }, () => null);
    bySource.set(source, buckets);
    const length = Math.max(to - from, 0);
    const last = Math.floor(length ? (to - 1e-6) / stepsStep : from / stepsStep);
    for (let index = Math.floor(from / stepsStep); index <= last; index += 1) {
      if (index < 0 || index >= count) continue;
      const inside = Math.min(to, (index + 1) * stepsStep) - Math.max(from, index * stepsStep);
      buckets[index] = (buckets[index] ?? 0) + (length ? (value * inside) / length : value);
    }
  }
  return Array.from({ length: count }, (_, index) => {
    const values = [...bySource.values()].flatMap((buckets) => buckets[index] ?? []);
    return values.length ? Math.round(Math.max(...values)) : null;
  });
}

/** @param {{from:number}} a @param {{from:number}} b */
const byTime = (a, b) => a.from - b.from;

/**
 * @param {string} date @param {string} timezone the person's zone that day
 * @param {ReadonlyArray<ReturnType<typeof daySamples>>} parts the samples of `date`'s files and the next day's
 * @returns {DayTimeline}
 */
export function dayTimeline(date, timezone, parts) {
  const start = clockInstant(date, 6, timezone);
  const end = clockInstant(shiftDate(date, 1), 9, timezone);
  /** @param {number} time */
  const minute = (time) => (time - start) / 60_000;
  /** @param {readonly Sample[]} samples */
  const inside = (samples) =>
    samples.flatMap((sample) =>
      isNumber(sample.value) && sample.to > start && sample.from < end
        ? [{ ...sample, from: minute(sample.from), to: minute(Math.max(sample.to, sample.from)) }]
        : [],
    );

  /** Two files can hold the same night. @type {Map<string, {stage:Stage, from:number, to:number}>} */
  const sleep = new Map();
  for (const item of parts.flatMap((part) => part.sleep)) {
    const stage = stages[String(item?.stage)];
    const from = minute(instant(item?.startDate));
    const to = Math.min(minute(instant(item?.endDate)), timelineMinutes);
    if (stage && from >= nightFrom && to > from) sleep.set(`${stage}|${from}`, { stage, from, to });
  }
  /** @type {number[][]} */
  const beats = Array.from({ length: timelineMinutes / heartStep }, () => []);
  for (const { from, value } of inside(parts.flatMap((part) => part.heart)))
    beats[Math.floor(from / heartStep)]?.push(value);
  /** @type {Map<string, DayTimeline['workouts'][number]>} */
  const workouts = new Map();
  for (const item of parts.flatMap((part) => part.workouts)) {
    const begins = instant(item.start);
    const ends = Number.isNaN(instant(item.end))
      ? begins + (isNumber(item.duration) ? item.duration * 1000 : 0)
      : instant(item.end);
    if (!(begins >= start && begins < end)) continue;
    const from = minute(begins);
    workouts.set(`${item.type}|${from}`, {
      name: typeof item.type === 'string' ? item.type : 'Workout',
      from,
      to: Math.min(minute(ends), timelineMinutes),
      distance_m: isNumber(item.distance) && item.distance > 0 ? item.distance : null,
      average_heart_rate: isNumber(item.heart) ? item.heart : null,
    });
  }
  return {
    date,
    timezone,
    starts_at: new Date(start).toISOString(),
    sleep: sorted([...sleep.values()], byTime),
    heart: beats.map((values) => (values.length ? Math.round(mean(values)) : null)),
    steps: stepBuckets(inside(parts.flatMap((part) => part.steps))),
    workouts: sorted([...workouts.values()], byTime),
  };
}
