/**
 * Sharing categories and sensitivity classes for every metric id the cloud stores.
 *
 * The owner index stores metric ids only. The Read API resolves each record's sensitivity here at
 * read time, so a change to this file applies to data that is already stored. A metric this file
 * cannot place is **unclassified** (`null`): under the contract it never comes along with "All",
 * only when the owner names it. When in doubt, leave a metric unclassified or sensitive, never
 * plain.
 *
 * Metric id grammars (Agent Data v1 and the myself.md Cloud ingest kinds):
 * - `healthmd.health_data#/<section>/...`: common daily values (RFC 6901 pointer)
 * - `healthmd.healthkit_records#metric:<selection id>`: Apple lossless records
 * - `healthmd.raw-snapshot#wire:<type>`, `healthmd.raw-changes#wire:<type>`: Android raw records
 * - `provider:<id>#...`: provider sidecars (for example WHOOP)
 * - `whereday.visits#visit`, `whereday.points#point`: Whereday places
 * - `screentime.md.device-day#<type>`: screen time
 */
import { androidRegistryCategories, appleRegistryCategories } from './metric-registry-data.js';

/** @typedef {import('./data-share.js').SensitiveClass} SensitiveClass */
/** @typedef {'activity'|'workouts'|'sleep'|'heart'|'body'|'nutrition'|'mindfulness'|'screen_time'|'places'|'cycle'|'mental_health'|'symptoms'|'clinical'|'medications'} ShareCategory */

/**
 * The categories people pick in "Some", in display order. A sensitive category stays off under
 * "All" until the owner turns its class on for one share.
 * @type {ReadonlyArray<{id:ShareCategory,label:string,sensitive:SensitiveClass|null}>}
 */
export const shareCategories = [
  { id: 'activity', label: 'Activity', sensitive: null },
  { id: 'workouts', label: 'Workouts', sensitive: null },
  { id: 'sleep', label: 'Sleep', sensitive: null },
  { id: 'heart', label: 'Heart', sensitive: null },
  { id: 'body', label: 'Body', sensitive: null },
  { id: 'nutrition', label: 'Nutrition', sensitive: null },
  { id: 'mindfulness', label: 'Mindfulness', sensitive: null },
  { id: 'screen_time', label: 'Screen time', sensitive: null },
  { id: 'places', label: 'Places', sensitive: 'location' },
  { id: 'cycle', label: 'Cycle', sensitive: 'reproductive_health' },
  { id: 'mental_health', label: 'Mental health', sensitive: 'mental_health' },
  { id: 'symptoms', label: 'Symptoms', sensitive: 'symptoms' },
  { id: 'clinical', label: 'Clinical records', sensitive: 'clinical' },
  { id: 'medications', label: 'Medications', sensitive: 'medications' },
];
const classOf = new Map(shareCategories.map((c) => [c.id, c.sensitive]));

/** Health.md registry category → sharing category. "Other" is decided per metric below.
 * @type {Readonly<Record<string, ShareCategory>>} */
const byRegistryCategory = {
  Activity: 'activity',
  Mobility: 'activity',
  Cycling: 'activity',
  Workouts: 'workouts',
  Sleep: 'sleep',
  Heart: 'heart',
  Vitals: 'heart',
  Respiratory: 'heart',
  Body: 'body',
  'Body Measurements': 'body',
  Hearing: 'body',
  Nutrition: 'nutrition',
  Vitamins: 'nutrition',
  Minerals: 'nutrition',
  Mindfulness: 'mindfulness',
  Reproductive: 'cycle',
  'Reproductive Health': 'cycle',
  Symptoms: 'symptoms',
  Medications: 'medications',
  'Clinical Records': 'clinical',
  'Clinical Documents': 'clinical',
  Vision: 'clinical',
};
/** Selection ids whose registry category is too broad. Same ids on Apple and Android.
 * @type {Readonly<Record<string, ShareCategory>>} */
