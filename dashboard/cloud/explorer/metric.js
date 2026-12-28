// One metric over time (docs/cloud/explorer.md): a large chart to move along, its averages and
// weeks, weekdays, the notes on it and every value.
import { useMemo, useState } from 'react';
import { reversed } from '../../../core/collections.js';
import { shiftDate } from '../../../core/daily-names.js';
import {
  chartDays,
  datesBetween,
  inSentence,
  latestDate,
  mean,
  monthDay,
  placeText,
  readingOn,
  streak,
  valuesOn,
  weekdayOf,
} from '../../../core/explore.js';
import { explorerMetric, formatMetric, shownNumber } from '../../../core/explorer-metrics.js';
import { extremeWeek, weekOf } from '../../../core/explore-review.js';
import { CloudLink, PageHeader, Panel, listed, longDay } from '../ui.js';
import { ChartKey, DayChart, Dot, scaleFor } from './charts.js';
import { messageOf, useDaily, useShared } from './data.js';
import {
  NoteBox,
  NoteLines,
  StillReading,
  Table,
  Waiting,
  compared,
  dayWords,
  reviewPath,
  saveFile,
  tableFile,
  useTitle,
} from './parts.js';

/** @typedef {import('../../../core/explorer-metrics.js').ExplorerMetric} ExplorerMetric */
/** @typedef {import('./data.js').Explorer} Explorer */
/** @typedef {import('../../../core/explore.js').History} History */

/** The longest history one read may ask for (worker/cloud/explorer-store.js). */
const longest = 3600;

/** @param {import('./parts.js').PageProps} props */
export function MetricPage({ explorer }) {
  const metric = explorerMetric(new URLSearchParams(location.search).get('id') ?? '');
  useTitle(metric?.name ?? 'Metrics');
  return metric ? (
    <Metric key={metric.id} explorer={explorer} metric={metric} />
  ) : (
    <PageHeader
      title="No such metric"
      description="This link names a metric Health.md doesn’t have."
      action={<CloudLink href="/dashboard/metrics">All metrics</CloudLink>}
    />
  );
}

/** @param {{explorer:Explorer, metric:ExplorerMetric}} props */
function Metric({ explorer, metric }) {
  const { today } = explorer;
  const yesterday = shiftDate(today, -1);
  const { daily, history, pending, error } = useDaily(explorer, {
    start: shiftDate(today, -longest),
    end: yesterday,
    metrics: [metric.id],
  });
  const { pins, savePins } = useShared(explorer);
  const [problem, setProblem] = useState('');
  const days = history.get(metric.id);
  const date = latestDate(days, yesterday);
  const reading = date ? readingOn(history, metric, date) : null;
  const row = reading && reading.place !== 'in' ? streak(history, reading) : 0;
  const words = date ? dayWords(date, today) : null;
  const pinned = pins.includes(metric.id);
  return (
    <>
      <p className="hx-crumb">
        <CloudLink href="/dashboard/metrics">Metrics</CloudLink> / {metric.group}
      </p>
      <PageHeader
        title={metric.name}
        description={
          reading && words ? (
            <>
              {metric.night ? words.night : words.day} it was{' '}
              <mark>{formatMetric(metric, reading.value)}</mark>, {placeText(reading)}.
              {row > 1 && ` That is ${row} days in a row.`}
            </>
          ) : daily ? (
            'Nothing has arrived for this metric.'
          ) : (
            'Your own days, one by one.'
          )
        }
        action={
          <div className="hx-tools">
            <button
              type="button"
              className="cl-btn"
              aria-pressed={pinned}
              onClick={() => {
                setProblem('');
                savePins(
                  pinned ? pins.filter((id) => id !== metric.id) : [...pins, metric.id],
                ).catch((/** @type {unknown} */ reason) => setProblem(messageOf(reason)));
              }}
            >
              {pinned ? 'Pinned to Me' : 'Pin to Me'}
            </button>
          </div>
        }
      />
      {problem && (
        <p role="alert" className="cl-problem">
          {problem}
        </p>
      )}
      <StillReading days={pending} />
      {!daily ? (
        <Waiting error={error} />
      ) : days && date ? (
        <Numbers
          explorer={explorer}
          metric={metric}
          history={history}
          days={days}
          sentBy={daily.sent_by}
        />
      ) : null}
    </>
  );
}

