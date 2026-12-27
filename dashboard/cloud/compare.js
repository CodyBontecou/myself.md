import { useEffect, useState } from 'react';
import { appShown } from './scope.js';
import { addDays, fillDays, metrics, notYet, usableMetrics } from './source.js';
import { PageHeader, apps, formatValue, shortDay } from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./synthetic-sharing.js').Incoming} Incoming */
/** @typedef {import('./source.js').DayValue} DayValue */
/** @typedef {{owner:string|null,name:string,days:DayValue[]}} Line */
/** @typedef {{key:string,lines:Line[]}} Loaded */

/** @type {[string, ...string[]]} */
const colors = ['#14101D', '#6A3FE0', '#D9480F', '#1C7ED6', '#2B8A3E', '#C2255C'];
const ranges = /** @type {const} */ ([
  { id: 30, label: '30 days' },
  { id: 90, label: '90 days' },
]);

/**
 * One line per person. A day with no value ends the segment, so gaps stay gaps.
 * @param {{lines:Line[],unit:'minutes'|'count',label:string,colorOf:(owner:string|null)=>string}} props
 */
function LineChart({ lines, unit, label, colorOf }) {
  const width = 1000;
  const height = 300;
  const left = 70;
  const bottom = 270;
  const top = 20;
  const values = lines.flatMap((line) =>
    line.days.flatMap((d) => (d.value === null ? [] : [d.value])),
  );
  const low = values.length ? Math.min(...values) : 0;
  const high = values.length ? Math.max(...values) : 1;
  const pad = (high - low || 1) * 0.1;
  const min = Math.max(0, low - pad);
  const max = high + pad;
  const count = lines[0]?.days.length ?? 0;
  const x = (/** @type {number} */ i) => left + (i * (width - left - 10)) / Math.max(1, count - 1);
  const y = (/** @type {number} */ v) => bottom - ((v - min) / (max - min)) * (bottom - top);
  const ticks = [min, (min + max) / 2, max];
  const first = lines[0]?.days[0]?.date;
  const last = lines[0]?.days.at(-1)?.date;
  return (
    <svg
      viewBox={`0 0 ${width} ${height + 20}`}
      role="img"
      aria-label={label}
      className="h-auto w-full min-w-[520px]"
    >
      <g stroke="#E4E3EA">
        {ticks.map((tick) => (
          <line key={tick} x1={left} y1={y(tick)} x2={width - 10} y2={y(tick)} />
        ))}
      </g>
      <g fill="#5E5A6E" fontSize="12" className="font-mono">
        {ticks.map((tick) => (
          <text key={tick} x="0" y={y(tick) + 4}>
            {unit === 'minutes'
              ? `${(tick / 60).toFixed(1)} h`
              : Math.round(tick).toLocaleString('en')}
          </text>
        ))}
        {first && (
          <text x={left} y={height + 10}>
            {shortDay(`${first}T00:00:00Z`)}
          </text>
        )}
        {last && (
          <text x={width - 10} y={height + 10} textAnchor="end">
            {shortDay(`${last}T00:00:00Z`)}
          </text>
        )}
      </g>
      {lines.map((line) => {
        let d = '';
        let pen = false;
        line.days.forEach((day, index) => {
          if (day.value === null) {
            pen = false;
            return;
          }
          d += `${pen ? 'L' : 'M'}${x(index).toFixed(1)} ${y(day.value).toFixed(1)} `;
          pen = true;
        });
        return (
          <path
            key={line.owner ?? 'me'}
            d={d}
            fill="none"
            stroke={colorOf(line.owner)}
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
        );
      })}
    </svg>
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
  const colorOf = (/** @type {string|null} */ owner) =>
    owner === null ? colors[0] : (colors[1 + Math.max(0, chosen.indexOf(owner))] ?? colors[0]);
  const addable = sharing.filter((owner) => !chosen.includes(owner.person.id));
  const per = metric.per === 'night' ? 'nights' : 'days';
  const missing = lines?.filter((line) => line.days.some((d) => d.value === null)) ?? [];
  return (
    <>
      <PageHeader
        title="Compare"
        description="One measure, up to six people, on one chart. Only people who share that measure with you can be added."
      />
      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-0 flex-[0_1_260px] flex-col gap-1.5">
          <span className="text-[13px] text-muted-foreground">Measure</span>
          <select
            className="cl-field w-full min-w-0"
            value={metricId}
            onChange={(event) => setMetricId(event.target.value)}
          >
            {shown.map((item) => (
              <option key={item.metric} value={item.metric} disabled={notYet(source, item)}>
                {item.label} ({apps[item.app].name})
                {notYet(source, item) ? ' · not available yet' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-[0_1_140px] flex-col gap-1.5">
          <span className="text-[13px] text-muted-foreground">Range</span>
          <select
            className="cl-field w-full min-w-0"
            value={range}
            onChange={(event) => setRange(event.target.value === '90' ? 90 : 30)}
          >
            {ranges.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="m-0 flex flex-[1_1_400px] flex-col gap-1.5 border-0 p-0">
          <legend className="mb-1.5 p-0 text-[13px] text-muted-foreground">People</legend>
          <div className="flex flex-wrap gap-2">
            {(lines ?? []).map((line) => (
              <span
                key={line.owner ?? 'me'}
                className="flex min-h-9 items-center gap-2 rounded-full border border-border bg-card pr-1 pl-3"
              >
                <span
                  aria-hidden="true"
                  className="h-[3px] w-3.5 rounded-sm"
                  style={{ background: colorOf(line.owner) }}
                />
                {line.name}
                {line.owner !== null ? (
                  <button
                    type="button"
                    aria-label={`Remove ${line.name}`}
                    className="flex size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-cl-primary-strong"
                    onClick={() => setPeople(chosen.filter((id) => id !== line.owner))}
                  >
                    ×
                  </button>
                ) : (
                  <span className="pr-2" />
                )}
              </span>
            ))}
            {chosen.length < 5 && addable.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  aria-expanded={adding}
                  aria-controls="add-person"
                  className="min-h-9 rounded-full border border-dashed border-input px-3 text-secondary-foreground hover:text-cl-primary-strong"
                  onClick={() => setAdding((value) => !value)}
                >
                  Add person
                </button>
                {adding && (
                  <ul
                    id="add-person"
                    className="absolute top-full left-0 z-10 m-0 mt-1 flex min-w-[180px] list-none flex-col rounded-2xl border border-border bg-muted p-1"
                  >
                    {addable.map((owner) => (
                      <li key={owner.person.id}>
                        <button
                          type="button"
                          className="flex min-h-10 w-full items-center rounded-xl px-3 text-left hover:bg-muted"
                          onClick={() => {
                            setPeople([...chosen, owner.person.id]);
                            setAdding(false);
                          }}
                        >
                          {owner.person.name ?? 'Someone'}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </fieldset>
      </div>
      <section aria-labelledby="chart" className="flex flex-col gap-3 cl-card p-5">
        <h2 id="chart" className="m-0 text-[15px] font-semibold">
          {metric.label} a {metric.per}, last {range} days
        </h2>
        {!lines ? (
          <p role="status" className="m-0 text-muted-foreground">
            Loading…
          </p>
        ) : (
          <div className="overflow-x-auto">
            <LineChart
              lines={lines}
              unit={metric.unit}
              colorOf={colorOf}
              label={`${metric.label} for ${lines.map((line) => line.name).join(', ')} over ${range} ${per}.${missing.length ? ` ${missing.map((line) => line.name).join(', ')} ${missing.length === 1 ? 'has' : 'have'} ${per} with no data, shown as gaps.` : ''}`}
            />
          </div>
        )}
        <p className="m-0 text-muted-foreground">
          Missing {per} stay gaps, never zero.
          {sharing.length === 0 &&
            ` Nobody shares ${metric.label.toLowerCase()} with you, so only your own line shows.`}
        </p>
      </section>
      {lines && (
        <div className="overflow-x-auto cl-card">
          <table className="w-full border-collapse">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th scope="col" className="px-4 py-3 text-left font-medium">
                  Person
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  Average
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  {metric.per === 'night' ? 'Nights' : 'Days'} with data
                </th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => {
                const known = line.days.flatMap((d) => (d.value === null ? [] : [d.value]));
                const mean = known.length
                  ? known.reduce((sum, value) => sum + value, 0) / known.length
                  : null;
                return (
                  <tr key={line.owner ?? 'me'} className="border-b border-border last:border-0">
                    <th scope="row" className="px-4 py-3 text-left font-medium">
                      {line.name}
                    </th>
                    <td className="px-4 py-3 text-right font-mono">
                      {mean === null ? '—' : formatValue(mean, metric.unit)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">
                      {known.length} of {line.days.length}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
