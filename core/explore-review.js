// Weekly, monthly and yearly reviews (docs/cloud/explorer.md): averages, a comparison with the
// period before, days to remember and the person's notes, computed from their own daily numbers and
// written out as Markdown. The page and the assistant tool share it. No AI.
import { sorted } from './collections.js';
import { shiftDate } from './daily-names.js';
import { datesBetween, mean, monthDay, plainText, valuesOn, weekdayOf } from './explore.js';
import { explorerMetric, formatMetric, shownNumber } from './explorer-metrics.js';

/** @typedef {import('./explore.js').History} History */
/** @typedef {import('./explore.js').Rich} Rich */
/** @typedef {import('./explorer-metrics.js').ExplorerMetric} ExplorerMetric */
/** @typedef {{date:string, text:string}} Note */
/** @typedef {{id:string, kind:'week'|'month'|'year', title:string, short:string, start:string, end:string, before:{start:string, end:string, short:string}}} Period */

/** @param {string} id */
function known(id) {
  const metric = explorerMetric(id);
  if (!metric) throw new Error(`Unknown metric ${id}.`);
  return metric;
}
const sleep = known('health.sleep_minutes');
const steps = known('health.steps');
const exercise = known('health.exercise');
const resting = known('health.resting_heart_rate');
const hrv = known('health.hrv');
/** The table's metrics, and the four that are charted. */
const compared = [
  sleep,
  known('health.deep_sleep'),
  steps,
  exercise,
  resting,
  hrv,
  known('health.cardio_fitness'),
  known('health.weight'),
];
export const chartedMetrics = [sleep, steps, resting, hrv];
/** The metrics a review reads. */
export const reviewMetrics = compared.map(({ id }) => id);
/** Minutes that count as a day with exercise. */
const exerciseDay = 30;

// ---------------------------------------------------------------- periods

/** @param {string} date @param {Intl.DateTimeFormatOptions} options */
const words = (date, options) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
/** The Monday of a date's week. @param {string} date */
const mondayOf = (date) => shiftDate(date, -((weekdayOf(date) + 6) % 7));
/** `2026-W51` for a Monday: the ISO week its Thursday is in. @param {string} monday */
function weekId(monday) {
  const thursday = shiftDate(monday, 3);
  const year = thursday.slice(0, 4);
  const first = mondayOf(`${year}-01-04`);
  const week = Math.round((Date.parse(monday) - Date.parse(first)) / (7 * 86_400_000)) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}
/** @param {string} month `YYYY-MM` @param {number} by */
function shiftMonth(month, by) {
  const [year = 0, number = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7);
}
/** @param {string} month */
const monthRange = (month) => ({
  start: `${month}-01`,
  end: shiftDate(`${shiftMonth(month, 1)}-01`, -1),
  short: words(`${month}-01`, { month: 'long' }),
});

/** The week a date is in, as a period id. @param {string} date */
export const weekOf = (date) => weekId(mondayOf(date));

/** A period by its id: `2026-W51`, `2026-12` or `2026`. Null for anything else.
 * @param {string} id @returns {Period|null} */
export function periodOf(id) {
  const week = /^(\d{4})-W(\d{2})$/.exec(id);
  if (week) {
    const start = shiftDate(mondayOf(`${week[1]}-01-04`), (Number(week[2]) - 1) * 7);
    if (weekId(start) !== id) return null;
    const title = `Week of ${words(start, { month: 'long', day: 'numeric' })}`;
    return {
      id,
      kind: 'week',
      title,
      short: 'This week',
      start,
      end: shiftDate(start, 6),
      before: { start: shiftDate(start, -7), end: shiftDate(start, -1), short: 'The week before' },
    };
  }
  if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(id)) {
    return {
      id,
      kind: 'month',
      title: words(`${id}-01`, { month: 'long', year: 'numeric' }),
      ...monthRange(id),
      before: monthRange(shiftMonth(id, -1)),
    };
  }
  if (/^20\d{2}$/.test(id)) {
    const last = String(Number(id) - 1);
    return {
      id,
      kind: 'year',
      title: `Your ${id}`,
      short: id,
      start: `${id}-01-01`,
      end: `${id}-12-31`,
      before: { start: `${last}-01-01`, end: `${last}-12-31`, short: last },
    };
  }
  return null;
}

