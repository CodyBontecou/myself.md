// Patterns for weekly insights (docs/cloud/agents.md): daily numbers from Agent Data records, and
// the differences in them that are large and steady enough to mention. The numbers, the basis and
// the citations all come from here. A language model only picks patterns and words them, and
// `wordingProblem` refuses wording that adds a number, a medical claim or a cause.
import { dailyName, nightDate, shiftDate } from './daily-names.js';
import { sorted } from './collections.js';

/** @typedef {'health_md'|'whereday'|'screentime_md'} App */
/** @typedef {'duration'|'steps'|'kcal'|'bpm'|'ms'} Format */
/** @typedef {'sleep'|'movement'|'heart'|'screen'|'places'} Group */
/** What one series is called and how large a difference is worth mentioning, in its own unit.
 * @typedef {{key:string, label:string, group:Group, app:App, format:Format, minDifference:number, night:boolean}} Measure */
/** One day's number and the records that decide who may see it. @typedef {{value:number, records:string[]}} Day */
/** @typedef {{owner:string, measure:Measure, days:Map<string, Day>}} Series */
/** The fields used of a Read API `records` item.
 * @typedef {{record_id:string, source_id:string, metric_ids:string[], owner_date:string|null, capture_status:string, inline:boolean, value?:unknown, artifact:{artifact_id:string, schema_version:number|null}}} RecordItem */
/**
 * `facts` is what the model sees: formatted strings only. `plain` is the same finding in fixed words.
 * @typedef {{kind:'days_split'|'change'|'weekday'|'together', facts:Record<string, string>, plain:string,
 *   apps:App[], basis:{count:number, of:number, unit:'days'|'nights'},
 *   inputs:Array<{owner:string, record_ids:string[]}>, strength:number}} Pattern
 */

/** Days looked at: two 4-week halves. */
export const patternDays = 56;
const maxCited = 512;
/** Welch's t a difference must reach. High, because each run makes about 60 comparisons, and
 * higher for weekdays: 8 of each in the window, so chance differences are larger. When two people
 * must both differ the same way, each may differ a little less. */
const steady = 3.5;
const steadyWeekday = 5;
const steadyTogether = 3;
const minute = 60;

/** @type {Record<string, Measure>} */
export const measures = {
  sleep: measure('sleep', 'sleep', 'sleep', 'duration', 15 * minute),
  deep: measure('deep', 'deep sleep', 'sleep', 'duration', 10 * minute),
  rem: measure('rem', 'REM sleep', 'sleep', 'duration', 10 * minute),
  steps: measure('steps', 'steps', 'movement', 'steps', 500),
  energy: measure('energy', 'active energy', 'movement', 'kcal', 40),
  exercise: measure('exercise', 'exercise', 'movement', 'duration', 5 * minute),
  resting: measure('resting', 'resting heart rate', 'heart', 'bpm', 2),
  hrv: measure('hrv', 'heart rate variability', 'heart', 'ms', 5),
  screen: measure('screen', 'screen time', 'screen', 'duration', 20 * minute),
  away: measure('away', 'time away from home', 'places', 'duration', 30 * minute),
};
/** @param {string} key @param {string} label @param {Group} group @param {Format} unit @param {number} minDifference @returns {Measure} */
function measure(key, label, group, unit, minDifference) {
  const app = group === 'screen' ? 'screentime_md' : group === 'places' ? 'whereday' : 'health_md';
  return { key, label, group, app, format: unit, minDifference, night: group === 'sleep' };
}

/** A shared daily name's sources in our unit, best first. @param {string} name @param {string} key
 * @param {number} scale @returns {Array<[string, [string, number]]>} */
const named = (name, key, scale) =>
  (dailyName(name)?.sources ?? []).map((source) => [source.metric, [key, source.scale * scale]]);
/**
 * Daily numbers in Health.md's JSON and what one unit is in ours. Sleep and steps are the numbers
 * the charts show (daily-names.js). A list, not every metric: the
 * sensitive categories (cycle, mental health, symptoms, clinical, medications) and unclassified
 * metrics are never read for insights.
 * @type {Record<string, [string, number]>}
 */
export const healthMetrics = {
  ...Object.fromEntries(named('health.sleep_minutes', 'sleep', minute)),
  'healthmd.health_data#/sleep/deepSleep': ['deep', 1],
  'healthmd.health_data#/sleep/remSleep': ['rem', 1],
  ...Object.fromEntries(named('health.steps', 'steps', 1)),
  'healthmd.health_data#/activity/activeCalories': ['energy', 1],
  'healthmd.health_data#/activity/exerciseMinutes': ['exercise', minute],
  'healthmd.health_data#/heart/restingHeartRate': ['resting', 1],
  'healthmd.health_data#/heart/hrv': ['hrv', 1],
};
const place = 'whereday.visits#place';
const visit = 'whereday.visits#visit';
const appUse = 'screentime.md.device-day#applications';
const appSessions = 'screentime.md.device-day#sessions';

