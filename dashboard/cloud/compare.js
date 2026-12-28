import { useEffect, useState } from 'react';
import { buttonClass } from './dialog.js';
import { appShown, onlyApp } from './scope.js';
import { addDays, fillDays, metrics, notYet, usableMetrics } from './source.js';
import { Panel, apps, formatValue, dateDay, listed } from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./synthetic-sharing.js').Incoming} Incoming */
/** @typedef {import('./source.js').DayValue} DayValue */
/** @typedef {{owner:string|null,name:string,days:DayValue[]}} Line */
/** @typedef {{key:string,lines:Line[]}} Loaded */

const ranges = /** @type {const} */ ([
  { id: 30, label: 'the last 30 days' },
  { id: 90, label: 'the last 90 days' },
]);

/** @param {DayValue[]} days */
const knownOf = (days) => days.flatMap((day) => (day.value === null ? [] : [day.value]));
/** @param {number[]} values */
const meanOf = (values) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

/** One scale for everyone, on round numbers: whole hours, or a round count. Dots never sit on the
 * edge. @param {Line[]} lines @param {'minutes'|'count'} unit */
function scaleOf(lines, unit) {
  const values = lines.flatMap((line) => knownOf(line.days));
  if (!values.length) return { min: 0, max: 1 };
  const high = Math.max(...values);
  const step = unit === 'minutes' ? 60 : 10 ** Math.max(0, Math.floor(Math.log10(high || 1)));
  const min = Math.max(0, Math.floor((Math.min(...values) - step * 0.1) / step) * step);
  return { min, max: Math.max(min + step, Math.ceil((high + step * 0.1) / step) * step) };
}

/** A person's days as dots on the shared scale, with their average as a line. A day with no value
 * has no dot. @param {{line:Line,scale:{min:number,max:number},label:string}} props */
function Strip({ line, scale, label }) {
  const height = (/** @type {number} */ value) =>
    ((value - scale.min) / (scale.max - scale.min)) * 100;
  const mean = meanOf(knownOf(line.days));
  const size = line.days.length > 40 ? 6 : 10;
  return (
    <div role="img" aria-label={label} className="relative h-[110px] bg-muted">
      {mean !== null && (
        <span
          className="absolute inset-x-0 border-t-2 border-[#9c80ec]"
          style={{ bottom: `${height(mean)}%` }}
        />
      )}
      {line.days.map((day, index) =>
        day.value === null ? null : (
          <span
            key={day.date}
            data-day={day.date}
            className="absolute rounded-full bg-foreground"
            style={{
              width: size,
              height: size,
              left: `calc(${((index + 0.5) / line.days.length) * 100}% - ${size / 2}px)`,
              bottom: `calc(${height(day.value)}% - ${size / 2}px)`,
            }}
          />
        ),
      )}
    </div>
  );
}

