// The health explorer's arithmetic (docs/cloud/explorer.md): a person's usual range, what stands
// out from it, and which of their own days went together. Pure functions over daily numbers, used
// by the pages and by the assistant tools, so both say the same. No AI, no goals and no published
// health ranges (owner, 2026-12-28): a day is only ever compared with the person's other days.
// A day without data is absent, never zero.
import { sorted } from './collections.js';
import { shiftDate } from './daily-names.js';
import { explorerMetric, formatMetric, formatRange, shownNumber } from './explorer-metrics.js';

/** @typedef {import('./explorer-metrics.js').ExplorerMetric} ExplorerMetric */
/** One metric's days by date. @typedef {ReadonlyMap<string, number>} Days */
/** Days by metric id. @typedef {ReadonlyMap<string, Days>} History */
/** @typedef {readonly [number, number]} Range */
/** @typedef {'above'|'below'|'in'} Place */
/** A sentence; a `{mark}` is highlighted on the page. @typedef {Array<string|{mark:string}>} Rich */

/** The usual range: 8 of every 10 days in the 90 days before, once 21 of them have data
 * (owner, 2026-12-28). */
const usualDays = 90;
export const usualNeeds = 21;

/** @param {ReadonlyArray<{metric_id:string, days:ReadonlyArray<{date:string, value:number}>}>} metrics @returns {Map<string, Map<string, number>>} */
export const historyOf = (metrics) =>
  new Map(
    metrics.map((entry) => [
      entry.metric_id,
      new Map(entry.days.map(({ date, value }) => [date, value])),
    ]),
  );
/** Every date from start to end. @param {string} start @param {string} end */
export function datesBetween(start, end) {
  /** @type {string[]} */
  const dates = [];
  for (let date = start; date <= end; date = shiftDate(date, 1)) dates.push(date);
  return dates;
}
/** @param {readonly number[]} values */
export const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
/** The values on these dates; days without data are left out. @param {Days|undefined} days @param {readonly string[]} dates */
export const valuesOn = (days, dates) =>
  dates.flatMap((date) => {
    const value = days?.get(date);
    return value === undefined ? [] : [value];
  });
/** @param {readonly number[]} ascending @param {number} share */
export function quantile(ascending, share) {
  const at = (ascending.length - 1) * share;
  const low = ascending[Math.floor(at)] ?? 0;
  const high = ascending[Math.min(Math.floor(at) + 1, ascending.length - 1)] ?? low;
  return low + (high - low) * (at - Math.floor(at));
}

/** The 90 dates before each date asked for: charts ask for the same ones for every metric.
 * @type {Map<string, string[]>} */
const windows = new Map();
/** @param {string} date */
function daysBefore(date) {
  const held = windows.get(date);
  if (held) return held;
  if (windows.size > 5000) windows.clear();
  const dates = datesBetween(shiftDate(date, -usualDays), shiftDate(date, -1));
  windows.set(date, dates);
  return dates;
}

/** The person's usual range on `date`, from the 90 days before it; null while there are too few.
 * @param {Days|undefined} days @param {string} date @returns {Range|null} */
export function usualRange(days, date) {
  if (!days) return null;
  const before = sorted(valuesOn(days, daysBefore(date)), (a, b) => a - b);
  return before.length < usualNeeds ? null : [quantile(before, 0.1), quantile(before, 0.9)];
}
/** Where a value is, judged on the numbers a reader sees, so "58" never reads as above "54 to 58".
 * @param {ExplorerMetric} metric @param {number} value @param {Range|null} usual @returns {Place|null} */
export function placeOf(metric, value, usual) {
  if (!usual) return null;
  const shown = shownNumber(metric, value);
  if (shown > shownNumber(metric, usual[1])) return 'above';
  return shown < shownNumber(metric, usual[0]) ? 'below' : 'in';
}