/** Read of the person's own data, and of what someone shares: only what can be set side by side. */
export const sharedMetricIds = Object.keys(healthMetrics);
export const ownMetricIds = [...sharedMetricIds, place, visit];
/** Many records a day, so read separately in shorter ranges. */
export const screenMetricIds = [appUse, appSessions];

// ---------------------------------------------------------------- dates

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** @param {string} date */
const weekdayOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

// ---------------------------------------------------------------- records to daily numbers

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** @template T @param {Map<string, T[]>} map @param {string} key @param {T} value */
function push(map, key, value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * One owner's daily series. A day without data is absent, never zero. Nights are keyed by the
 * day they begin. A day cites one record per metric and artifact: records of one metric, day and
 * artifact are shared and deleted together, so one stands for all of them.
 * @param {string} owner @param {readonly RecordItem[]} items @returns {Series[]}
 */
export function dailySeries(owner, items) {
  /** @type {Map<string, Map<string, Day>>} */
  const series = new Map();
  /** @param {string} key @param {string} date @param {Day} day */
  const add = (key, date, day) => {
    const days = series.get(key) ?? new Map();
    days.set(date, day);
    series.set(key, days);
  };
  /** What each day's number was taken from. @type {Map<string, {rank:number, source:string}>} */
  const picked = new Map();
  /** @type {Map<string, RecordItem[]>} */
  const placesAndVisits = new Map();
  /** @type {Map<string, RecordItem[]>} */
  const usage = new Map();
  for (const item of items) {
    if (!item.owner_date || !item.inline) continue;
    const metric = item.metric_ids[0] ?? '';
    const health = healthMetrics[metric];
    if (health) {
      const [key, scale] = health;
      if (typeof item.value !== 'number' || !Number.isFinite(item.value)) continue;
      const date = measures[key]?.night
        ? nightDate(item.owner_date, item.artifact.schema_version)
        : item.owner_date;
      // Several for one day: the best id, then the first source, as the charts pick it.
      const rank = sharedMetricIds.indexOf(metric);
      const before = picked.get(`${key}\n${date}`);
      if (
        before &&
        (before.rank < rank || (before.rank === rank && before.source <= item.source_id))
      )
        continue;
      picked.set(`${key}\n${date}`, { rank, source: item.source_id });
      add(key, date, { value: item.value * scale, records: [item.record_id] });
    } else if (metric === place || metric === visit)
      push(placesAndVisits, `${item.owner_date}\n${item.artifact.artifact_id}`, item);
    else if (screenMetricIds.includes(metric)) push(usage, item.owner_date, item);
  }
  for (const [date, day] of awayDays(placesAndVisits)) add('away', date, day);
  for (const [date, records] of usage) {
    const day = screenDay(records);
    if (day) add('screen', date, day);
  }
  return [...series].flatMap(([key, days]) => {
    const found = measures[key];
    return found ? [{ owner, measure: found, days }] : [];
  });
}

/** Hours at visits that aren't at a place marked home. Nothing without a home: every hour at
 * home would count as away. @param {Map<string, RecordItem[]>} artifacts @returns {Map<string, Day>} */
function awayDays(artifacts) {
  /** @type {Map<string, Day>} */
  const days = new Map();
  let homeKnown = false;
  for (const [key, items] of artifacts) {
    const date = key.slice(0, 10);
    const homes = new Set();
    for (const { metric_ids: ids, value } of items)
      if (ids[0] === place && isObject(value) && value.kind === 'home') homes.add(value.id);
    if (homes.size) homeKnown = true;
    let seconds = 0;
    let known = 0;
    let open = false;
    for (const { metric_ids: ids, value } of items) {
      if (ids[0] !== visit || !isObject(value)) continue;
      const start = Date.parse(String(value.arrivedAt));
      const end = Date.parse(String(value.departedAt));
      // A visit that never ended: that day's time is unknown.
      if (!(end >= start)) open = true;
      known += 1;
      if (!homes.has(value.place_id)) seconds += (end - start) / 1000;
    }
    if (open || !known || days.has(date)) continue;
    days.set(date, { value: seconds, records: oneOfEach(items) });
  }
  return homeKnown ? days : new Map();
}

/** App time over all of a day's devices. A device's day counts its app totals, or its app
 * sessions when it has no totals (Android sends both), and only its own use when it says which
 * records are its own (an iPhone can include the person's other devices).
 * @param {readonly RecordItem[]} items @returns {Day|null} */
function screenDay(items) {
  if (items.some((item) => item.capture_status === 'partial')) return null;
  /** @type {Map<string, RecordItem[]>} */
  const devices = new Map();
  for (const item of items) push(devices, item.artifact.artifact_id, item);
  let milliseconds = 0;
  /** @type {string[]} */
  const records = [];
  for (const device of devices.values()) {
    const totals = device.filter((item) => item.metric_ids[0] === appUse);
    const all = totals.length ? totals : device;
    const own = all.filter(({ value }) => nativeOf(value).ownDevice === true);
    const used = own.length ? own : all;
    for (const { value } of used) {
      const { durationMs } = nativeOf(value);
      if (typeof durationMs !== 'number' || !(durationMs >= 0)) return null;
      milliseconds += durationMs;
    }
    records.push(...oneOfEach(used));
  }
  return { value: milliseconds / 1000, records };
}
/** @param {unknown} value @returns {Record<string, unknown>} */
const nativeOf = (value) => (isObject(value) && isObject(value.native) ? value.native : {});

/** The first record of each metric. @param {readonly RecordItem[]} items */
function oneOfEach(items) {
  /** @type {Map<string, string>} */
  const first = new Map();
  for (const item of items) {
    const metric = item.metric_ids[0] ?? '';
    if (!first.has(metric)) first.set(metric, item.record_id);
  }
  return [...first.values()];
}

// ---------------------------------------------------------------- statistics

/** @param {readonly number[]} values */
function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
/** Welch's t. @param {readonly number[]} a @param {readonly number[]} b */
function welch(a, b) {
  const [meanA, meanB] = [mean(a), mean(b)];
  const error = Math.sqrt(squareError(a, meanA) + squareError(b, meanB));
  if (error === 0) return meanA === meanB ? 0 : Infinity;
  return Math.abs(meanA - meanB) / error;
}
/** @param {readonly number[]} values @param {number} average */
const squareError = (values, average) =>
  values.reduce((sum, value) => sum + (value - average) ** 2, 0) /
  (values.length - 1) /
  values.length;

/** @param {Measure} of @param {number} value */
export function amount(of, value) {
  if (of.format === 'duration') {
    const minutes = Math.round(value / 60);
    const hours = Math.floor(minutes / 60);
    if (!hours) return `${minutes} min`;
    return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  }
  if (of.format === 'steps')
    return `${String(Math.round(value / 100) * 100).replace(/\B(?=(\d{3})+$)/g, ',')} steps`;
  return `${Math.round(value)} ${of.format}`;
}
/** "40 min less" @param {Measure} of @param {number} difference */
const compared = (of, difference) =>
  `${amount(of, Math.abs(difference))} ${difference < 0 ? 'less' : 'more'}`;

// ---------------------------------------------------------------- patterns

/**
 * The patterns worth mentioning for `me`, strongest first. Someone else's data only appears next
 * to the person's own (`together`), as `{{person:1}}`.
 * @param {string} me @param {readonly Series[]} series @param {string} end the last day, YYYY-MM-DD
 * @returns {Pattern[]}
 */
export function findPatterns(me, series, end) {
  const start = shiftDate(end, 1 - patternDays);
  const middle = shiftDate(end, 1 - patternDays / 2);
  const inWindow = series.map((one) => ({
    owner: one.owner,
    measure: one.measure,
    days: new Map([...one.days].filter(([date]) => date >= start && date <= end)),
  }));
  const mine = inWindow.filter((one) => one.owner === me);
  const others = inWindow.filter((one) => one.owner !== me);
  const found = [
    ...mine.flatMap((one) => [change(one, middle), ...weekday(one)]),
    ...splits(mine),
    ...mine.flatMap((one) =>
      others.filter((o) => o.measure === one.measure).flatMap((other) => together(one, other)),
    ),
  ].filter((pattern) => pattern !== null);
  return sorted(
    found.filter((pattern) => pattern.inputs.every((input) => input.record_ids.length <= maxCited)),
    (a, b) => (b.strength === a.strength ? 0 : b.strength > a.strength ? 1 : -1),
  );
}

/** @param {readonly Series[]} used @param {ReadonlyArray<readonly string[]>} dates per series */
function basisAndInputs(used, dates) {
  /** @type {Map<string, Set<string>>} */
  const cited = new Map();
  used.forEach((one, index) => {
    const ids = cited.get(one.owner) ?? new Set();
    for (const date of dates[index] ?? [])
      for (const id of one.days.get(date)?.records ?? []) ids.add(id);
    cited.set(one.owner, ids);
  });
  return {
    apps: [...new Set(used.map((one) => one.measure.app))],
    basis: {
      count: Math.min(...dates.map((list) => list.length)),
      of: patternDays,
      unit: /** @type {'days'|'nights'} */ (
        used.some((one) => one.measure.night) ? 'nights' : 'days'
      ),
    },
    inputs: [...cited].map(([owner, ids]) => ({ owner, record_ids: [...ids] })),
  };
}
/** @param {Series} one @param {readonly string[]} dates */
const valuesOn = (one, dates) => dates.flatMap((date) => one.days.get(date)?.value ?? []);

/** The last 4 weeks against the 4 before. @param {Series} one @param {string} middle @returns {Pattern|null} */
function change(one, middle) {
  const dates = [...one.days.keys()];
  const before = dates.filter((date) => date < middle);
  const after = dates.filter((date) => date >= middle);
  if (before.length < 14 || after.length < 14) return null;
  const [was, is] = [valuesOn(one, before), valuesOn(one, after)];
  const difference = mean(is) - mean(was);
  const strength = welch(is, was);
  if (strength < steady || Math.abs(difference) < one.measure.minDifference) return null;
  const { label } = one.measure;
  const facts = {
    what: `your average ${label}`,
    last_4_weeks: amount(one.measure, mean(is)),
    the_4_weeks_before: amount(one.measure, mean(was)),
    difference: compared(one.measure, difference),
  };
  return {
    kind: 'change',
    facts,
    plain: `Your average ${label} over the last 4 weeks was ${facts.last_4_weeks}, ${facts.difference} than the 4 weeks before.`,
    ...basisAndInputs([one], [dates]),
    strength,
  };
}

/** Each weekday against the other days. @param {Series} one @param {number} threshold */
function weekdayDifferences(one, threshold) {
  const dates = [...one.days.keys()];
  return weekdays.flatMap((name, index) => {
    const on = dates.filter((date) => weekdayOf(date) === index);
    const off = dates.filter((date) => weekdayOf(date) !== index);
    if (on.length < 6 || off.length < 24) return [];
    const [average, usual] = [mean(valuesOn(one, on)), mean(valuesOn(one, off))];
    const strength = welch(valuesOn(one, on), valuesOn(one, off));
    if (strength < threshold || Math.abs(average - usual) < one.measure.minDifference) return [];
    const when = one.measure.night ? `${name} nights` : `${name}s`;
    return [{ index, when, average, usual, difference: average - usual, strength, dates }];
  });
}
/** @param {Series} one @returns {Pattern[]} */
function weekday(one) {
  return weekdayDifferences(one, steadyWeekday).flatMap((found) => {
    const facts = {
      what: `your average ${one.measure.label}`,
      when: found.when,
      on_those: amount(one.measure, found.average),
      other_days: amount(one.measure, found.usual),
      difference: compared(one.measure, found.difference),
    };
    return [
      {
        kind: /** @type {const} */ ('weekday'),
        facts,
        plain: `On ${facts.when}, your average ${one.measure.label} was ${facts.on_those}, ${facts.difference} than on other ${one.measure.night ? 'nights' : 'days'}.`,
        ...basisAndInputs([one], [found.dates]),
        strength: found.strength,
      },
    ];
  });
}
/** The same weekday stands out the same way for both. @param {Series} one @param {Series} other @returns {Pattern[]} */
function together(one, other) {
  const theirs = weekdayDifferences(other, steadyTogether);
  return weekdayDifferences(one, steadyTogether).flatMap((found) => {
    const match = theirs.find(
      (their) => their.index === found.index && their.difference < 0 === found.difference < 0,
    );
    if (!match) return [];
    const facts = {
      what: `average ${one.measure.label}`,
      when: found.when,
      your_difference: compared(one.measure, found.difference),
      'difference_for_{{person:1}}': compared(one.measure, match.difference),
    };
    return [
      {
        kind: /** @type {const} */ ('together'),
        facts,
        plain: `You and {{person:1}} both differ on ${facts.when}: average ${one.measure.label} was ${facts.your_difference} for you and ${facts['difference_for_{{person:1}}']} for {{person:1}}.`,
        ...basisAndInputs([one, other], [found.dates, match.dates]),
        strength: Math.min(found.strength, match.strength),
      },
    ];
  });
}

/** Every pair split both ways. Two measures of the same day say the same thing either way round,
 * so only the stronger is kept. @param {readonly Series[]} mine */
function splits(mine) {
  return mine.flatMap((one, index) =>
    mine.slice(index + 1).flatMap((other) => {
      const ways = [split(one, other), split(other, one)].filter((way) => way !== null);
      if (ways.length < 2 || one.measure.night !== other.measure.night) return ways;
      const [a, b] = /** @type {[Pattern, Pattern]} */ (ways);
      return [b.strength > a.strength ? b : a];
    }),
  );
}

/**
 * Days with more of one thing against days with less: how was the other? A day is set against the
 * night that follows it, and a night against the day after it.
 * @param {Series} driver @param {Series} outcome @returns {Pattern|null}
 */
function split(driver, outcome) {
  const [by, of] = [driver.measure, outcome.measure];
  // Heart readings follow from the day; they aren't something a person does more or less of.
  if (by.group === of.group || by.group === 'heart') return null;
  const lag = by.night && !of.night ? 1 : 0;
  const dates = [...driver.days.keys()].filter((date) => outcome.days.has(shiftDate(date, lag)));
  const amounts = sorted(valuesOn(driver, dates), (a, b) => a - b);
  const half = amounts[Math.floor(amounts.length / 2)];
  if (half === undefined) return null;
  const high = dates.filter((date) => Number(driver.days.get(date)?.value) >= half);
  const low = dates.filter((date) => Number(driver.days.get(date)?.value) < half);
  if (high.length < 10 || low.length < 10) return null;
  const after = (/** @type {string[]} */ list) => list.map((date) => shiftDate(date, lag));
  const [more, less] = [valuesOn(outcome, after(high)), valuesOn(outcome, after(low))];
  const difference = mean(more) - mean(less);
  const strength = welch(more, less);
  if (strength < steady || Math.abs(difference) < of.minDifference) return null;
  const when = by.night
    ? `days after nights with at least ${amount(by, half)} of ${by.label}`
    : `${of.night ? 'nights after days' : 'days'} with at least ${amount(by, half)}${by.format === 'steps' ? '' : ` of ${by.label}`}`;
  const facts = {
    what: `your average ${of.label}`,
    when,
    on_those: amount(of, mean(more)),
    otherwise: amount(of, mean(less)),
    difference: compared(of, difference),
  };
  return {
    kind: 'days_split',
    facts,
    plain: `On ${when}, your average ${of.label} was ${facts.on_those}, ${facts.difference} than otherwise.`,
    ...basisAndInputs([driver, outcome], [dates, after(dates)]),
    strength,
  };
}

// ---------------------------------------------------------------- wording

/** Conditions, treatment, causes and orders: an insight describes a pattern and nothing more. */
export const refusedWords =
  /diagnos|disease|disorder|syndrome|depress|anxi|insomni|apn(?:o)?ea|arrhythm|fibrillat|hypertens|pregnan|medicat|medicine|\bdos(?:e|age)|\bcure|\btreat|\bcaus(?:e|es|ed|ing)\b|\bbecause\b|\bdue to\b|\bleads? to\b|\bdoctor|emergency|you (?:should|must|need to)/i;

/**
 * Why this wording can't be used for the pattern, or null if it can. Every number in the text
 * must be one of the pattern's own, written as given.
 * @param {string} text @param {Pattern} pattern
 */
export function wordingProblem(text, pattern) {
  if (!text.trim() || text.length > 300) return 'length';
  if (refusedWords.test(text)) return 'words';
  const people = pattern.inputs.length > 1;
  if (text.includes('{{person:1}}') !== people) return 'person';
  const rest = text.replaceAll('{{person:1}}', '');
  if (/[{}]/.test(rest)) return 'person';
  return hasOtherNumbers(rest, [...Object.values(pattern.facts), '4 weeks']) ? 'number' : null;
}

/** Whether the text has a number that isn't an amount in one of the facts, written as given.
 * A date counts whole: "9 December" doesn't allow "9 h".
 * @param {string} text @param {readonly string[]} facts */
export function hasOtherNumbers(text, facts) {
  const amounts = facts.flatMap(
    (fact) =>
      fact.match(
        /\d[\d,]*(?: h(?: \d+ min)?| min| steps| kcal| bpm| ms| weeks?| days?| nights?| (?:January|February|March|April|May|June|July|August|September|October|November|December))?/g,
      ) ?? [],
  );
  let rest = text;
  for (const written of sorted([...new Set(amounts)], (a, b) => b.length - a.length))
    rest = rest.replace(new RegExp(`(?<![\\d.,])${written}(?![\\d]|[.,]\\d)`, 'g'), '');
  return /\d/.test(rest);
}
