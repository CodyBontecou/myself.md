// What one daily number is measured in, by metric id (docs/cloud/sharing-api.md, series). Records
// hold bare numbers, so the metric id is the only thing that says it. It depends on nothing a
// person stored: the same answer whether or not the viewer may read any of it.

/** @typedef {'s'|'min'|'h'|'count'|'kcal'|'bpm'|'ms'} DailyUnit */

/** Health.md's daily JSON, and the one number myself.md derives. @type {Record<string, DailyUnit>} */
const units = {
  'healthmd.health_data#/sleep/totalDuration': 's',
  'healthmd.health_data#/sleep/total_hours': 'h',
  'healthmd.health_data#/sleep/deepSleep': 's',
  'healthmd.health_data#/sleep/remSleep': 's',
  'healthmd.health_data#/activity/steps': 'count',
  'healthmd.health_data#/activity/activeCalories': 'kcal',
  'healthmd.health_data#/activity/exerciseMinutes': 'min',
  'healthmd.health_data#/heart/restingHeartRate': 'bpm',
  'healthmd.health_data#/heart/hrv': 'ms',
  'screentime.late_phone_minutes': 'min',
};

/** The unit of a metric's daily number, or null when we don't know it: say so, don't guess.
 * @param {string} metric @returns {DailyUnit|null} */
export const dailyUnit = (metric) => (Object.hasOwn(units, metric) ? units[metric] : null) ?? null;