/** @typedef {{date:string, value:number|null, usual:Range|null, place:Place|null}} ChartDay */
/** Every date from start to end with its value, usual range and place.
 * @param {ExplorerMetric} metric @param {Days|undefined} days @param {string} start @param {string} end
 * @returns {ChartDay[]} */
export const chartDays = (metric, days, start, end) =>
  datesBetween(start, end).map((date) => {
    const value = days?.get(date) ?? null;
    const usual = usualRange(days, date);
    return { date, value, usual, place: value === null ? null : placeOf(metric, value, usual) };
  });

/** The newest day with data, on or before `date`. @param {Days|undefined} days @param {string} date */
export function latestDate(days, date) {
  let latest = null;
  for (const key of days?.keys() ?? [])
    if (key <= date && (latest === null || key > latest)) latest = key;
  return latest;
}

/** @typedef {{metric:ExplorerMetric, date:string, value:number, usual:Range|null, place:Place|null, distance:number}} Reading */
/** One day's number for a metric, or null when it has none. @param {History} history @param {ExplorerMetric} metric @param {string} date @returns {Reading|null} */
export function readingOn(history, metric, date) {
  const days = history.get(metric.id);
  const value = days?.get(date);
  if (value === undefined) return null;
  const usual = usualRange(days, date);
  const place = placeOf(metric, value, usual);
  const width = usual ? usual[1] - usual[0] : 0;
  const past =
    !usual || place === 'in' ? 0 : place === 'above' ? value - usual[1] : usual[0] - value;
  return { metric, date, value, usual, place, distance: past / (width || Math.abs(value) || 1) };
}
/** Every metric's reading on a day, in catalog order. @param {History} history @param {string} date */
export const readingsOn = (history, date) =>
  [...history.keys()].flatMap((id) => {
    const metric = explorerMetric(id);
    const reading = metric && readingOn(history, metric, date);
    return reading ? [reading] : [];
  });
/** The readings outside the usual range, furthest first. @param {readonly Reading[]} readings */
export const outside = (readings) =>
  sorted(
    readings.filter(({ place }) => place === 'above' || place === 'below'),
    (a, b) => b.distance - a.distance,
  );
/** How many days in a row, back from `date`, a metric was on this side of the usual range.
 * @param {History} history @param {Reading} reading */
export function streak(history, reading) {
  let count = 0;
  for (let date = reading.date; ; date = shiftDate(date, -1)) {
    if (readingOn(history, reading.metric, date)?.place !== reading.place) return count;
    count += 1;
  }
}

// ---------------------------------------------------------------- words

/** The name inside a sentence: "resting heart rate", "REM sleep". @param {ExplorerMetric} metric */
export const inSentence = ({ name }) =>
  /^(?:[A-Z]{2}|Vitamin )/.test(name) ? name : name.charAt(0).toLowerCase() + name.slice(1);
/** "above your usual 53 to 57". @param {Reading} reading */
export const placeText = ({ metric, usual, place }) =>
  !usual || !place
    ? 'not enough days yet to know your usual'
    : place === 'in'
      ? `in your usual range, ${formatRange(metric, usual)}`
      : `${place} your usual ${formatRange(metric, usual)}`;
/** "Dec 24". @param {string} date */
export const monthDay = (date) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
/** @param {Rich} rich */
export const plainText = (rich) =>
  rich.map((part) => (typeof part === 'string' ? part : part.mark)).join('');

const sleepId = 'health.sleep_minutes';
const exerciseId = 'health.exercise';
/** Metrics named first when several stand out, so a rare vitamin doesn't open the page. */
const headline = new Set([
  'health.resting_heart_rate',
  'health.hrv',
  'health.steps',
  'health.respiratory_rate',
  'health.wrist_temperature',
  'health.exercise',
  'health.blood_oxygen',
]);
/** The reading to lead with. @param {readonly Reading[]} readings */
export const leading = (readings) => {
  const out = outside(readings);
  return out.find(({ metric }) => headline.has(metric.id)) ?? out[0] ?? null;
};

