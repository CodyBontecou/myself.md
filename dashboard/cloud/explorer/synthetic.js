// The preview's own days (docs/cloud/explorer.md): made-up numbers for one made-up person, the
// same on every visit. A short cold at the end, a flu in February and running since April give the
// pages something to show. Nothing here comes from a real person.
import { datesBetween, weekdayOf } from '../../../core/explore.js';
import { shiftDate } from '../../../core/daily-names.js';
import { defaultPins } from '../../../core/explorer-metrics.js';
import { heartStep, stepsStep, timelineMinutes } from '../../../core/day-timeline.js';

const firstDay = '2025-03-01';

/** A repeatable random number source (mulberry32). @param {number} seed */
function random(seed) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    next,
    /** About normal: twelve uniform draws. @param {number} middle @param {number} spread */
    around: (middle, spread) =>
      middle + spread * (Array.from({ length: 12 }, next).reduce((a, b) => a + b, 0) - 6),
  };
}
/** @param {string} date @param {string} from @param {string} to @param {number} low @param {number} high */
function ramp(date, from, to, low, high) {
  const share = (Date.parse(date) - Date.parse(from)) / (Date.parse(to) - Date.parse(from));
  return low + (high - low) * Math.min(1, Math.max(0, share));
}

/** @param {string} today */
function madeUp(today) {
  const cold = datesBetween(shiftDate(today, -3), shiftDate(today, -1));
  const flu = datesBetween('2026-02-09', '2026-02-14');
  const gaps = new Set([
    ...datesBetween('2026-08-08', '2026-08-11'),
    '2025-06-14',
    '2025-11-02',
    '2026-01-21',
    '2026-03-19',
    '2026-06-02',
    '2026-10-28',
    shiftDate(today, -17),
  ]);
  const { next, around } = random(11);
  /** @type {Map<string, Array<{date:string, value:number}>>} */
  const metrics = new Map();
  for (const date of datesBetween(firstDay, shiftDate(today, -1))) {
    const weekday = weekdayOf(date);
    const sick = flu.includes(date) || cold.includes(date);
    const running = date >= '2026-04-06' && [0, 2, 4].includes(weekday) && next() < 0.85 && !sick;
    const exercise = Math.round(
      sick ? 1 + next() * 5 : running ? 34 + next() * 14 : Math.max(2, around(13, 5)),
    );
    const steps = Math.round(
      (around(6500, 800) + (weekday === 6 ? 6900 : 0) + exercise * 45) * (sick ? 0.42 : 1),
    );
    const sleep = around(418, 17) + (exercise >= 30 ? 32 : 0) - (cold[0] === date ? 25 : 0);
    const fit = ramp(date, '2026-04-06', '2026-08-01', 0, 1);
    const resting =
      around(60 - fit * 5, 1.2) + (flu.includes(date) ? 7 : cold.includes(date) ? 5.5 : 0);
    const variability =
      around(41 + fit * 10, 3.2) - (date >= shiftDate(today, -28) ? 6 : 0) - (sick ? 6 : 0);
    const day = {
      sleep_minutes: sleep,
      deep_sleep: sleep * around(0.145, 0.015),
      rem_sleep: sleep * around(0.225, 0.02),
      light_sleep: sleep * around(0.58, 0.02),
      wrist_temperature: around(35.6, 0.15) + (sick ? 0.7 : 0),
      resting_heart_rate: resting,
      hrv: variability,
      walking_heart_rate: resting + around(42, 2),
      respiratory_rate: around(14.4, 0.35) + (sick ? 1.6 : 0),
      blood_oxygen: around(97, 0.6),
      ...(weekday === 0 ? { cardio_fitness: around(36.5 + fit * 4.7, 0.3) } : {}),
      steps,
      exercise,
      active_energy: 260 + steps * 0.022 + exercise * 5 + around(0, 25),
      flights: Math.max(0, around(9, 3)),
      stand_hours: Math.min(15, Math.max(5, around(11, 1.4))),
      walking_speed: around(4.9 + fit * 0.2, 0.12),
      ...(next() < 0.45
        ? { weight: around(78.4 - fit * 2.5, 0.35), body_fat: around(23.6 - fit * 2.2, 0.4) }
        : {}),
      daylight: Math.max(
        4,
        around(55 + 30 * Math.sin(((Number(date.slice(5, 7)) - 4) / 6) * Math.PI), 14),
      ),
      ...(next() < 0.6 ? { mindful_minutes: Math.max(1, around(9, 2.5)) } : {}),
      ...(next() < 0.7
        ? { water: around(1850, 220), protein: around(88, 11), caffeine: around(190, 35) }
        : {}),
    };
    if (gaps.has(date)) continue;
    for (const [id, value] of Object.entries(day)) {
      const list = metrics.get(`health.${id}`) ?? [];
      list.push({ date, value: Math.round(value * 10) / 10 });
      metrics.set(`health.${id}`, list);
    }
  }
  return metrics;
}

