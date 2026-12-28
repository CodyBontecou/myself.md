// A year, one square for each day (docs/cloud/explorer.md), coloured by one metric in five equal
// parts of the person's own days.
import { useRef, useState } from 'react';
import { sorted } from '../../../core/collections.js';
import { shiftDate } from '../../../core/daily-names.js';
import { datesBetween, latestDate, quantile, weekdayOf } from '../../../core/explore.js';
import {
  defaultPins,
  explorerMetric,
  formatMetric,
  shownNumber,
} from '../../../core/explorer-metrics.js';
import { CloudLink, PageHeader, Panel, longDay, navigate } from '../ui.js';
import { useDaily, useShared } from './data.js';
import { GoTo } from './day.js';
import { NoteLines, NothingYet, StillReading, Waiting, dayPath, useTitle } from './parts.js';

/** @typedef {import('../../../core/explorer-metrics.js').ExplorerMetric} ExplorerMetric */

/** Numbers a person would choose to split on: 5 minutes, 100 steps. @param {ExplorerMetric} metric @param {number} value */
function rounded(metric, value) {
  const to = metric.unit === 'duration' ? 5 : metric.id === 'health.steps' ? 100 : 0;
  return to ? Math.round(value / to) * to : shownNumber(metric, value);
}

/** @param {import('./parts.js').PageProps} props */
export function DaysPage({ explorer }) {
  const { today } = explorer;
  const yesterday = shiftDate(today, -1);
  const { notes, pins } = useShared(explorer);
  const [year, setYear] = useState(yesterday.slice(0, 4));
  const [chosen, setChosen] = useState(defaultPins[0] ?? '');
  const [picked, setPicked] = useState('');
  useTitle('Days');
  const start = `${year}-01-01`;
  const end = `${year}-12-31` < yesterday ? `${year}-12-31` : yesterday;
  const offered = [...new Set([...defaultPins, ...pins])];
  const { daily, history, pending, error } = useDaily(explorer, {
    start,
    end,
    metrics: offered,
  });
  const metric = explorerMetric(chosen);
  const days = history.get(chosen);
  const dates = datesBetween(start, end);
  const edges = (() => {
    const values = sorted([...(days?.values() ?? [])], (a, b) => a - b);
    return metric && values.length >= 5
      ? [0.2, 0.4, 0.6, 0.8].map((part) => rounded(metric, quantile(values, part)))
      : [];
  })();
  const known = dates.filter((date) => [...history.values()].some((item) => item.has(date)));
  const first = daily?.first_date ?? yesterday;
  const years = Array.from(
    { length: Number(yesterday.slice(0, 4)) - Number(first.slice(0, 4)) + 1 },
    (_, index) => String(Number(yesterday.slice(0, 4)) - index),
  );
  const newest = sorted([...history.values()].flatMap((item) => latestDate(item, end) ?? [])).at(
    -1,
  );
  const at = picked >= start && picked <= end ? picked : (newest ?? end);
  const value = days?.get(at);
  const note = notes.find(({ date }) => date === at)?.text;
  const mine = notes.filter(({ date }) => date.startsWith(year));
  return (
    <>
      <PageHeader
        title="Days"
        description={
          daily ? (
            <>
              {year === yesterday.slice(0, 4) ? 'Your year so far' : year}, one square for each day.
              You have data for{' '}
              <mark>
                {known.length} of {dates.length} days
              </mark>
              .
            </>
          ) : (
            'One square for each day.'
          )
        }
        action={
          <div className="hx-tools">
            <label>
              Color by
              <select
                className="cl-field"
                value={chosen}
                onChange={(event) => setChosen(event.target.value)}
              >
                {offered.map((id) => (
                  <option key={id} value={id}>
                    {explorerMetric(id)?.name}
                  </option>
                ))}
              </select>
            </label>
            {years.length > 1 && (
              <label>
                Year
                <select
                  className="cl-field"
                  value={year}
                  onChange={(event) => setYear(event.target.value)}
                >
                  {years.map((item) => (
                    <option key={item}>{item}</option>
                  ))}
                </select>
              </label>
            )}
            <GoTo date={at} today={today} />
          </div>
        }
      />
      <StillReading days={pending} />
      {!daily ? (
        <Waiting error={error} />
      ) : !daily.first_date ? (
        <NothingYet />
      ) : (
        <section aria-label={`${year}, day by day`} className="flex flex-col gap-6">
          {metric && <Legend metric={metric} edges={edges} />}
          <p className="hx-readout" aria-live="polite">
            <b>{longDay(at)}.</b> {metric?.name}{' '}
            {metric && value !== undefined ? formatMetric(metric, value) : 'no data'}.{' '}
            {note && `You wrote: “${note}” `}
            <CloudLink href={dayPath(at)}>Open this day</CloudLink>
          </p>
          <Year
            dates={dates}
            year={year}
            at={at}
            onPick={setPicked}
            colorOf={(date) => {
              const number = days?.get(date);
              if (number === undefined) return 'hx-none';
              return `hx-c${edges.length ? edges.filter((edge) => number >= edge).length + 1 : 3}`;
            }}
            noted={new Set(mine.map(({ date }) => date))}
          />
        </section>
      )}
      <Panel id="written" title="Days you wrote about">
        {mine.length ? (
          <NoteLines notes={mine} />
        ) : (
          <p className="m-0">
            Nothing in {year} yet. Open a day to write about it, or write about today on Me.
          </p>
        )}
      </Panel>
    </>
  );
}