/** The periods to choose from, newest first: 8 weeks, 12 months and every year since `first`.
 * @param {string} today @param {string} first the first day with data
 * @returns {{weeks:Period[], months:Period[], years:Period[]}} */
export function periodsUntil(today, first) {
  /** @param {string[]} ids */
  const list = (ids) =>
    ids.flatMap((id) => {
      const period = periodOf(id);
      return period && period.end >= first && period.start < today ? [period] : [];
    });
  const monday = mondayOf(shiftDate(today, -1));
  const month = shiftDate(today, -1).slice(0, 7);
  const year = Number(month.slice(0, 4));
  return {
    weeks: list(Array.from({ length: 8 }, (_, index) => weekId(shiftDate(monday, -7 * index)))),
    months: list(Array.from({ length: 12 }, (_, index) => shiftMonth(month, -index))),
    years: list(
      Array.from({ length: Math.max(1, year - Number(first.slice(0, 4)) + 1) }, (_, index) =>
        String(year - index),
      ),
    ),
  };
}
/** The last month that is over: what Reviews opens with. @param {string} today */
export const latestReview = (today) => shiftMonth(today.slice(0, 7), -1);

// ---------------------------------------------------------------- the review

/** @typedef {{metric:ExplorerMetric, now:number|null, before:number|null, change:string}} Row */
/** @typedef {{label:string, value:string, start:string, end:string}} Remembered */
/** @typedef {{name:string, start:string, sleep:number|null, steps:number|null, resting:number|null, exerciseDays:number|null}} MonthRow */
/**
 * @typedef {{period:Period, ongoing:boolean, lede:Rich, rows:Row[], remember:Remembered[],
 *   notes:Note[], months:MonthRow[], daysWithData:number, days:number}} Review
 */

/** @param {ExplorerMetric} metric @param {number|null} now @param {number|null} before */
function changeText(metric, now, before) {
  if (now === null || before === null) return '';
  const difference = shownNumber(metric, now) - shownNumber(metric, before);
  if (difference === 0) return 'Same';
  return `${difference > 0 ? 'Up' : 'Down'} ${formatMetric(metric, Math.abs(difference))}`;
}
/** The date with the largest (or smallest) value. @param {History} history @param {ExplorerMetric} metric @param {readonly string[]} dates @param {1|-1} way */
function extreme(history, metric, dates, way) {
  /** @type {{date:string, value:number}|null} */
  let best = null;
  for (const date of dates) {
    const value = history.get(metric.id)?.get(date);
    if (value === undefined) continue;
    if (best === null || (value - best.value) * way > 0) best = { date, value };
  }
  return best;
}
/** The 7 days in a row with the lowest (or highest) average, at least 5 of them with data.
 * @param {History} history @param {ExplorerMetric} metric @param {readonly string[]} dates @param {1|-1} way */
export function extremeWeek(history, metric, dates, way) {
  /** @type {{start:string, end:string, value:number}|null} */
  let best = null;
  for (let index = 6; index < dates.length; index += 1) {
    const week = dates.slice(index - 6, index + 1);
    const values = valuesOn(history.get(metric.id), week);
    if (values.length < 5) continue;
    const value = mean(values);
    if (best === null || (value - best.value) * way > 0)
      best = { start: week[0] ?? '', end: week[6] ?? '', value };
  }
  return best;
}
/** @param {History} history @param {readonly string[]} dates */
const exerciseDays = (history, dates) => {
  const values = valuesOn(history.get(exercise.id), dates);
  return values.length ? values.filter((value) => value >= exerciseDay).length : null;
};

/**
 * @param {History} history the metrics in `reviewMetrics`, from the start of the period before
 * @param {readonly Note[]} notes @param {Period} period @param {string} today
 * @returns {Review}
 */