/** "Last night you slept 7 h, which is normal for you." @param {Reading} night @param {string} when @returns {Rich} */
const sleptSentence = (night, when) => [
  `${when} you slept `,
  { mark: formatMetric(night.metric, night.value) },
  night.place === 'in'
    ? ', which is normal for you.'
    : night.place === 'above'
      ? ', longer than usual.'
      : night.place === 'below'
        ? ', shorter than usual.'
        : '.',
];

/** Me's opening sentences about `date` (yesterday, and the night after it).
 * @param {History} history @param {string} date @param {{day:string, night:string}} words @returns {Rich} */
export function daySentences(history, date, words) {
  const readings = readingsOn(history, date);
  const night = readings.find(({ metric }) => metric.id === sleepId);
  const top = leading(readings.filter(({ metric }) => metric.id !== sleepId));
  const steps = readings.find(({ metric }) => metric.id === 'health.steps');
  /** @type {Rich} */
  const out = [];
  if (top)
    out.push(
      `${words.day} your ${inSentence(top.metric)} was `,
      { mark: formatMetric(top.metric, top.value) },
      `, ${placeText(top)}. `,
    );
  else if (steps)
    out.push(
      `${words.day} you took `,
      { mark: formatMetric(steps.metric, steps.value) },
      steps.place === 'in' ? ', in your usual range. ' : '. ',
    );
  if (night) out.push(...sleptSentence(night, words.night));
  return out;
}

// ---------------------------------------------------------------- patterns

/** Days looked at: two 4-week halves. */
export const patternDays = 56;
/** Days with both numbers a pair needs, and the fewest on either side of the split. */
export const pairNeeds = 21;
const sideNeeds = 7;
/** Welch's t a difference must reach, as for weekly insights (insight-patterns.js): high, because
 * one page makes many comparisons, and higher for weekdays, with 8 of each. */
const steady = 3.5;
const steadyWeekday = 5;

/** @param {readonly number[]} values */
const variance = (values) => {
  const middle = mean(values);
  return values.reduce((sum, value) => sum + (value - middle) ** 2, 0) / (values.length - 1);
};
/** Welch's t for the difference in means. @param {readonly number[]} a @param {readonly number[]} b */
function welch(a, b) {
  const difference = mean(a) - mean(b);
  const spread = Math.sqrt(variance(a) / a.length + variance(b) / b.length);
  return spread === 0 ? (difference === 0 ? 0 : Math.sign(difference) * 99) : difference / spread;
}

/** @typedef {{name:string, values:number[], average:number}} Side */
/** `kind` pair: days split by another metric; weekday: one weekday against the rest; change: the
 * last 4 weeks against the 4 before.
 * @typedef {{kind:'pair'|'weekday'|'change', metric:ExplorerMetric, with?:ExplorerMetric, sides:[Side, Side], text:Rich, basis:string, strength:number}} Pattern */

/** "slept 26 min longer", "your resting heart rate was 3 bpm lower". @param {ExplorerMetric} metric @param {number} difference @param {boolean} now @returns {[string, string]} */
function comparative(metric, difference, now = false) {
  const size = formatMetric(metric, Math.abs(difference));
  const more = difference > 0;
  if (metric.id === sleepId)
    return [now ? 'You sleep' : 'You slept', `${size} ${more ? 'longer' : 'less'}`];
  if (metric.id === exerciseId)
    return [now ? 'You exercise' : 'You exercised', `${size} ${more ? 'longer' : 'less'}`];
  if (metric.id === 'health.steps') {
    const count = (Math.round(Math.abs(difference) / 100) * 100).toLocaleString('en');
    return [now ? 'You walk' : 'You walked', `${count} ${more ? 'more' : 'fewer'} steps`];
  }
  return [
    `Your ${inSentence(metric)} ${now ? 'is' : 'was'}`,
    metric.unit === 'duration'
      ? `${size} ${more ? 'longer' : 'shorter'}`
      : `${size} ${more ? 'higher' : 'lower'}`,
  ];
}
/** @param {string} name @param {readonly number[]} values @returns {Side} */
const side = (name, values) => ({ name, values: [...values], average: mean(values) });
/** Differs in the numbers as shown. @param {ExplorerMetric} metric @param {readonly number[]} a @param {readonly number[]} b */
const visible = (metric, a, b) => shownNumber(metric, mean(a)) !== shownNumber(metric, mean(b));