/** @param {{explorer:Explorer, metric:ExplorerMetric, history:History, days:import('../../../core/explore.js').Days, sentBy:readonly string[]}} props */
function Numbers({ explorer, metric, history, days, sentBy }) {
  const { today } = explorer;
  const { notes } = useShared(explorer);
  const yesterday = shiftDate(today, -1);
  const newYear = `${yesterday.slice(0, 4)}-01-01`;
  const first = [...days.keys()].reduce((a, b) => (a < b ? a : b));
  const ranges = [
    { id: '30', label: '30 days', start: shiftDate(today, -30) },
    { id: '90', label: '3 months', start: shiftDate(today, -90) },
    { id: 'year', label: 'This year', start: newYear },
    ...(first < newYear ? [{ id: 'all', label: 'All', start: first }] : []),
  ];
  const [range, setRange] = useState('90');
  const start = ranges.find(({ id }) => id === range)?.start ?? newYear;
  const chart = useMemo(
    () => chartDays(metric, days, start, yesterday),
    [metric, days, start, yesterday],
  );
  const [moved, setMoved] = useState(/** @type {number|null} */ (null));
  const at = Math.min(moved ?? chart.length - 1, chart.length - 1);
  const picked = chart[at];
  const [rows, setRows] = useState(14);
  const visible = notes.filter(({ date }) => date >= start && date <= yesterday);
  if (!picked) return null;
  const said =
    picked.value === null
      ? 'No data'
      : `${formatMetric(metric, picked.value)}, ${placeText({ ...picked, metric, value: picked.value, distance: 0 })}`;
  const table = reversed(chart);
  /** @param {import('../../../core/explore.js').ChartDay} day @returns {[string, string, string]} */
  const cells = (day) => [
    day.value === null ? 'No data' : formatMetric(metric, day.value),
    ...compared({ ...day, metric }),
  ];
  const head = ['Day', metric.name, 'Your usual', 'Compared'];
  const file = `${metric.id.replace('health.', '').replaceAll('_', '-')}-${chart[0]?.date}-to-${yesterday}`;
  return (
    <>
      <section aria-label={`${metric.name} day by day`} className="flex flex-col gap-4">
        <div className="hx-tools">
          {ranges.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className="cl-btn"
              aria-pressed={range === id}
              onClick={() => {
                setRange(id);
                setMoved(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="hx-readout" aria-live="polite">
          <b>{longDay(picked.date)}:</b> {said}
        </p>
        <div className="hx-with-notes">
          <DayChart
            metric={metric}
            days={chart}
            height={340}
            noteDates={visible.map(({ date }) => date)}
            at={at}
            onMove={setMoved}
          >
            <input
              type="range"
              className="hx-slider"
              aria-label="Move through the days"
              aria-valuetext={`${longDay(picked.date)}: ${said}`}
              min={0}
              max={chart.length - 1}
              value={at}
              onChange={(event) => setMoved(Number(event.target.value))}
            />
          </DayChart>
        </div>
        <ChartKey notes={visible.length > 0} />
      </section>
      <InNumbers
        metric={metric}
        history={history}
        first={first > newYear ? first : newYear}
        yesterday={yesterday}
        sentBy={sentBy}
      />
      <Weekdays metric={metric} days={days} yesterday={yesterday} />
      <Panel id="chart-notes" title="Your notes on this chart">
        {visible.length ? (
          <NoteLines notes={visible} year={range === 'all'} />
        ) : (
          <p className="m-0">You wrote nothing in these days.</p>
        )}
        <NoteBox
          key={picked.date}
          explorer={explorer}
          date={picked.date}
          label={`A note for ${monthDay(picked.date)}, the day picked in the chart`}
          placeholder="Something that may explain a change"
        />
      </Panel>
      <Panel
        id="values"
        title="Every value"
        action={
          <span className="hx-tools">
            <button
              type="button"
              className="cl-btn"
              onClick={() =>
                saveFile(
                  `${file}.md`,
                  tableFile(
                    metric.name,
                    head,
                    table.map((day) => [day.date, ...cells(day)]),
                  ),
                )
              }
            >
              Save as Markdown
            </button>
            <button
              type="button"
              className="cl-btn"
              onClick={() =>
                saveFile(
                  `${file}.csv`,
                  [
                    `date,value_${metric.unit === 'duration' ? 'minutes' : metric.unit.replaceAll(/[^a-zA-Z0-9%µ/]+/g, '_') || 'number'},usual_low,usual_high,compared`,
                    ...chart.map(({ date, value, usual, place }) =>
                      [
                        date,
                        value === null ? '' : shownNumber(metric, value),
                        usual ? shownNumber(metric, usual[0]) : '',
                        usual ? shownNumber(metric, usual[1]) : '',
                        place ?? '',
                      ].join(','),
                    ),
                    '',
                  ].join('\n'),
                )
              }
            >
              Save as CSV
            </button>
          </span>
        }
      >
        <Table
          head={head}
          rows={table.slice(0, rows).map((day) => {
            const [value, usual, place] = cells(day);
            return {
              key: day.date,
              cells: [
                longDay(day.date),
                value,
                usual,
                place === 'In range' ? place : <b key="place">{place}</b>,
              ],
            };
          })}
        />
        {rows < table.length && (
          <div className="hx-tools">
            <button type="button" className="cl-btn" onClick={() => setRows(rows + 30)}>
              Show more days
            </button>
          </div>
        )}
      </Panel>
      <p className="cl-small m-0">
        Usual range: 8 of every 10 of your days in the 90 days before. It describes your own days.
        It isn’t medical advice.
      </p>
    </>
  );
}

/** @param {{metric:ExplorerMetric, history:History, first:string, yesterday:string, sentBy:readonly string[]}} props */
function InNumbers({ metric, history, first, yesterday, sentBy }) {
  const facts = useMemo(() => {
    const days = history.get(metric.id);
    const year = datesBetween(first, yesterday);
    return {
      now: valuesOn(days, datesBetween(shiftDate(yesterday, -29), yesterday)),
      before: valuesOn(days, datesBetween(shiftDate(yesterday, -59), shiftDate(yesterday, -30))),
      low: extremeWeek(history, metric, year, -1),
      high: extremeWeek(history, metric, year, 1),
      missing: year.filter((date) => !days?.has(date)).length,
    };
  }, [metric, history, first, yesterday]);
  const { now, before, low, high, missing } = facts;
  const weeks = /** @type {const} */ ([
    ['Lowest week', low],
    ['Highest week', high],
  ]);
  return (
    <Panel id="numbers" title="In numbers">
      <ul className="cl-notes">
        {now.length > 0 && (
          <li>
            <span>
              <b>{formatMetric(metric, mean(now))}</b> on average in the last 30 days
              {before.length > 0 && `, ${formatMetric(metric, mean(before))} in the 30 days before`}
              .
            </span>
          </li>
        )}
        {low?.start !== high?.start &&
          weeks.map(
            ([name, week]) =>
              week && (
                <li key={name}>
                  <span>
                    <b>{name} this year:</b> {formatMetric(metric, week.value)} on average,{' '}
                    {monthDay(week.start)} to {monthDay(week.end)}.
                  </span>
                  <CloudLink href={reviewPath(weekOf(shiftDate(week.start, 3)))}>
                    Open the week<span className="sr-only">, {name.toLowerCase()}</span>
                  </CloudLink>
                </li>
              ),
          )}
        {missing > 0 && (
          <li>
            <span>
              <b>
                {missing} {missing === 1 ? 'day' : 'days'} without data
              </b>{' '}
              this year. They are left out of every average.
            </span>
          </li>
        )}
        {sentBy.length > 0 && (
          <li>
            <span>
              <b>Sent by</b> {listed([...sentBy])}.
            </span>
          </li>
        )}
      </ul>
    </Panel>
  );
}

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** @param {{metric:ExplorerMetric, days:import('../../../core/explore.js').Days, yesterday:string}} props */
function Weekdays({ metric, days, yesterday }) {
  const dates = datesBetween(shiftDate(yesterday, -89), yesterday);
  const averages = weekdays.map((name, index) => {
    const values = valuesOn(
      days,
      dates.filter((date) => (weekdayOf(date) + 6) % 7 === index),
    );
    return { name, average: values.length >= 3 ? mean(values) : null };
  });
  const known = averages.flatMap(({ average }) => average ?? []);
  if (known.length < 7) return null;
  // As the numbers above them read.
  const spread = shownNumber(metric, Math.max(...known)) - shownNumber(metric, Math.min(...known));
  // On the scale of single days, so a small difference looks small.
  const scale = scaleFor(metric, valuesOn(days, dates));
  return (
    <Panel id="weekdays" title="By weekday">
      <div className="hx-weekdays">
        {averages.map(({ name, average }) => (
          <div key={name}>
            <b>{average === null ? '' : formatMetric(metric, average)}</b>
            <div className="hx-plot" aria-hidden="true">
              {average !== null && <Dot x={50} y={scale.y(average)} />}
            </div>
            <span className="cl-small">{name}</span>
          </div>
        ))}
      </div>
      <p className="cl-small m-0">
        Average {inSentence(metric)} in the last 90 days, on the scale of your single days. The
        weekdays are within {formatMetric(metric, spread)} of each other.
      </p>
    </Panel>
  );
}