export function reviewOf(history, notes, period, today) {
  const ongoing = period.end >= today;
  const end = ongoing ? shiftDate(today, -1) : period.end;
  const dates = datesBetween(period.start, end);
  const before = datesBetween(period.before.start, period.before.end);
  /** @param {ExplorerMetric} metric @param {readonly string[]} on */
  const average = (metric, on) => {
    const values = valuesOn(history.get(metric.id), on);
    return values.length ? mean(values) : null;
  };
  const rows = compared.flatMap((metric) => {
    const now = average(metric, dates);
    const past = average(metric, before);
    return now === null
      ? []
      : [{ metric, now, before: past, change: changeText(metric, now, past) }];
  });
  const active = exerciseDays(history, dates);
  const year = period.kind === 'year';

  /** @type {Remembered[]} */
  const remember = [];
  /** @param {string} label @param {ExplorerMetric} metric @param {1|-1} way */
  const day = (label, metric, way) => {
    const found = extreme(history, metric, dates, way);
    if (found)
      remember.push({
        label,
        value: formatMetric(metric, found.value),
        start: found.date,
        end: found.date,
      });
  };
  day('Longest night', sleep, 1);
  if (!year) day('Shortest night', sleep, -1);
  day(year ? 'Most steps in a day' : 'Most steps', steps, 1);
  if (year) {
    const calm = extremeWeek(history, resting, dates, -1);
    if (calm)
      remember.push({
        label: 'Lowest resting heart rate week',
        value: `${calm.value.toFixed(1)} bpm`,
        start: calm.start,
        end: calm.end,
      });
  }

  const months = year
    ? Array.from({ length: 12 }, (_, index) => `${period.id}-${String(index + 1).padStart(2, '0')}`)
        .filter((month) => `${month}-01` <= end)
        .map((month) => {
          const range = monthRange(month);
          const on = datesBetween(range.start, range.end < end ? range.end : end);
          return {
            name: range.short,
            start: range.start,
            sleep: average(sleep, on),
            steps: average(steps, on),
            resting: average(resting, on),
            exerciseDays: exerciseDays(history, on),
          };
        })
    : [];

  return {
    period,
    ongoing,
    lede: year ? yearLede(history, dates, active, months) : ledeOf(rows, active),
    rows,
    remember,
    notes: sorted(
      notes.filter(({ date }) => date >= period.start && date <= period.end),
      (a, b) => (a.date < b.date ? -1 : 1),
    ),
    months,
    daysWithData: dates.filter((date) => [...history.values()].some((days) => days.has(date)))
      .length,
    days: dates.length,
  };
}

/** @param {number} count */
const dayCount = (count) => `${count} ${count === 1 ? 'day' : 'days'}`;
/** @param {Row[]} rows @param {number|null} active @returns {Rich} */
function ledeOf(rows, active) {
  const slept = rows.find(({ metric }) => metric === sleep)?.now ?? null;
  const walked = rows.find(({ metric }) => metric === steps)?.now ?? null;
  /** @type {Rich} */
  const out = [];
  if (slept !== null) out.push('You slept ', { mark: formatMetric(sleep, slept) }, ' a night');
  if (walked !== null)
    out.push(
      slept === null ? 'You walked ' : ' and walked ',
      { mark: formatMetric(steps, walked) },
      ' a day',
    );
  if (out.length) out.push('.');
  if (active !== null)
    out.push(
      `${out.length ? ' ' : ''}You exercised for 30 minutes or more on ${dayCount(active)}.`,
    );
  return out.length ? out : ['No sleep, steps or exercise arrived for these days.'];
}
/** @param {History} history @param {readonly string[]} dates @param {number|null} active @param {MonthRow[]} months @returns {Rich} */
function yearLede(history, dates, active, months) {
  const total = valuesOn(history.get(steps.id), dates).reduce((sum, value) => sum + value, 0);
  /** @type {Rich} */
  const out = [];
  if (total)
    out.push('You walked ', {
      mark: total >= 1e6 ? `${(total / 1e6).toFixed(1)} million steps` : formatMetric(steps, total),
    });
  if (active !== null)
    out.push(total ? ' and exercised' : 'You exercised', ' for 30 minutes or more on ', {
      mark: dayCount(active),
    });
  if (out.length) out.push('.');
  const measured = months.filter((month) => month.resting !== null);
  const first = measured[0];
  const last = measured.at(-1);
  if (first?.resting && last?.resting && first !== last)
    out.push(
      ` Your resting heart rate averaged ${formatMetric(resting, first.resting)} in ${first.name} and ${formatMetric(resting, last.resting)} in ${last.name}.`,
    );
  return out.length ? out : ['No steps, exercise or resting heart rate arrived this year.'];
}