const bySelection = {
  // Mood and mental-health assessments sit in "Mindfulness" in the registry.
  state_of_mind_entries: 'mental_health',
  daily_mood: 'mental_health',
  average_valence: 'mental_health',
  momentary_emotions: 'mental_health',
  gad7_assessments: 'mental_health',
  phq9_assessments: 'mental_health',
  // Results that describe a condition, not a measurement.
  audiograms: 'clinical',
  inhaler_usage: 'clinical',
  insulin_delivery: 'clinical',
  blood_alcohol: 'clinical',
  alcoholic_beverages: 'clinical',
  number_of_falls: 'symptoms',
  // Plain "Other" measurements.
  uv_exposure: 'body',
  time_in_daylight: 'body',
  toothbrushing: 'body',
  handwashing: 'body',
  water_temperature: 'body',
  underwater_depth: 'body',
  // A route is a place.
  workout_route: 'places',
  exercise_route: 'places',
};
/** First pointer segment of `healthmd.health_data` → sharing category.
 * @type {Readonly<Record<string, ShareCategory>>} */
const bySection = {
  activity: 'activity',
  mobility: 'activity',
  cyclingPerformance: 'activity',
  workouts: 'workouts',
  sleep: 'sleep',
  heart: 'heart',
  vitals: 'heart',
  body: 'body',
  hearing: 'body',
  nutrition: 'nutrition',
  vitamins: 'nutrition',
  minerals: 'nutrition',
  mindfulness: 'mindfulness',
  reproductiveHealth: 'cycle',
  reproductive_health: 'cycle',
  symptoms: 'symptoms',
  medications: 'medications',
};
/** Fields inside `mindfulness` that are mood or mental-health assessments. */
const mentalHealthField =
  /^(state_of_mind|mood|daily_mood|valence|average_valence|emotion|momentary_emotions|gad7|phq9)/;

/** @param {string} pointer RFC 6901 pointer after `#` @returns {string[]} */
function segments(pointer) {
  return pointer
    .split('/')
    .slice(1)
    .map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'));
}
/** @param {string} pointer @returns {ShareCategory|null} */
function healthDataCategory(pointer) {
  const [section, field = ''] = segments(pointer);
  const category = section === undefined ? undefined : bySection[section];
  if (!category) return null;
  if (category === 'mindfulness' && mentalHealthField.test(field)) return 'mental_health';
  if (category === 'workouts' && segments(pointer).some((s) => /route/i.test(s))) return 'places';
  return category;
}
/** @param {string} selection @param {Readonly<Record<string, string>>} table @returns {ShareCategory|null} */
function selectionCategory(selection, table) {
  const override = bySelection[selection];
  if (override) return override;
  const registry = table[selection];
  return (registry && byRegistryCategory[registry]) || null;
}

/**
 * The sharing category of one metric id, or `null` when it is unclassified.
 * @param {string} metricId
 * @returns {ShareCategory|null}
 */
export function metricCategory(metricId) {
  // Derived from screen time records (core/late-phone-use.js); visible exactly when they are.
  if (metricId === 'screentime.late_phone_minutes') return 'screen_time';
  const hash = metricId.indexOf('#');
  if (hash < 0) return null;
  const schema = metricId.slice(0, hash);
  const fragment = metricId.slice(hash + 1);
  if (schema === 'healthmd.health_data')
    return fragment.startsWith('/') ? healthDataCategory(fragment) : null;
  if (schema === 'healthmd.healthkit_records' && fragment.startsWith('metric:'))
    return selectionCategory(fragment.slice('metric:'.length), appleRegistryCategories);
  if (
    (schema === 'healthmd.raw-snapshot' || schema === 'healthmd.raw-changes') &&
    fragment.startsWith('wire:')
  )
    return selectionCategory(fragment.slice('wire:'.length), androidRegistryCategories);
  if (schema === 'whereday.visits' || schema === 'whereday.points') return 'places';
  if (schema === 'screentime.md.device-day') return 'screen_time';
  // Provider sidecars and anything else: unclassified until named here.
  return null;
}

/**
 * The contract's record sensitivity: the union of its metrics' classes, or `null` if any metric
 * is unclassified.
 * @param {readonly string[]} metricIds
 * @returns {ReadonlySet<SensitiveClass>|null}
 */
export function recordSensitivity(metricIds) {
  /** @type {Set<SensitiveClass>} */
  const classes = new Set();
  for (const id of metricIds) {
    const category = metricCategory(id);
    if (category === null) return null;
    const sensitive = classOf.get(category);
    if (sensitive) classes.add(sensitive);
  }
  return classes;
}