/** One night's stages, in 5-minute steps, for a night of `minutes`. @param {number} minutes */
function nightOf(minutes) {
  /** @type {Array<import('../../../core/day-timeline.js').Stage>} */
  const cycle = [
    ...Array.from({ length: 4 }, () => /** @type {const} */ ('light')),
    ...Array.from({ length: 5 }, () => /** @type {const} */ ('deep')),
    ...Array.from({ length: 6 }, () => /** @type {const} */ ('light')),
    ...Array.from({ length: 4 }, () => /** @type {const} */ ('rem')),
    'awake',
  ];
  const length = Math.round(minutes / heartStep);
  return Array.from({ length }, (_, index) => cycle[index % cycle.length] ?? 'light');
}

/** @param {string} today @returns {import('./data.js').Reads} */
export function syntheticExplorer(today) {
  const metrics = madeUp(today);
  let notes = [
    { date: '2026-02-09', text: 'Flu. In bed most of the week.' },
    { date: '2026-04-06', text: 'Started running, three times a week.' },
    { date: '2026-08-08', text: 'Hiking trip, watch left at home.' },
    { date: '2026-10-05', text: 'First day at the new job.' },
    { date: shiftDate(today, -3), text: 'Sore throat.' },
  ].filter(({ date }) => date < today);
  let pins = [...defaultPins];
  return {
    daily: async ({ start, end, metrics: asked }) => ({
      metrics: [...metrics]
        .filter(([id]) => !asked || asked.includes(id))
        .map(([id, days]) => ({
          metric_id: id,
          days: days.filter(({ date }) => date >= start && date <= end),
        }))
        .filter(({ days }) => days.length),
      pending_days: 0,
      pins,
      first_date: firstDay,
      sent_by: ['iPhone 17 Pro'],
    }),
    day: async (date) => {
      /** @param {string} id */
      const on = (id) => metrics.get(id)?.find((day) => day.date === date)?.value;
      const empty = {
        date,
        timezone: 'America/New_York',
        starts_at: `${date}T11:00:00.000Z`,
        sleep: [],
        heart: Array.from({ length: timelineMinutes / heartStep }, () => null),
        steps: Array.from({ length: timelineMinutes / stepsStep }, () => null),
        workouts: [],
      };
      const total = on('health.steps');
      if (total === undefined) return empty;
      const { next, around } = random(Date.parse(date) / 86_400_000);
      const bed = 17 * 60 + Math.round(next() * 6) * heartStep;
      const stages = nightOf(on('health.sleep_minutes') ?? 420);
      const walk = { from: 8 * 60 + 10, to: 9 * 60 };
      const resting = on('health.resting_heart_rate') ?? 58;
      const heart = empty.heart.map((_, index) => {
        const minute = index * heartStep;
        // Off the wrist for a while, charging.
        if (minute >= 12 * 60 && minute < 12 * 60 + 40) return null;
        const stage = stages[(minute - bed) / heartStep];
        const level = stage
          ? { deep: 2, light: 5, rem: 9, awake: 18, asleep: 5 }[stage]
          : minute >= walk.from && minute < walk.to
            ? 46
            : 16 + 5 * Math.sin(index / 17);
        return Math.round(resting + level + around(0, 1.6));
      });
      const weights = empty.steps.map((_, index) => {
        const minute = index * stepsStep;
        if (minute < 60 || minute >= bed) return 0;
        return minute >= 8 * 60 && minute < 9 * 60 ? 9 : next() < 0.4 ? 0 : next();
      });
      const sum = weights.reduce((a, b) => a + b, 0);
      /** @type {Array<{stage:import('../../../core/day-timeline.js').Stage, from:number, to:number}>} */
      const sleep = [];
      for (const [index, stage] of stages.entries()) {
        const from = bed + index * heartStep;
        const last = sleep.at(-1);
        if (last?.stage === stage) last.to = from + heartStep;
        else sleep.push({ stage, from, to: from + heartStep });
      }
      return {
        ...empty,
        sleep,
        heart,
        steps: weights.map((weight) => (weight ? Math.round((total * weight) / sum) : null)),
        workouts: [
          { name: 'Walking', ...walk, distance_m: 4100, average_heart_rate: resting + 46 },
        ],
      };
    },
    notes: async () => notes,
    setNote: async (date, text) => {
      notes = [...notes.filter((note) => note.date !== date), ...(text ? [{ date, text }] : [])];
    },
    setPins: async (next) => {
      pins = next;
    },
  };
}