// ---------------------------------------------------------------- Markdown

/** A table cell or a line of a note: no pipes or line breaks that would end it. @param {string} text */
const cell = (text) =>
  text
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll(/\s*\n\s*/g, ' ');
/** @param {readonly string[]} head @param {readonly (readonly string[])[]} rows */
export const markdownTable = (head, rows) =>
  [head, head.map(() => '---'), ...rows]
    .map((row) => `| ${row.map(cell).join(' | ')} |`)
    .join('\n');
/** "Dec 24", or "Dec 1 to Dec 7". @param {Remembered} entry */
export const rememberedDays = ({ start, end }) =>
  start === end ? monthDay(start) : `${monthDay(start)} to ${monthDay(end)}`;
/** @param {ExplorerMetric} metric @param {number|null} value */
export const valueOr = (metric, value) =>
  value === null ? 'No data' : formatMetric(metric, value);

/** @param {Review} review */
export function reviewMarkdown({ period, ongoing, lede, rows, remember, notes, months }) {
  const parts = [`# ${period.title}${ongoing ? ' so far' : ''}`, plainText(lede)];
  if (months.length)
    parts.push(
      '## Month by month',
      markdownTable(
        ['Month', 'Sleep', 'Steps a day', 'Resting heart rate', 'Days with 30 min exercise'],
        months.map((month) => [
          month.name,
          valueOr(sleep, month.sleep),
          month.steps === null
            ? 'No data'
            : formatMetric(steps, month.steps).replace(/ steps?$/, ''),
          valueOr(resting, month.resting),
          month.exerciseDays === null ? 'No data' : String(month.exerciseDays),
        ]),
      ),
    );
  if (rows.length)
    parts.push(
      `## Compared with ${period.kind === 'week' ? 'the week before' : period.before.short}`,
      markdownTable(
        ['Metric', period.short, period.before.short, 'Change'],
        rows.map(({ metric, now, before, change }) => [
          metric.name,
          valueOr(metric, now),
          valueOr(metric, before),
          change,
        ]),
      ),
    );
  if (remember.length)
    parts.push(
      period.kind === 'year' ? '## Records' : '## Days to remember',
      remember
        .map((entry) => `- ${entry.label}: ${entry.value}, ${rememberedDays(entry)}`)
        .join('\n'),
    );
  if (notes.length)
    parts.push(
      '## Notes',
      notes
        .map(({ date, text }) => `- ${monthDay(date)}: ${text.replaceAll(/\s*\n\s*/g, ' ')}`)
        .join('\n'),
    );
  return `${parts.join('\n\n')}\n`;
}

/** One day as Markdown. @param {string} title @param {ReadonlyArray<import('./explore.js').Reading>} readings @param {string|null} note @param {(reading:import('./explore.js').Reading)=>[string,string]} describe the usual range and the comparison, in words */
export const dayMarkdown = (title, readings, note, describe) =>
  `${[
    `# ${title}`,
    ...(note ? [note] : []),
    markdownTable(
      ['Metric', 'Value', 'Your usual', 'Compared'],
      readings.map((reading) => [
        reading.metric.name,
        formatMetric(reading.metric, reading.value),
        ...describe(reading),
      ]),
    ),
  ].join('\n\n')}\n`;
