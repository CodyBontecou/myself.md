// The health explorer's metric catalog (docs/cloud/explorer.md): every daily number Health.md
// writes, named once for the pages and for assistants. A metric lists the fields it can come from,
// best first, each with what turns it into the shown unit. A list, not "every number in the file":
// the same value is often there in two units, and a number nobody named can't be labelled.
import { dailyName } from './daily-names.js';

/** `duration` is minutes, shown as "7 h 05 min"; every other unit is shown as written.
 * @typedef {{
 *   id:string, name:string, group:string, unit:string, decimals:number, night:boolean,
 *   sources: ReadonlyArray<{metric:string, scale:number}>, skipWhen?:string,
 * }} ExplorerMetric */

const root = 'healthmd.health_data#';

/** Field paths; `path*0.001` scales. @param {string} fields */
const sourcesOf = (fields) =>
  fields.split(' ').map((field) => {
    const [path, scale] = field.split('*');
    return { metric: `${root}/${path}`, scale: scale ? Number(scale) : 1 };
  });

/** @param {string} id @param {string} name @param {string} group @param {string} unit
 * @param {number} decimals @param {string} fields @param {Partial<ExplorerMetric>} [more]
 * @returns {ExplorerMetric} */
const metric = (id, name, group, unit, decimals, fields, more = {}) => ({
  id: `health.${id}`,
  name,
  group,
  unit,
  decimals,
  night: false,
  sources: sourcesOf(fields),
  ...more,
});

const minutes = String(1 / 60);
/** @param {string} id @param {string} name @param {string} fields */
const night = (id, name, fields) =>
  metric(id, name, 'Sleep', 'duration', 0, fields, { night: true });

/** Metrics that differ only in their field: `field:Name`. @param {string} group @param {string} section
 * @param {(field:string)=>string} unit @param {string} list */
const simple = (group, section, unit, list) =>
  list.split(', ').map((entry) => {
    const [field = '', name = ''] = entry.split(':');
    return metric(field.toLowerCase(), name, group, unit(field), 0, `${section}/${field}`);
  });
/** The unit a field name ends in (`iron_mg`). @param {string} field */
const suffixUnit = (field) => (field.endsWith('_ug') ? 'µg' : 'mg');

