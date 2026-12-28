// One day and the night after it (docs/cloud/explorer.md): sleep stages, heart rate and steps on one
// clock from 6 am to 9 am, what was outside usual, the day's note and every number.
import { useEffect, useMemo, useState } from 'react';
import { shiftDate } from '../../../core/daily-names.js';
import { daySentences, outside, placeText, readingsOn } from '../../../core/explore.js';
import { formatMetric } from '../../../core/explorer-metrics.js';
import { dayMarkdown } from '../../../core/explore-review.js';
import { heartStep, stepsStep, timelineMinutes } from '../../../core/day-timeline.js';
import { CloudLink, PageHeader, Panel, formatMinutes, longDay, navigate } from '../ui.js';
import { messageOf, recent, useDaily, useShared } from './data.js';
import {
  NoteBox,
  NoteLines,
  RichText,
  StillReading,
  Table,
  Waiting,
  compared,
  dayPath,
  dayWords,
  metricPath,
  saveFile,
  useTitle,
} from './parts.js';

/** @typedef {import('../../../core/day-timeline.js').DayTimeline} DayTimeline */
/** @typedef {import('../../../core/day-timeline.js').Stage} Stage */

const validDay = /^\d{4}-\d{2}-\d{2}$/;

/** @param {import('./parts.js').PageProps} props */
export function DayPage({ explorer }) {
  const { today } = explorer;
  const asked = new URLSearchParams(location.search).get('date') ?? '';
  const date =
    validDay.test(asked) && !Number.isNaN(Date.parse(asked)) && asked <= today
      ? asked
      : shiftDate(today, -1);
  return <Day key={date} explorer={explorer} date={date} />;
}