/**
 * A pair of the person's own metrics: the days with more of `driver` against the days with less.
 * A night is the one that follows the day. Null with too few days to say anything.
 * @param {History} history @param {ExplorerMetric} driver @param {ExplorerMetric} outcome @param {readonly string[]} dates
 * @returns {(Pattern & {clear:boolean, days:number})|null}
 */
export function comparePair(history, driver, outcome, dates) {
  const from = history.get(driver.id);
  const to = history.get(outcome.id);
  const both = dates.flatMap((date) => {
    const x = from?.get(date);
    const y = to?.get(date);
    return x === undefined || y === undefined ? [] : [{ x, y }];
  });
  if (both.length < pairNeeds) return null;
  /** @param {number} limit */
  const splitAt = (limit) => ({
    more: both.filter(({ x }) => x >= limit).map(({ y }) => y),
    less: both.filter(({ x }) => x < limit).map(({ y }) => y),
  });
  const middle = quantile(
    sorted(
      both.map(({ x }) => x),
      (a, b) => a - b,
    ),
    0.5,
  );
  const half = driver.id === exerciseId ? splitAt(30) : null;
  const byHalfHour = half && Math.min(half.more.length, half.less.length) >= sideNeeds;
  const { more, less } = byHalfHour ? half : splitAt(middle);
  if (Math.min(more.length, less.length) < sideNeeds) return null;
  const strength = welch(more, less);
  const [start, size] = comparative(outcome, mean(more) - mean(less));
  const name = inSentence(driver);
  const limit = byHalfHour ? '30 min' : formatMetric(driver, middle);
  const nights = outcome.night;
  return {
    kind: 'pair',
    metric: outcome,
    with: driver,
    clear: Math.abs(strength) >= steady && visible(outcome, more, less),
    days: both.length,
    strength: Math.abs(strength),
    sides: [side(`${limit} or more`, more), side(`Under ${limit}`, less)],
    text: [
      `${start} `,
      { mark: size },
      byHalfHour
        ? ` ${nights ? 'after' : 'on'} days with 30 minutes of exercise or more.`
        : ` ${nights && !driver.night ? 'after' : 'on'} days with more ${name}.`,
    ],
    basis: `Based on ${both.length} ${nights ? 'nights' : 'days'}. Each dot is a ${nights ? 'night' : 'day'}, the black line is the average.`,
  };
}

const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** @param {string} date */
export const weekdayOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** What a day holds that a night or a heart may follow, and what is looked at after it. Steps and
 * exercise are never set against each other: they are the same walk. */
const drivers = [
  exerciseId,
  'health.steps',
  'health.caffeine',
  'health.alcohol',
  'health.daylight',
  'health.water',
  'health.mindful_minutes',
];
const outcomes = [sleepId, 'health.deep_sleep', 'health.resting_heart_rate', 'health.hrv'];
const changing = [
  sleepId,
  'health.steps',
  'health.exercise',
  'health.resting_heart_rate',
  'health.hrv',
  'health.respiratory_rate',
  'health.walking_heart_rate',
  'health.daylight',
];
const byWeekday = [sleepId, 'health.steps', exerciseId, 'health.daylight'];

/** What patterns and pair checks may name: the daily numbers they read. */
export const patternMetrics = [...new Set([...drivers, ...outcomes, ...changing, ...byWeekday])];

/** @param {string} id */
function known(id) {
  const metric = explorerMetric(id);
  if (!metric) throw new Error(`Unknown metric ${id}.`);
  return metric;
}