/** @param {{metric:ExplorerMetric, edges:readonly number[]}} props */
const Legend = ({ metric, edges }) => (
  <div className="hx-legend">
    {edges.length > 0 && (
      <span>
        <i className="hx-c1" aria-hidden="true" />
        under {formatMetric(metric, edges[0] ?? 0)}
      </span>
    )}
    {edges.map((edge, index) => (
      <span key={['second', 'third', 'fourth', 'fifth'][index]}>
        <i className={`hx-c${index + 2}`} aria-hidden="true" />
        from {formatMetric(metric, edge)}
      </span>
    ))}
    <span>
      <i className="hx-none" aria-hidden="true" />
      no data
    </span>
    <span>
      <b className="underline">12</b> has a note
    </span>
  </div>
);

/** Twelve months of days. Pointing at a day or moving with the arrow keys picks it; a click, or
 * Enter, opens it. A first tap only picks, as there is no pointing on a phone.
 * @param {{dates:readonly string[], year:string, at:string, onPick:(date:string)=>void, colorOf:(date:string)=>string, noted:ReadonlySet<string>}} props */
function Year({ dates, year, at, onPick, colorOf, noted }) {
  const grid = useRef(/** @type {HTMLDivElement|null} */ (null));
  const tapped = useRef('');
  const last = dates.at(-1) ?? '';
  const first = dates[0] ?? '';
  /** @param {string} date */
  const move = (date) => {
    if (date < first || date > last) return;
    onPick(date);
    /** @type {HTMLElement|null|undefined} */ (
      grid.current?.querySelector(`[data-date="${date}"]`)
    )?.focus();
  };
  const moves = /** @type {Record<string, number>} */ ({
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -7,
    ArrowDown: 7,
  });
  return (
    <div ref={grid} className="hx-months">
      {Array.from({ length: 12 }, (_, index) => {
        const month = `${year}-${String(index + 1).padStart(2, '0')}`;
        const from = `${month}-01`;
        const length = new Date(Date.UTC(Number(year), index + 1, 0)).getUTCDate();
        const name = new Date(`${from}T00:00:00Z`).toLocaleDateString('en', {
          month: 'long',
          timeZone: 'UTC',
        });
        return (
          <div key={month}>
            <h3>{name}</h3>
            <div className="hx-month">
              {Array.from({ length }, (_day, day) => {
                const date = shiftDate(from, day);
                // Monday first.
                const place = day
                  ? undefined
                  : { gridColumnStart: ((weekdayOf(from) + 6) % 7) + 1 };
                return date > last ? (
                  <span key={date} className="hx-cell" style={place}>
                    {day + 1}
                  </span>
                ) : (
                  <button
                    key={date}
                    type="button"
                    data-date={date}
                    style={place}
                    tabIndex={date === at ? 0 : -1}
                    aria-current={date === at ? 'date' : undefined}
                    aria-label={`${longDay(date)}${noted.has(date) ? ', has a note' : ''}`}
                    className={`hx-cell ${colorOf(date)} ${noted.has(date) ? 'hx-noted' : ''}`}
                    onPointerEnter={(event) => {
                      if (event.pointerType === 'mouse') onPick(date);
                    }}
                    onPointerDown={(event) => {
                      tapped.current = event.pointerType === 'mouse' || date === at ? '' : date;
                    }}
                    onClick={() => {
                      const firstTap = tapped.current === date;
                      tapped.current = '';
                      if (firstTap) onPick(date);
                      else navigate(dayPath(date));
                    }}
                    onKeyDown={(event) => {
                      const by = moves[event.key];
                      if (by === undefined) return;
                      event.preventDefault();
                      move(shiftDate(date, by));
                    }}
                  >
                    {day + 1}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
