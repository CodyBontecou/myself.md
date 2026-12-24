// "Ask your data" (docs/cloud/agents.md): what can be asked about, the numbers for an answer, and
// the check on how a model words them. Code works out every number; a model only chooses what to
// look at and writes the sentences.
import { sorted } from './collections.js';
import {
  amount,
  hasOtherNumbers,
  healthMetrics,
  measures,
  ownMetricIds,
  refusedWords,
  screenMetricIds,
} from './insight-patterns.js';
import { shiftDate } from './daily-names.js';

/** @typedef {import('./insight-patterns.js').Series} Series */
/** `who` is `you` or `{{person:n}}`. `daily` holds the latest days only.
 * @typedef {{who:string, what:string, period:string, average:string, highest:string, lowest:string,
 *   with_data:string, daily:string[], plain:string}} Fact */

export const maxAskDays = 56;
const dailyShown = 14;

/** What a question can be about. */
export const askTopics = Object.values(measures).map(({ key, label }) => ({ id: key, label }));

/** The metrics to read for these topics. @param {readonly string[]} topics */
export function metricsFor(topics) {
  const health = Object.entries(healthMetrics)
    .filter(([, [key]]) => topics.includes(key))
    .map(([metric]) => metric);
  return {
    shared: health,
    own: topics.includes('away')
      ? [...health, ...ownMetricIds.filter((metric) => !(metric in healthMetrics))]
      : health,
    screen: topics.includes('screen') ? [...screenMetricIds] : [],
  };
}

const dayName = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});

/** One series over the last `days` days, or null without data. The records it used are the ones
 * the answer cites. @param {Series} series @param {string} who @param {string} end @param {number} days
 * @returns {{fact:Fact, records:string[], count:number}|null} */
export function factOf({ measure, days: all }, who, end, days) {
  const start = shiftDate(end, 1 - days);
  const found = sorted(
    [...all].filter(([date]) => date >= start && date <= end),
    ([a], [b]) => (a < b ? -1 : 1),
  );
  const first = found[0];
  if (!first) return null;
  const on = (/** @type {string} */ date) =>
    `${measure.night ? 'the night of ' : ''}${dayName.format(new Date(`${date}T00:00:00Z`))}`;
  let [high, low] = [first, first];
  let sum = 0;
  for (const day of found) {
    if (day[1].value > high[1].value) high = day;
    if (day[1].value < low[1].value) low = day;
    sum += day[1].value;
  }
  const unit = measure.night ? 'night' : 'day';
  const whose = who === 'you' ? 'Your' : `${who}’s`;
  const fact = {
    who,
    what: measure.label,
    period: days === 1 ? `the last ${unit}` : `the last ${days} ${unit}s`,
    average: amount(measure, sum / found.length),
    highest: `${amount(measure, high[1].value)} on ${on(high[0])}`,
    lowest: `${amount(measure, low[1].value)} on ${on(low[0])}`,
    with_data: `${found.length} ${unit}${found.length === 1 ? '' : 's'}`,
    daily: found
      .slice(-dailyShown)
      .map(([date, { value }]) => `${on(date)}: ${amount(measure, value)}`),
  };
  const range = found.length > 1 ? ` The most was ${fact.highest}, the least ${fact.lowest}.` : '';
  return {
    fact: {
      ...fact,
      plain: `${whose} average ${measure.label} over ${fact.period} was ${fact.average} (${fact.with_data} with data).${range}`,
    },
    records: [...new Set(found.flatMap(([, { records }]) => records))],
    count: found.length,
  };
}

/** Whether a model's answer may be shown: short, only numbers it was given, only the people it was
 * told about, nothing medical. @param {readonly string[]} texts @param {readonly Fact[]} facts */
export function answerAllowed(texts, facts) {
  const text = texts.join('\n');
  if (!text.trim() || text.length > 2500 || refusedWords.test(text)) return false;
  const known = new Set(facts.map(({ who }) => who));
  const rest = text.replaceAll(/\{\{person:\d+\}\}/g, (token) => (known.has(token) ? '' : '{'));
  return (
    !/[{}]/.test(rest) &&
    !hasOtherNumbers(
      rest,
      facts.flatMap((fact) => Object.values(fact).flat()),
    )
  );
}

/** Signs that need a person, not an app: answered with fixed words, before anything is read. */
const urgent =
  /chest pain|can(?:no|['’]?)t breathe|trouble breathing|short(?:ness)? of breath|suicid|kill myself|end my life|(?:hurt|harm)(?:ing)? myself|overdos|passed out|fainted|(?:having|had) a (?:stroke|heart attack|seizure)/i;
/** @param {string} question */
export const isUrgent = (question) => urgent.test(question);