/** @param {{source:CloudSource,today:string}} props */
export function ComparePage({ source, today }) {
  const [owners, setOwners] = useState(/** @type {Incoming[]|null} */ (null));
  // One measure at a time, of the apps this host shows (scope.js).
  const shown = metrics.filter((item) => appShown(item.app));
  const first = usableMetrics(source).find((item) => appShown(item.app)) ?? shown[0] ?? metrics[0];
  const [metricId, setMetricId] = useState(/** @type {string} */ (first.metric));
  const [range, setRange] = useState(/** @type {30|90} */ (30));
  const [people, setPeople] = useState(/** @type {string[]|null} */ (null));
  const [loaded, setLoaded] = useState(/** @type {Loaded|null} */ (null));
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const metric = shown.find((item) => item.metric === metricId) ?? first;
  useEffect(() => {
    let active = true;
    source
      .sharedWithMe()
      .then(({ owners: incoming }) => {
        if (!active) return undefined;
        const visible = incoming.filter((owner) => !owner.hidden);
        const asked = new URLSearchParams(location.search).get('with');
        setOwners(visible);
        setPeople(
          asked
            ? [asked]
            : visible
                .filter((owner) => owner.categories[first.category] !== 'off')
                .slice(0, 3)
                .map((owner) => owner.person.id),
        );
        return undefined;
      })
      .catch(() => {
        if (active) setError('Compare could not be loaded. Reload the page to try again.');
      });
    return () => {
      active = false;
    };
  }, [source, first.category]);
  const sharing = (owners ?? []).filter((owner) => owner.categories[metric.category] !== 'off');
  const chosen = (people ?? []).filter((id) => sharing.some((owner) => owner.person.id === id));
  const chosenKey = chosen.join(',');
  useEffect(() => {
    if (!owners) return undefined;
    let active = true;
    const start = addDays(today, 1 - range);
    const ids = chosenKey ? chosenKey.split(',') : [];
    source
      .series({ metric: metric.metric, owners: [null, ...ids], start, end: today })
      .then((response) => {
        if (!active) return undefined;
        setLoaded({
          key: `${metric.metric}|${range}|${chosenKey}`,
          lines: response.series.map((entry) => ({
            owner: entry.owner,
            name:
              entry.owner === null
                ? 'You'
                : (owners.find((owner) => owner.person.id === entry.owner)?.person.name ??
                  'Someone'),
            days: fillDays(entry.days, start, today),
          })),
        });
        return undefined;
      })
      .catch(() => {
        if (active) setError('This measure could not be loaded.');
      });
    return () => {
      active = false;
    };
  }, [source, today, metric, range, owners, chosenKey]);
  // Show only the lines for what is selected now, never the previous measure's.
  const lines = loaded?.key === `${metric.metric}|${range}|${chosenKey}` ? loaded.lines : null;
  const full = chosen.length >= 5;
  const nameOf = (/** @type {string} */ id) =>
    sharing.find((owner) => owner.person.id === id)?.person.name ?? 'Someone';
  const per = metric.per === 'night' ? 'nights' : 'days';
  const scale = scaleOf(lines ?? [], metric.unit);
  const edge = (/** @type {number} */ value) =>
    metric.unit === 'minutes' ? `${value / 60} h` : value.toLocaleString('en');
  return (
    <>
      <header className="flex flex-col gap-6">
        <h1>Compare</h1>
        <div className="cl-lead leading-[2]">
          Show{' '}
          <select
            aria-label="Measure"
            className="cl-inline"
            value={metricId}
            onChange={(event) => setMetricId(event.target.value)}
          >
            {shown.map((item) => (
              <option key={item.metric} value={item.metric} disabled={notYet(source, item)}>
                {item.label.toLowerCase()}
                {onlyApp ? '' : ` (${apps[item.app].name})`}
                {notYet(source, item) ? ' · not available yet' : ''}
              </option>
            ))}
          </select>{' '}
          over{' '}
          <select
            aria-label="Range"
            className="cl-inline"
            value={range}
            onChange={(event) => setRange(event.target.value === '90' ? 90 : 30)}
          >
            {ranges.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>{' '}
          for {listed(['you', ...chosen.map(nameOf)])}.
        </div>
        {sharing.length > 0 ? (
          <div className="flex flex-col gap-4">
            <button
              type="button"
              className={buttonClass}
              aria-expanded={adding}
              aria-controls="people"
              onClick={() => setAdding((value) => !value)}
            >
              {adding ? 'Done' : 'Add or remove people'}
            </button>
            {adding && (
              <fieldset id="people" className="m-0 flex flex-wrap gap-3 border-0 p-0">
                <legend className="sr-only">People</legend>
                {sharing.map((owner) => {
                  const on = chosen.includes(owner.person.id);
                  return (
                    <label key={owner.person.id} className="cl-pick">
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={!on && full}
                        onChange={() =>
                          setPeople(
                            on
                              ? chosen.filter((id) => id !== owner.person.id)
                              : [...chosen, owner.person.id],
                          )
                        }
                      />
                      {owner.person.name ?? 'Someone'}
                    </label>
                  );
                })}
              </fieldset>
            )}
          </div>
        ) : null}
      </header>
      {error && (
        <p role="alert" className="cl-problem">
          {error}
        </p>
      )}
      <Panel id="chart" title={`${metric.label} a ${metric.per}`}>
        {!lines ? (
          <p role="status" className="m-0 text-muted-foreground">
            Loading…
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-6">
              {lines.map((line) => {
                const known = knownOf(line.days);
                const mean = meanOf(known);
                const average = mean === null ? 'no data' : formatValue(mean, metric.unit);
                return (
                  <div
                    key={line.owner ?? 'me'}
                    className="flex flex-wrap items-center gap-x-7 gap-y-2"
                  >
                    <div className="flex flex-[0_0_170px] flex-col">
                      <b>{line.name}</b>
                      <span className="text-[23px] leading-tight">{average}</span>
                      <span className="cl-small">
                        {known.length} of {line.days.length} {per}
                      </span>
                    </div>
                    <div className="min-w-0 flex-[1_1_280px]">
                      <Strip
                        line={line}
                        scale={scale}
                        label={`${line.name}: ${metric.label.toLowerCase()} each ${metric.per}, last ${range} days, average ${average}`}
                      />
                    </div>
                  </div>
                );
              })}
              <div className="cl-small flex justify-between sm:pl-[198px]">
                <span>{dateDay(addDays(today, 1 - range))}</span>
                <span>{dateDay(today)}</span>
              </div>
            </div>
            <p className="m-0 text-muted-foreground">
              Each dot is a {metric.per} and the line is the average. Every strip runs from{' '}
              {edge(scale.min)} at the bottom to {edge(scale.max)} at the top.{' '}
              {metric.per === 'night' ? 'Nights' : 'Days'} with no data have no dot.
            </p>
          </>
        )}
      </Panel>
      <p className="m-0 text-muted-foreground">
        {sharing.length === 0
          ? `Nobody shares ${metric.label.toLowerCase()} with you, so only your own days show.`
          : 'Up to six people. Only people who share a measure with you can be added.'}
      </p>
    </>
  );
}