/** @type {ReadonlyArray<ExplorerMetric>} */
export const explorerMetrics = [
  {
    ...night('sleep_minutes', 'Sleep', 'sleep/totalDuration'),
    // The same definition as the daily name the other pages use (daily-names.js).
    sources: dailyName('health.sleep_minutes')?.sources ?? [],
  },
  night('deep_sleep', 'Deep sleep', `sleep/deepSleep*${minutes}`),
  night('rem_sleep', 'REM sleep', `sleep/remSleep*${minutes}`),
  night('light_sleep', 'Light sleep', `sleep/coreSleep*${minutes} sleep/lightSleep*${minutes}`),
  night('awake_time', 'Awake in the night', `sleep/awakeTime*${minutes}`),
  night('time_in_bed', 'Time in bed', `sleep/inBedTime*${minutes}`),
  metric('wrist_temperature', 'Wrist temperature', 'Sleep', '°C', 1, 'vitals/wristTemperature'),
  metric(
    'skin_temperature_change',
    'Skin temperature change',
    'Sleep',
    '°C',
    1,
    'vitals/skinTemperatureDelta',
  ),

  metric('resting_heart_rate', 'Resting heart rate', 'Heart', 'bpm', 0, 'heart/restingHeartRate'),
  metric('hrv', 'Heart rate variability', 'Heart', 'ms', 0, 'heart/hrv'),
  metric('average_heart_rate', 'Average heart rate', 'Heart', 'bpm', 0, 'heart/averageHeartRate'),
  metric('lowest_heart_rate', 'Lowest heart rate', 'Heart', 'bpm', 0, 'heart/heartRateMin'),
  metric('highest_heart_rate', 'Highest heart rate', 'Heart', 'bpm', 0, 'heart/heartRateMax'),
  metric(
    'walking_heart_rate',
    'Walking heart rate',
    'Heart',
    'bpm',
    0,
    'heart/walkingHeartRateAverage',
  ),
  metric(
    'heart_rate_recovery',
    'Heart rate recovery',
    'Heart',
    'bpm',
    0,
    'heart/heartRateRecovery',
  ),
  metric(
    'afib_history',
    'Time in atrial fibrillation',
    'Heart',
    '%',
    1,
    'heart/atrialFibrillationBurdenPercent',
  ),
  // A day without a new estimate repeats an old one: those days are left out.
  metric('cardio_fitness', 'Cardio fitness', 'Heart', 'VO₂ max', 1, 'activity/vo2Max', {
    skipWhen: `${root}/activity/vo2MaxCarriedForward`,
  }),
  metric(
    'respiratory_rate',
    'Respiratory rate',
    'Heart',
    'breaths/min',
    1,
    'vitals/respiratoryRateAvg vitals/respiratoryRate',
  ),
  metric(
    'blood_oxygen',
    'Blood oxygen',
    'Heart',
    '%',
    0,
    'vitals/bloodOxygenPercent vitals/bloodOxygenAvg*100 vitals/bloodOxygen*100',
  ),
  metric(
    'blood_pressure_systolic',
    'Blood pressure, systolic',
    'Heart',
    'mmHg',
    0,
    'vitals/bloodPressureSystolicAvg vitals/bloodPressureSystolic',
  ),
  metric(
    'blood_pressure_diastolic',
    'Blood pressure, diastolic',
    'Heart',
    'mmHg',
    0,
    'vitals/bloodPressureDiastolicAvg vitals/bloodPressureDiastolic',
  ),

  {
    ...metric('steps', 'Steps', 'Activity', 'steps', 0, 'activity/steps'),
    sources: dailyName('health.steps')?.sources ?? [],
  },
  metric('exercise', 'Exercise', 'Activity', 'duration', 0, 'activity/exerciseMinutes'),
  metric('active_energy', 'Active energy', 'Activity', 'kcal', 0, 'activity/activeCalories'),
  metric('resting_energy', 'Resting energy', 'Activity', 'kcal', 0, 'activity/basalEnergyBurned'),
  metric('total_energy', 'Total energy', 'Activity', 'kcal', 0, 'activity/totalCalories'),
  metric('move_time', 'Move time', 'Activity', 'duration', 0, 'activity/moveMinutes'),
  metric('stand_hours', 'Stand hours', 'Activity', 'hours', 0, 'activity/standHours'),
  metric('stand_time', 'Stand time', 'Activity', 'duration', 0, 'activity/standTimeMinutes'),
  metric('flights', 'Flights climbed', 'Activity', 'flights', 0, 'activity/flightsClimbed'),
  metric(
    'walking_distance',
    'Walking and running distance',
    'Activity',
    'km',
    1,
    'activity/walkingRunningDistance*0.001',
  ),
  metric(
    'cycling_distance',
    'Cycling distance',
    'Activity',
    'km',
    1,
    'activity/cyclingDistance*0.001',
  ),
  metric('swimming_distance', 'Swimming distance', 'Activity', 'm', 0, 'activity/swimmingDistance'),
  metric(
    'swimming_strokes',
    'Swimming strokes',
    'Activity',
    'strokes',
    0,
    'activity/swimmingStrokes',
  ),
  metric('wheelchair_pushes', 'Wheelchair pushes', 'Activity', 'pushes', 0, 'activity/pushCount'),
  metric(
    'wheelchair_distance',
    'Wheelchair distance',
    'Activity',
    'km',
    1,
    'activity/wheelchairDistance*0.001',
  ),
  metric(
    'snow_distance',
    'Downhill snow sports distance',
    'Activity',
    'km',
    1,
    'activity/downhillSnowSportsDistance*0.001',
  ),
  metric('elevation', 'Elevation gained', 'Activity', 'm', 0, 'activity/elevationGained'),

  metric('walking_speed', 'Walking speed', 'Movement', 'km/h', 1, 'mobility/walkingSpeed*3.6'),
  metric('step_length', 'Step length', 'Movement', 'cm', 0, 'mobility/walkingStepLength*100'),
  metric(
    'double_support',
    'Time on both feet',
    'Movement',
    '%',
    1,
    'mobility/walkingDoubleSupportPercentage*100',
  ),
  metric(
    'walking_asymmetry',
    'Walking asymmetry',
    'Movement',
    '%',
    1,
    'mobility/walkingAsymmetryPercentage*100',
  ),
  metric(
    'walking_steadiness',
    'Walking steadiness',
    'Movement',
    '%',
    0,
    'mobility/walkingSteadinessPercent',
  ),
  metric('stair_up', 'Stair speed, up', 'Movement', 'm/s', 2, 'mobility/stairAscentSpeed'),
  metric('stair_down', 'Stair speed, down', 'Movement', 'm/s', 2, 'mobility/stairDescentSpeed'),
  metric(
    'six_minute_walk',
    'Six-minute walk',
    'Movement',
    'm',
    0,
    'mobility/sixMinuteWalkDistance',
  ),
  metric('running_speed', 'Running speed', 'Movement', 'km/h', 1, 'mobility/runningSpeed*3.6'),
  metric('running_power', 'Running power', 'Movement', 'W', 0, 'mobility/runningPowerW'),
  metric('running_stride', 'Running stride', 'Movement', 'm', 2, 'mobility/runningStrideLengthM'),
  metric(
    'running_ground_contact',
    'Running ground contact',
    'Movement',
    'ms',
    0,
    'mobility/runningGroundContactMs',
  ),
  metric(
    'running_bounce',
    'Running vertical movement',
    'Movement',
    'cm',
    1,
    'mobility/runningVerticalOscillationCm',
  ),
  metric(
    'cycling_cadence',
    'Cycling cadence',
    'Movement',
    'rpm',
    0,
    'cyclingPerformance/cycling_cadence_rpm',
  ),
  metric(
    'cycling_power',
    'Cycling power',
    'Movement',
    'W',
    0,
    'cyclingPerformance/cycling_power_w',
  ),
  metric(
    'cycling_speed',
    'Cycling speed',
    'Movement',
    'km/h',
    1,
    'cyclingPerformance/cycling_speed*3.6',
  ),

  metric('weight', 'Weight', 'Body', 'kg', 1, 'body/weight'),
  metric('bmi', 'Body mass index', 'Body', '', 1, 'body/bmi'),
  metric('body_fat', 'Body fat', 'Body', '%', 1, 'body/bodyFatPercent'),
  metric('lean_mass', 'Lean body mass', 'Body', 'kg', 1, 'body/leanBodyMass'),
  metric('body_water', 'Body water', 'Body', 'kg', 1, 'body/bodyWaterMass'),
  metric('bone_mass', 'Bone mass', 'Body', 'kg', 1, 'body/boneMass'),
  metric('waist', 'Waist', 'Body', 'cm', 0, 'body/waistCircumference'),
  metric(
    'body_temperature',
    'Body temperature',
    'Body',
    '°C',
    1,
    'vitals/bodyTemperatureAvg vitals/bodyTemperature',
  ),
  metric(
    'basal_temperature',
    'Basal body temperature',
    'Body',
    '°C',
    2,
    'vitals/basalBodyTemperature',
  ),
  metric(
    'blood_glucose',
    'Blood glucose',
    'Body',
    'mg/dL',
    0,
    'vitals/bloodGlucoseAvg vitals/bloodGlucose',
  ),
  metric('insulin', 'Insulin', 'Body', 'IU', 1, 'other/insulin_delivery_iu'),
  metric('inhaler', 'Inhaler use', 'Body', 'uses', 0, 'vitals/inhalerUsage'),
  metric('fev1', 'Forced expiratory volume', 'Body', 'L', 2, 'vitals/fev1L'),
  metric('fvc', 'Forced vital capacity', 'Body', 'L', 2, 'vitals/forcedVitalCapacityL'),
  metric('peak_flow', 'Peak expiratory flow', 'Body', 'L/min', 0, 'vitals/peakExpiratoryFlow'),
  metric('falls', 'Falls', 'Body', 'falls', 0, 'other/number_of_falls'),

  metric(
    'headphone_level',
    'Headphone level',
    'Surroundings',
    'dB',
    0,
    'hearing/headphoneAudioLevel',
  ),
  metric(
    'sound_level',
    'Sound around you',
    'Surroundings',
    'dB',
    0,
    'hearing/environmentalSoundLevel',
  ),
  metric(
    'daylight',
    'Time in daylight',
    'Surroundings',
    'duration',
    0,
    'other/time_in_daylight_min',
  ),
  metric('uv', 'UV exposure', 'Surroundings', '', 0, 'other/uv_exposure'),
  metric('handwashing', 'Handwashing', 'Surroundings', 'times', 0, 'other/handwashing'),
  metric('toothbrushing', 'Toothbrushing', 'Surroundings', 'times', 0, 'other/toothbrushing'),

  metric('mindful_minutes', 'Mindful minutes', 'Mind', 'duration', 0, 'mindfulness/mindfulMinutes'),
  metric('mood', 'Average mood', 'Mind', '%', 0, 'mindfulness/averageValencePercent'),

  metric('water', 'Water', 'Nutrition', 'L', 1, 'nutrition/water'),
  metric('caffeine', 'Caffeine', 'Nutrition', 'mg', 0, 'nutrition/caffeine'),
  metric('alcohol', 'Alcoholic drinks', 'Nutrition', 'drinks', 0, 'other/alcoholic_beverages'),
  metric('food_energy', 'Food energy', 'Nutrition', 'kcal', 0, 'nutrition/dietaryEnergy'),
  ...simple(
    'Nutrition',
    'nutrition',
    (field) => (field === 'sodium' || field === 'cholesterol' ? 'mg' : 'g'),
    'protein:Protein, carbohydrates:Carbohydrates, fat:Fat, saturatedFat:Saturated fat, monounsaturatedFat:Monounsaturated fat, polyunsaturatedFat:Polyunsaturated fat, fiber:Fiber, sugar:Sugar, sodium:Sodium, cholesterol:Cholesterol',
  ),
  ...simple(
    'Vitamins and minerals',
    'minerals',
    suffixUnit,
    'calcium_mg:Calcium, chloride_mg:Chloride, chromium_ug:Chromium, copper_mg:Copper, iodine_ug:Iodine, iron_mg:Iron, magnesium_mg:Magnesium, manganese_mg:Manganese, molybdenum_ug:Molybdenum, phosphorus_mg:Phosphorus, potassium_mg:Potassium, selenium_ug:Selenium, zinc_mg:Zinc',
  ),
  ...simple(
    'Vitamins and minerals',
    'vitamins',
    suffixUnit,
    'biotin_ug:Biotin, folate_ug:Folate, niacin_mg:Niacin, pantothenic_acid_mg:Pantothenic acid, riboflavin_mg:Riboflavin, thiamin_mg:Thiamin, vitamin_a_ug:Vitamin A, vitamin_b6_mg:Vitamin B6, vitamin_b12_ug:Vitamin B12, vitamin_c_mg:Vitamin C, vitamin_d_ug:Vitamin D, vitamin_e_mg:Vitamin E, vitamin_k_ug:Vitamin K',
  ),
  // How often a symptom was logged that day.
  ...'abdominal_cramps acne appetite_changes bladder_incontinence bloating body_ache breast_pain chest_pain chills constipation coughing diarrhea dizziness dry_skin fainting fatigue fever hair_loss headache heartburn hot_flashes loss_of_smell loss_of_taste lower_back_pain memory_lapse mood_changes nausea night_sweats pelvic_pain rapid_heartbeat runny_nose shortness_of_breath sinus_congestion skipped_heartbeat sleep_changes sore_throat vaginal_dryness vomiting wheezing'
    .split(' ')
    .map((name) =>
      metric(
        `symptom_${name}`,
        `${name.charAt(0).toUpperCase()}${name.slice(1).replaceAll('_', ' ')}`,
        'Symptoms',
        'times',
        0,
        `symptoms/symptom_${name}`,
      ),
    ),
];