/** The last 4 weeks against the 4 before. @param {History} history @param {ExplorerMetric} metric @param {readonly string[]} dates @returns {Pattern|null} */
function changeOf(history, metric, dates) {
  const days = history.get(metric.id);
  const before = valuesOn(days, dates.slice(0, patternDays / 2));
  const now = valuesOn(days, dates.slice(patternDays / 2));
  if (Math.min(before.length, now.length) < 14) return null;
  const strength = welch(now, before);
  if (Math.abs(strength) < steady || !visible(metric, now, before)) return null;
  const [start, size] = comparative(metric, mean(now) - mean(before), true);
  return {
    kind: 'change',
    metric,
    strength: Math.abs(strength),
    sides: [side('The last 4 weeks', now), side('The 4 weeks before', before)],
    text: [`${start} `, { mark: size }, ' than a month ago.'],
    basis: `${formatMetric(metric, mean(now))} on average in the last 4 weeks, ${formatMetric(metric, mean(before))} in the 4 before.`,
  };
}
/** The weekday that differs most from the others. @param {History} history @param {ExplorerMetric} metric @param {readonly string[]} dates @returns {Pattern|null} */
function weekdayPattern(history, metric, dates) {
  const days = history.get(metric.id);
  /** @type {Pattern|null} */
  let best = null;
  for (const [index, name] of weekdayNames.entries()) {
    const on = valuesOn(
      days,
      dates.filter((date) => weekdayOf(date) === index),
    );
    const other = valuesOn(
      days,
      dates.filter((date) => weekdayOf(date) !== index),
    );
    if (on.length < 6 || other.length < pairNeeds) continue;
    const strength = welch(on, other);
    if (Math.abs(strength) < steadyWeekday || !visible(metric, on, other)) continue;
    if (best && best.strength >= Math.abs(strength)) continue;
    const [start, size] = comparative(metric, mean(on) - mean(other), true);
    const unit = metric.night ? 'nights' : 'days';
    best = {
      kind: 'weekday',
      metric,
      strength: Math.abs(strength),
      sides: [side(`${name}s`, on), side(`Other ${unit}`, other)],
      text: [`${start} `, { mark: size }, ` on ${name}s.`],
      basis: `Based on ${on.length + other.length} ${unit}, ${on.length} of them ${name}s.`,
    };
  }
  return best;
}

/** @param {Pattern[]} list */
const strongest = (list) => sorted(list, (a, b) => b.strength - a.strength);

/**
 * What went together in the 8 weeks up to `end`, strongest first and one per metric and kind, and
 * the pairs looked at that showed nothing clear.
 * @param {History} history @param {string} end
 */
export function findPatterns(history, end) {
  const dates = datesBetween(shiftDate(end, 1 - patternDays), end);
  const pairs = drivers.flatMap((driver) =>
    outcomes.flatMap((outcome) => {
      const pair = comparePair(history, known(driver), known(outcome), dates);
      return pair ? [pair] : [];
    }),
  );
  /** One pair per outcome: more exercise and more steps are often the same days. */
  const clear = strongest(pairs.filter((pair) => pair.clear)).filter(
    (pair, index, all) => all.findIndex(({ metric }) => metric.id === pair.metric.id) === index,
  );
  const weekdays = byWeekday.flatMap((id) => weekdayPattern(history, known(id), dates) ?? []);
  const changes = changing.flatMap((id) => changeOf(history, known(id), dates) ?? []);
  return {
    dates,
    patterns: [
      ...clear.slice(0, 3),
      ...strongest(weekdays).slice(0, 2),
      ...strongest(changes).slice(0, 3),
    ],
    unclear: pairs
      .filter((pair) => !pair.clear)
      .slice(0, 8)
      .map((pair) => ({
        with: /** @type {ExplorerMetric} */ (pair.with),
        metric: pair.metric,
        days: pair.days,
      })),
  };
}