/** @param {{explorer:import('./data.js').Explorer, date:string}} props */
function Day({ explorer, date }) {
  const { today } = explorer;
  const shared = recent(explorer);
  const start = shiftDate(date, -91);
  // A recent day is in the read every page shares; an older one, or today, needs its own.
  const inShared = start >= shared.start && date <= shared.end;
  const { daily, history, pending, error } = useDaily(
    explorer,
    inShared ? shared : { start, end: date },
  );
  const { notes } = useShared(explorer);
  const title =
    longDay(date) + (date.slice(0, 4) === today.slice(0, 4) ? '' : `, ${date.slice(0, 4)}`);
  useTitle(title);
  const readings = useMemo(() => readingsOn(history, date), [history, date]);
  const out = outside(readings);
  const note = notes.find((item) => item.date === date)?.text ?? null;
  const near = notes.filter((item) => item.date < date && item.date >= shiftDate(date, -3));
  return (
    <>
      <PageHeader
        title={title}
        description={
          readings.length ? (
            <RichText text={daySentences(history, date, dayWords(date, today))} />
          ) : daily ? (
            'No data for this day.'
          ) : (
            'The day and the night after it.'
          )
        }
        action={<DayPicker date={date} today={today} />}
      />
      <StillReading days={pending} />
      <Timeline explorer={explorer} date={date} />
      {!daily ? (
        <Waiting error={error} />
      ) : (
        readings.length > 0 && (
          <Panel id="outside" title="Outside your usual">
            {out.length ? (
              <ul className="cl-notes">
                {out.map((reading) => (
                  <li key={reading.metric.id}>
                    <span>
                      <b>{reading.metric.name}</b> {formatMetric(reading.metric, reading.value)},{' '}
                      {placeText(reading)}.
                    </span>
                    <CloudLink href={metricPath(reading.metric.id)}>
                      Open<span className="sr-only"> {reading.metric.name}</span>
                    </CloudLink>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0">
                {readings.some(({ usual }) => usual)
                  ? 'Nothing. Every number was in your usual range.'
                  : 'There aren’t enough days before this one to know your usual yet.'}
              </p>
            )}
          </Panel>
        )
      )}
      <Panel id="day-notes" title="Notes">
        {near.length > 0 && <NoteLines notes={near} />}
        <NoteBox
          explorer={explorer}
          date={date}
          label={note ? 'Your note' : 'Add a note'}
          placeholder="What happened on this day?"
        />
      </Panel>
      {readings.length > 0 && (
        <Panel
          id="everything"
          title="Everything from this day"
          action={
            <span className="hx-tools">
              <button
                type="button"
                className="cl-btn"
                onClick={() => saveFile(`${date}.md`, dayMarkdown(title, readings, note, compared))}
              >
                Save as Markdown
              </button>
            </span>
          }
        >
          <Table
            head={['Metric', 'Value', 'Your usual', 'Compared']}
            rows={readings.map((reading) => {
              const [usual, place] = compared(reading);
              return {
                key: reading.metric.id,
                cells: [
                  <CloudLink key="name" href={metricPath(reading.metric.id)}>
                    {reading.metric.name}
                  </CloudLink>,
                  formatMetric(reading.metric, reading.value),
                  usual,
                  place === 'In range' ? place : <b key="place">{place}</b>,
                ],
              };
            })}
          />
        </Panel>
      )}
    </>
  );
}

/** @param {{date:string, today:string}} props */
const DayPicker = ({ date, today }) => (
  <div className="hx-tools">
    <button type="button" className="cl-btn" onClick={() => navigate(dayPath(shiftDate(date, -1)))}>
      Day before
    </button>
    <button
      type="button"
      className="cl-btn"
      disabled={date >= today}
      onClick={() => navigate(dayPath(shiftDate(date, 1)))}
    >
      Next day
    </button>
    <GoTo date={date} today={today} />
    <CloudLink href="/dashboard/days">All days</CloudLink>
  </div>
);
/** Opens the day once it is a whole date: typing a year passes through dates like 0002.
 * @param {{date:string, today:string}} props */
export const GoTo = ({ date, today }) => (
  <label>
    Go to
    <input
      type="date"
      className="cl-field"
      defaultValue={date}
      max={today}
      min="2000-01-01"
      onChange={({ target }) => {
        if (target.value && target.validity.valid) navigate(dayPath(target.value));
      }}
    />
  </label>
);

// ---------------------------------------------------------------- hour by hour

/** @type {ReadonlyArray<[Stage, string]>} */
const lanes = [
  ['awake', 'Awake'],
  ['rem', 'REM'],
  ['light', 'Light'],
  ['deep', 'Deep'],
];
/** Sleep whose stage the phone didn't say sits on the light lane, named as it is.
 * @type {Record<Stage, [number, string]>} */
const stageRow = {
  awake: [0, 'Awake'],
  rem: [1, 'REM sleep'],
  light: [2, 'Light sleep'],
  asleep: [2, 'Asleep'],
  deep: [3, 'Deep sleep'],
};
const hours = [
  [0, '6 am'],
  [6, 'noon'],
  [12, '6 pm'],
  [18, 'midnight'],
  [24, '6 am'],
];
/** @param {number} minute counted from 6 am */
const share = (minute) => (minute / timelineMinutes) * 100;
/** "2:30 pm" for minutes counted from 6 am, on the clock the day started with. @param {number} minute */
function clock(minute) {
  const total = (6 * 60 + minute) % 1440;
  const hour = Math.floor(total / 60);
  return `${hour % 12 || 12}:${String(total % 60).padStart(2, '0')} ${hour < 12 ? 'am' : 'pm'}`;
}

/** @param {{explorer:import('./data.js').Explorer, date:string}} props */
function Timeline({ explorer, date }) {
  const [day, setDay] = useState(/** @type {DayTimeline|null} */ (null));
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    explorer.reads
      .day(date)
      .then((value) => {
        if (active) setDay(value);
        return undefined;
      })
      .catch((/** @type {unknown} */ reason) => {
        // 404: an account before its first upload.
        if (active && /** @type {{status?:number}} */ (reason)?.status !== 404)
          setError(messageOf(reason));
      });
    return () => {
      active = false;
    };
  }, [explorer, date]);
  if (error)
    return (
      <p role="alert" className="cl-problem">
        {error}
      </p>
    );
  if (!day) return <p role="status">Reading the hours of this day…</p>;
  const known = {
    sleep: day.sleep.length > 0,
    heart: day.heart.some((value) => value !== null),
    steps: day.steps.some((value) => value !== null),
  };
  if (!known.sleep && !known.heart && !known.steps)
    return (
      <p className="m-0">
        Your phone sent no hours for this day. A detailed export in the app adds sleep stages, heart
        rate and steps through the day.
      </p>
    );
  return <Hours day={day} known={known} />;
}

/** @param {{day:DayTimeline, known:{sleep:boolean, heart:boolean, steps:boolean}}} props */
function Hours({ day, known }) {
  const count = timelineMinutes / heartStep;
  const [at, setAt] = useState(Math.round((8.5 * 60) / heartStep));
  const minute = at * heartStep;
  const stage = day.sleep.find(({ from, to }) => minute >= from && minute < to)?.stage;
  const beats = day.heart[at] ?? null;
  const steps = day.steps[Math.floor(minute / stepsStep)] ?? null;
  const total = day.steps.reduce((sum, value) => (sum ?? 0) + (value ?? 0), 0) ?? 0;
  const asleep = day.sleep.filter((item) => item.stage !== 'awake');
  const said = {
    sleep: stage ? stageRow[stage][1] : 'Not asleep',
    heart: beats === null ? 'no data' : `${beats} bpm`,
    steps: steps === null ? 'no steps' : `${steps.toLocaleString('en')} in this half hour`,
  };
  const spoken = [
    ...(known.sleep ? [`sleep: ${said.sleep}`] : []),
    ...(known.heart ? [`heart rate ${said.heart}`] : []),
    ...(known.steps ? [`steps: ${said.steps}`] : []),
  ].join(', ');
  return (
    <section aria-label="Hour by hour" className="flex flex-col gap-4">
      <div
        className="hx-day"
        onPointerMove={(event) => {
          const area = event.currentTarget.getBoundingClientRect();
          const index = Math.floor(((event.clientX - area.left) / area.width) * count);
          setAt(Math.max(0, Math.min(count - 1, index)));
        }}
      >
        <p className="hx-readout">
          <b>At {clock(minute)}</b>
        </p>
        {known.sleep && (
          <Lane
            title="Sleep"
            said={said.sleep}
            height={132}
            at={minute}
            label={`Sleep from ${clock(asleep[0]?.from ?? 0)} to ${clock(asleep.at(-1)?.to ?? 0)}: ${lanes
              .flatMap(([id, name]) => {
                const minutes = day.sleep
                  .filter((item) => item.stage === id)
                  .reduce((sum, { from, to }) => sum + to - from, 0);
                return minutes ? [`${name} ${formatMinutes(minutes)}`] : [];
              })
              .join(', ')}.`}
          >
            {lanes.map(([id, name], index) => (
              <span key={id} className="hx-grid" style={{ top: `${index * 25 + 12.5}%` }}>
                <span>{name}</span>
              </span>
            ))}
            {day.sleep.map(({ stage: kind, from, to }) => (
              <span
                key={`${kind}${from}`}
                className={`hx-stage hx-stage-${kind}`}
                style={{
                  left: `${share(from)}%`,
                  width: `${share(to - from)}%`,
                  top: `${stageRow[kind][0] * 25 + 4}%`,
                }}
              />
            ))}
          </Lane>
        )}
        {known.heart && <Heart day={day} said={said.heart} at={minute} />}
        {known.steps && (
          <Lane
            title="Steps"
            said={said.steps}
            height={100}
            at={minute}
            base
            label={`Steps by half hour, ${Math.round(total).toLocaleString('en')} in all until 9 am the next morning.`}
          >
            {day.steps.map(
              (value, index) =>
                value !== null &&
                value > 0 && (
                  <span
                    key={`from ${index * stepsStep}`}
                    className="hx-steps-bar"
                    style={{
                      left: `${share((index + 0.12) * stepsStep)}%`,
                      width: `${share(0.76 * stepsStep)}%`,
                      height: `${(value / Math.max(...day.steps.map((item) => item ?? 0))) * 100}%`,
                    }}
                  />
                ),
            )}
          </Lane>
        )}
        <div aria-hidden="true" className="hx-hours">
          {hours.map(([hour, name]) => (
            <span key={hour} style={{ left: `${share(Number(hour) * 60)}%` }}>
              {name}
            </span>
          ))}
        </div>
        <input
          type="range"
          className="hx-slider"
          aria-label="Move through the day"
          aria-valuetext={`${clock(minute)}: ${spoken}`}
          min={0}
          max={count - 1}
          value={at}
          onChange={(event) => setAt(Number(event.target.value))}
        />
      </div>
      <p className="cl-small m-0">
        Move along the charts, or drag the slider. Gaps in the heart rate line are time without
        data. A day ends with the night that follows it.
      </p>
      {day.workouts.length > 0 && (
        <ul className="cl-notes">
          {day.workouts.map((workout) => (
            <li key={`${workout.name}${workout.from}`}>
              <span>
                <b>{workout.name}</b> at {clock(Math.round(workout.from))},{' '}
                {formatMinutes(workout.to - workout.from)}
                {workout.distance_m !== null && `, ${(workout.distance_m / 1000).toFixed(1)} km`}
                {workout.average_heart_rate !== null &&
                  `, ${Math.round(workout.average_heart_rate)} bpm on average`}
                .
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One chart of the day, on the shared clock.
 * @param {{title:string, said:string, height:number, at:number, label:string, base?:boolean, children:import('react').ReactNode}} props */
const Lane = ({ title, said, height, at, label, base = false, children }) => (
  <div className="hx-lane">
    <p>
      <b>{title}</b>
      {said}
    </p>
    <div
      role="img"
      aria-label={label}
      className={`hx-plot ${base ? 'hx-base' : ''}`}
      style={{ height }}
    >
      {Array.from({ length: 9 }, (_, index) => (
        <span
          key={index}
          className={`hx-hour ${index === 6 ? 'hx-midnight' : ''}`}
          style={{ left: `${share(index * 180)}%` }}
        />
      ))}
      {children}
      <span className="hx-cursor" style={{ left: `${share(at + heartStep / 2)}%` }} />
    </div>
  </div>
);

/** @param {{day:DayTimeline, said:string, at:number}} props */
function Heart({ day, said, at }) {
  const known = day.heart.flatMap((value) => value ?? []);
  const low = Math.floor((Math.min(...known) - 3) / 10) * 10;
  const high = Math.ceil((Math.max(...known) + 3) / 10) * 10;
  const step = high - low > 100 ? 40 : 20;
  /** @param {number} value */
  const y = (value) => 100 - ((value - low) / (high - low)) * 100;
  let path = '';
  let drawing = false;
  for (const [index, value] of day.heart.entries()) {
    if (value === null) {
      drawing = false;
      continue;
    }
    const point = `${share((index + 0.5) * heartStep).toFixed(2)} ${y(value).toFixed(2)}`;
    path += drawing ? `L${point}` : `M${point}L${point}`;
    drawing = true;
  }
  const ticks = [];
  for (let tick = Math.ceil(low / step) * step; tick <= high; tick += step) ticks.push(tick);
  return (
    <Lane
      title="Heart rate"
      said={said}
      height={190}
      at={at}
      label={`Heart rate through the day and the night after, from ${Math.min(...known)} to ${Math.max(...known)} bpm.`}
    >
      {ticks.map((tick) => (
        <span key={tick} className="hx-grid" style={{ top: `${y(tick)}%` }}>
          <span>{tick}</span>
        </span>
      ))}
      <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
        <path d={path} className="hx-line" />
      </svg>
      {day.workouts.map(({ name, from, to }) => (
        <span
          key={`${name}${from}`}
          className="hx-workout"
          style={share(from) > 50 ? { right: `${100 - share(from)}%` } : { left: `${share(to)}%` }}
        >
          {name}, {formatMinutes(to - from)}
        </span>
      ))}
    </Lane>
  );
}