const byId = new Map(explorerMetrics.map((item) => [item.id, item]));
/** @param {string} id @returns {ExplorerMetric|null} */
export const explorerMetric = (id) => byId.get(id) ?? null;

/** What Me shows until the person changes it. */
export const defaultPins = [
  'health.sleep_minutes',
  'health.steps',
  'health.resting_heart_rate',
  'health.hrv',
];

// ---------------------------------------------------------------- how a value reads

/** 432 → "7 h 12 min". @param {number} value */
function duration(value) {
  const whole = Math.round(value);
  return whole >= 60
    ? `${Math.floor(whole / 60)} h ${String(whole % 60).padStart(2, '0')} min`
    : `${whole} min`;
}
/** The number as shown, for comparing what a reader can see. @param {ExplorerMetric} item @param {number} value */
export const shownNumber = (item, value) => Number(value.toFixed(item.decimals));
/** The number without its unit. @param {ExplorerMetric} item @param {number} value */
function bare(item, value) {
  return item.unit === 'duration'
    ? duration(value)
    : shownNumber(item, value).toLocaleString('en', {
        minimumFractionDigits: item.decimals,
        maximumFractionDigits: item.decimals,
      });
}
const singular = /** @type {Record<string,string>} */ ({
  steps: 'step',
  hours: 'hour',
  flights: 'flight',
  drinks: 'drink',
  times: 'time',
  uses: 'use',
  falls: 'fall',
});
/** "7 h 12 min", "8,940 steps", "97%". @param {ExplorerMetric} item @param {number} value */
export function formatMetric(item, value) {
  const text = bare(item, value);
  if (item.unit === 'duration' || item.unit === '') return text;
  if (item.unit === '%') return `${text}%`;
  return `${text} ${text === '1' ? (singular[item.unit] ?? item.unit) : item.unit}`;
}
/** "53 to 57". @param {ExplorerMetric} item @param {readonly [number, number]} range */
export const formatRange = (item, [low, high]) => `${bare(item, low)} to ${bare(item, high)}`;
