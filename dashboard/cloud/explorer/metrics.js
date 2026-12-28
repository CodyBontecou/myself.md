// Every metric the person's phone sent, in groups, with its last 60 days (docs/cloud/explorer.md).
import { useMemo, useState } from 'react';
import { shiftDate } from '../../../core/daily-names.js';
import { chartDays, latestDate, outside, readingOn, readingsOn } from '../../../core/explore.js';
import { explorerMetrics, formatMetric } from '../../../core/explorer-metrics.js';
import { CloudLink, PageHeader, Panel } from '../ui.js';
import { DayChart } from './charts.js';
import { messageOf, recent, useDaily, useShared } from './data.js';
import { newestDay, placeLine } from './me.js';
import { NothingYet, StillReading, Waiting, dayWords, metricPath, useTitle } from './parts.js';

/** As many as the server keeps (worker/cloud/explorer-store.js pinLimit). */
const pinLimit = 12;

/** @param {import('./parts.js').PageProps} props */
export function MetricsPage({ explorer }) {
  const { today } = explorer;
  const yesterday = shiftDate(today, -1);
  const { daily, history, pending, error } = useDaily(explorer, recent(explorer));
  const { pins, savePins } = useShared(explorer);
  const [find, setFind] = useState('');
  const [only, setOnly] = useState(false);
  const [problem, setProblem] = useState('');
  useTitle('Metrics');
  const { date, rows, out } = useMemo(() => {
    const newest = newestDay(history, yesterday);
    return {
      date: newest,
      out: newest ? outside(readingsOn(history, newest)).length : 0,
      rows: explorerMetrics.flatMap((metric) => {
        const days = history.get(metric.id);
        const latest = latestDate(days, yesterday);
        const reading = latest ? readingOn(history, metric, latest) : null;
        return reading
          ? [{ metric, reading, chart: chartDays(metric, days, shiftDate(today, -60), yesterday) }]
          : [];
      }),
    };
  }, [history, today, yesterday]);
  const words = find.trim().toLowerCase();
  const shown = rows.filter(
    ({ metric, reading }) =>
      (!only || reading.place === 'above' || reading.place === 'below') &&
      `${metric.name} ${metric.group}`.toLowerCase().includes(words),
  );
  const groups = [...new Set(shown.map(({ metric }) => metric.group))];
  /** @param {string} id */
  const toggle = (id) => {
    setProblem('');
    if (!pins.includes(id) && pins.length >= pinLimit) {
      setProblem(`You can pin ${pinLimit} metrics. Unpin one first.`);
      return;
    }
    savePins(pins.includes(id) ? pins.filter((pin) => pin !== id) : [...pins, id]).catch(
      (/** @type {unknown} */ reason) => setProblem(messageOf(reason)),
    );
  };
  return (
    <>
      <PageHeader
        title="Metrics"
        description={
          date ? (
            <>
              Everything your phone sent, {rows.length} metrics. {dayWords(date, today).day}{' '}
              <mark>{out} of them</mark> {out === 1 ? 'was' : 'were'} outside your usual range.
            </>
          ) : (
            'Everything your phone sent.'
          )
        }
        action={
          rows.length > 0 && (
            <div className="hx-tools">
              <label className="hx-find">
                Find
                <input
                  id="find-metric"
                  type="search"
                  className="cl-field"
                  placeholder="sleep, heart, water"
                  value={find}
                  onChange={(event) => setFind(event.target.value)}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={only}
                  onChange={(event) => setOnly(event.target.checked)}
                />
                Only outside my usual
              </label>
              <span role="status" className="cl-small">
                {shown.length} {shown.length === 1 ? 'metric' : 'metrics'}
              </span>
            </div>
          )
        }
      />
      {!daily ? <Waiting error={error} /> : !date ? <NothingYet /> : null}
      <StillReading days={pending} />
      {problem && (
        <p role="alert" className="cl-problem">
          {problem}
        </p>
      )}
      {rows.length > 0 && !shown.length && (
        <p className="m-0">
          {words ? 'No metric matches. Try another word.' : 'Every metric is in your usual range.'}
        </p>
      )}
      {groups.map((group) => (
        <Panel key={group} id={`group-${group.replaceAll(' ', '-')}`} title={group}>
          <ul className="hx-list">
            {shown
              .filter(({ metric }) => metric.group === group)
              .map(({ metric, reading, chart }) => {
                const pinned = pins.includes(metric.id);
                const isOut = reading.place === 'above' || reading.place === 'below';
                return (
                  <li key={metric.id} className="hx-row">
                    <span className="hx-name">
                      <CloudLink href={metricPath(metric.id)}>{metric.name}</CloudLink>
                    </span>
                    <DayChart metric={metric} days={chart} height={44} plain quiet />
                    <span className="hx-number">
                      <span className="hx-value">{formatMetric(metric, reading.value)}</span>
                      <span className={isOut ? 'cl-small hx-out' : 'cl-small'}>
                        {placeLine(reading, yesterday)}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="cl-btn"
                      aria-pressed={pinned}
                      aria-label={`Pin ${metric.name} to Me`}
                      onClick={() => toggle(metric.id)}
                    >
                      {pinned ? 'Pinned' : 'Pin'}
                    </button>
                  </li>
                );
              })}
          </ul>
        </Panel>
      ))}
      {rows.length > 0 && (
        <p className="cl-small m-0">
          Lines show the last 60 days. The pale area is your usual range: 8 of every 10 days in the
          90 days before.
        </p>
      )}
    </>
  );
}
