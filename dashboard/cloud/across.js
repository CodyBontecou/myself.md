import { useEffect, useState } from 'react';
import { addDays, fillDays, metrics, notYet, usableMetrics } from './source.js';
import { CloudLink, PageHeader, apps, formatValue, shortDay } from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').DayValue} DayValue */
/** @typedef {(typeof metrics)[number]} Metric */
/** @typedef {{date:string,x:number,y:number,provisional:boolean}} Pair */

const fieldClass =
  'min-h-10 rounded-lg border border-[#454545] bg-[#111111] px-3 text-[#ededed] [color-scheme:dark]';
const ranges = /** @type {const} */ ([
  { days: 30, label: 'Last 30 days' },
  { days: 90, label: 'Last 90 days' },
  { days: 365, label: 'Last year' },
]);
/** Fewer days with both values than this, and the page says so instead of a pattern. */
const minimumPairs = 6;

/** @param {string} id */
const metricOf = (id) => metrics.find((item) => item.metric === id) ?? metrics[0];
/** @param {Metric} metric */
const nameOf = (metric) => `${metric.label} (${apps[metric.app].name})`;
/** @param {Metric} metric */
const colorOf = (metric) => apps[metric.app].color;
/** @param {number[]} values */
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
/** @param {number} value @param {Metric} metric */
const axisValue = (value, metric) =>
  metric.unit === 'minutes'
    ? `${(value / 60).toFixed(1)} h`
    : Math.round(value).toLocaleString('en');

/**
 * Days where both apps have a value. A missing day in either is left out, never counted as zero.
 * @param {DayValue[]} ys @param {DayValue[]} xs @returns {Pair[]}
 */
function pairsOf(ys, xs) {
  const byDate = new Map(xs.map((day) => [day.date, day]));
  return ys.flatMap((day) => {
    const other = byDate.get(day.date);
    const x = other?.value;
    return day.value === null || x === null || x === undefined
      ? []
      : [
          {
            date: day.date,
            x,
            y: day.value,
            provisional: Boolean(day.provisional || other?.provisional),
          },
        ];
  });
}

/** Least-squares line through the pairs, or null if every x is the same. @param {Pair[]} pairs */
function trendOf(pairs) {
  const mx = mean(pairs.map((p) => p.x));
  const my = mean(pairs.map((p) => p.y));
  const sxx = pairs.reduce((sum, p) => sum + (p.x - mx) ** 2, 0);
  if (!sxx) return null;
  const slope = pairs.reduce((sum, p) => sum + (p.x - mx) * (p.y - my), 0) / sxx;
  return { slope, intercept: my - slope * mx };
}

/**
 * The plain-language comparison: days above the median of one measure against the rest.
 * @param {Pair[]} pairs @param {Metric} compare @param {Metric} against
 */
function summaryOf(pairs, compare, against) {
  const xs = pairs.map((p) => p.x);
  // The upper median: the smallest value with at least half the days at or below it.
  const median =
    xs.find(
      (v) =>
        xs.filter((other) => other < v).length < xs.length / 2 &&
        xs.filter((other) => other <= v).length >= xs.length / 2,
    ) ?? 0;
  const high = pairs.filter((p) => p.x > median);
  const rest = pairs.filter((p) => p.x <= median);
  if (!high.length || !rest.length) return null;
  const per = compare.per === 'night' ? 'nights' : 'days';
  return `On the ${high.length} ${per} with more than ${formatValue(median, against.unit)} of ${against.label.toLowerCase()}, your ${compare.label.toLowerCase()} averaged ${formatValue(mean(high.map((p) => p.y)), compare.unit)}, against ${formatValue(mean(rest.map((p) => p.y)), compare.unit)} on the other ${rest.length}.`;
}

/**
 * Both measures over time, each on its own scale. A missing day ends the segment.
 * @param {{lines:{metric:Metric,days:DayValue[]}[],label:string}} props
 */
function Timeline({ lines, label }) {
  const width = 600;
  const top = 12;
  const bottom = 200;
  const count = lines[0]?.days.length ?? 0;
  const x = (/** @type {number} */ i) => (i * width) / Math.max(1, count - 1);
  const first = lines[0]?.days[0]?.date;
  const middle = lines[0]?.days[Math.floor(count / 2)]?.date;
  const last = lines[0]?.days.at(-1)?.date;
  return (
    <svg viewBox="0 0 600 240" role="img" aria-label={label} className="h-auto w-full">
      <g stroke="#262626">
        {[top, (top + bottom) / 2, bottom].map((y) => (
          <line key={y} x1="0" y1={y} x2={width} y2={y} />
        ))}
      </g>
      {lines.map(({ metric, days }) => {
        const values = days.flatMap((d) => (d.value === null ? [] : [d.value]));
        const min = values.length ? Math.min(...values) : 0;
        const max = values.length ? Math.max(...values) : 1;
        const y = (/** @type {number} */ v) =>
          bottom - ((v - min) / (max - min || 1)) * (bottom - top);
        const d = days
          .map((day, i) =>
            day.value === null
              ? ''
              : `${i > 0 && days[i - 1]?.value !== null ? 'L' : 'M'}${x(i).toFixed(1)} ${y(day.value).toFixed(1)}`,
          )
          .join(' ');
        return (
          <path
            key={metric.metric}
            d={d}
            fill="none"
            stroke={colorOf(metric)}
            strokeWidth="2"
            strokeLinejoin="round"
          />
        );
      })}
      <g fill="#9a9a9a" fontSize="11" className="font-mono">
        {first && (
          <text x="0" y="232">
            {shortDay(`${first}T00:00:00Z`)}
          </text>
        )}
        {middle && (
          <text x="300" y="232" textAnchor="middle">
            {shortDay(`${middle}T00:00:00Z`)}
          </text>
        )}
        {last && (
          <text x="600" y="232" textAnchor="end">
            {shortDay(`${last}T00:00:00Z`)}
          </text>
        )}
      </g>
    </svg>
  );
}

/** One dot per day with both values, and the trend. @param {{pairs:Pair[],compare:Metric,against:Metric,label:string}} props */
function Scatter({ pairs, compare, against, label }) {
  const left = 52;
  const right = 590;
  const top = 10;
  const bottom = 200;
  const xs = pairs.map((p) => p.x);
  const ys = pairs.map((p) => p.y);
  const [xMin, xMax] = [Math.min(...xs), Math.max(...xs)];
  const [yMin, yMax] = [Math.min(...ys), Math.max(...ys)];
  const sx = (/** @type {number} */ v) => left + ((v - xMin) / (xMax - xMin || 1)) * (right - left);
  const sy = (/** @type {number} */ v) =>
    bottom - ((v - yMin) / (yMax - yMin || 1)) * (bottom - top);
  const trend = trendOf(pairs);
  return (
    <svg viewBox="0 0 600 240" role="img" aria-label={label} className="h-auto w-full">
      <g stroke="#262626">
        <line x1={left} y1={top} x2={left} y2={bottom} />
        <line x1={left} y1={bottom} x2={right} y2={bottom} />
      </g>
      <g fill="#ededed" fillOpacity="0.75">
        {pairs.map((p) =>
          p.provisional ? (
            <circle
              key={p.date}
              cx={sx(p.x)}
              cy={sy(p.y)}
              r="4"
              fill="none"
              stroke="#ededed"
              strokeWidth="1.5"
            />
          ) : (
            <circle key={p.date} cx={sx(p.x)} cy={sy(p.y)} r="4" />
          ),
        )}
      </g>
      {trend && (
        <line
          x1={sx(xMin)}
          y1={sy(trend.intercept + trend.slope * xMin)}
          x2={sx(xMax)}
          y2={sy(trend.intercept + trend.slope * xMax)}
          stroke={colorOf(compare)}
          strokeWidth="2"
          strokeDasharray="6 5"
        />
      )}
      <g fill="#9a9a9a" fontSize="11" className="font-mono">
        <text x={left} y="222">
          {axisValue(xMin, against)}
        </text>
        <text x={right} y="222" textAnchor="end">
          {axisValue(xMax, against)} {against.label.toLowerCase()}
        </text>
        <text x="0" y={top + 8}>
          {axisValue(yMax, compare)}
        </text>
        <text x="0" y={bottom}>
          {axisValue(yMin, compare)}
        </text>
      </g>
    </svg>
  );
}

/** Reads which apps have stored anything (or have a device connected), so measures from an app
 * with nothing yet aren't offered. In the family beta, Health.md starts alone (owner, 2026-12-24).
 * @param {{source:CloudSource,today:string}} props */
export function AcrossPage({ source, today }) {
  const [stored, setStored] = useState(/** @type {Set<string>|null} */ (null));
  useEffect(() => {
    let active = true;
    source
      .apps()
      .then((overview) => {
        if (active)
          setStored(
            new Set([
              ...overview.apps.map((entry) => entry.app),
              ...overview.pending_connections.map((item) => item.app),
            ]),
          );
        return undefined;
      })
      // Unknown: offer everything, as before.
      .catch(() => {
        if (active) setStored(new Set(metrics.map((item) => item.app)));
      });
    return () => {
      active = false;
    };
  }, [source]);
  if (!stored)
    return (
      <>
        <PageHeader
          title="Across apps"
          description="Line up your health, places and screen time on one timeline. Pick two things to compare; each night or day becomes one point."
        />
        <p role="status" className="m-0 text-[#aaaaaa]">
          Loading…
        </p>
      </>
    );
  return <AcrossView source={source} today={today} stored={stored} />;
}

/** @param {{source:CloudSource,today:string,stored:Set<string>}} props */
function AcrossView({ source, today, stored }) {
  /** @param {(typeof metrics)[number]} item */
  const empty = (item) => !stored.has(item.app);
  /** @param {(typeof metrics)[number]} item */
  const note = (item) =>
    notYet(source, item) ? ' · not available yet' : empty(item) ? ' · no data yet' : '';
  const usable = usableMetrics(source).filter((item) => !empty(item));
  const late = 'screentime.late_phone_minutes';
  const [compareId, setCompareId] = useState(
    /** @type {string} */ (usable[0]?.metric ?? metrics[0].metric),
  );
  const [againstId, setAgainstId] = useState(
    /** @type {string} */ (
      usable[0]?.metric !== late && usable.some((item) => item.metric === late)
        ? late
        : (usable[1]?.metric ?? late)
    ),
  );
  const [days, setDays] = useState(/** @type {number} */ (90));
  const key = `${compareId}|${againstId}|${days}`;
  const [loaded, setLoaded] = useState(
    /** @type {{key:string,compare:DayValue[],against:DayValue[]}|null} */ (null),
  );
  const [error, setError] = useState('');
  // "Ask about this" leads to the chat, which is postponed (owner, 2026-12-24).
  const [askEnabled, setAskEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    source
      .agentUse()
      .then((use) => {
        if (active) setAskEnabled(use.ask_enabled === true);
        return undefined;
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [source]);
  const end = today;
  const start = addDays(today, 1 - days);
  useEffect(() => {
    if (usable.length < 2) return undefined;
    let active = true;
    const read = async (/** @type {string} */ metric) =>
      fillDays(
        (await source.series({ metric, owners: [null], start, end })).series[0]?.days ?? [],
        start,
        end,
      );
    Promise.all([read(compareId), read(againstId)])
      .then(([compare, against]) => {
        if (active) {
          setLoaded({ key, compare, against });
          setError('');
        }
        return undefined;
      })
      .catch(() => {
        if (active) setError('Your data could not be loaded. Reload the page to try again.');
      });
    return () => {
      active = false;
    };
  }, [source, compareId, againstId, start, end, key, usable.length]);
  const compare = metricOf(compareId);
  const against = metricOf(againstId);
  const current = loaded?.key === key ? loaded : null;
  const pairs = current ? pairsOf(current.compare, current.against) : [];
  const enough = pairs.length >= minimumPairs;
  const summary = enough ? summaryOf(pairs, compare, against) : null;
  const per = compare.per === 'night' ? 'night' : 'day';
  if (usable.length < 2)
    return (
      <>
        <PageHeader
          title="Across apps"
          description="Line up your health, places and screen time on one timeline. Pick two things to compare; each night or day becomes one point."
        />
        <p className="m-0 rounded-xl border border-border bg-card p-5 text-[#bcbcbc]">
          Not available yet. Comparing needs two daily numbers, and so far only{' '}
          {usable.map((item) => item.label.toLowerCase()).join(', ') || 'none'} can be shown. Sleep,
          steps, time away from home and total screen time are coming.
        </p>
      </>
    );
  return (
    <>
      <PageHeader
        title="Across apps"
        description="Line up your health, places and screen time on one timeline. Pick two things to compare; each night or day becomes one point."
      />
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-[220px] flex-[1_1_240px] flex-col gap-1.5">
          <span className="text-xs text-[#aaaaaa]">Compare</span>
          <select
            className={fieldClass}
            value={compareId}
            onChange={(event) => setCompareId(event.target.value)}
          >
            {metrics.map((item) => (
              <option
                key={item.metric}
                value={item.metric}
                disabled={item.metric === againstId || note(item) !== ''}
              >
                {nameOf(item)}
                {note(item)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-[220px] flex-[1_1_240px] flex-col gap-1.5">
          <span className="text-xs text-[#aaaaaa]">Against</span>
          <select
            className={fieldClass}
            value={againstId}
            onChange={(event) => setAgainstId(event.target.value)}
          >
            {metrics.map((item) => (
              <option
                key={item.metric}
                value={item.metric}
                disabled={item.metric === compareId || note(item) !== ''}
              >
                {nameOf(item)}
                {note(item)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-[160px] flex-[0_1_180px] flex-col gap-1.5">
          <span className="text-xs text-[#aaaaaa]">Range</span>
          <select
            className={fieldClass}
            value={days}
            onChange={(event) => setDays(Number(event.target.value))}
          >
            {ranges.map((range) => (
              <option key={range.days} value={range.days}>
                {range.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && (
        <p role="alert" className="m-0 text-[#f08484]">
          {error}
        </p>
      )}
      {!current && !error && (
        <p role="status" className="m-0 text-[#aaaaaa]">
          Loading…
        </p>
      )}
      {current && (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(420px,100%),1fr))] gap-4">
            <section
              aria-labelledby="timeline"
              className="flex flex-col gap-3.5 rounded-xl border border-border bg-card p-5"
            >
              <div className="flex flex-wrap justify-between gap-2">
                <h2 id="timeline" className="m-0 text-[15px] font-semibold">
                  Timeline
                </h2>
                <div className="flex flex-wrap gap-3.5 text-xs text-[#bcbcbc]">
                  {[compare, against].map((item) => (
                    <span key={item.metric} className="flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="h-[3px] w-3.5"
                        style={{ background: colorOf(item) }}
                      />
                      {item.label}
                    </span>
                  ))}
                </div>
              </div>
              <Timeline
                lines={[
                  { metric: compare, days: current.compare },
                  { metric: against, days: current.against },
                ]}
                label={`${compare.label} and ${against.label.toLowerCase()} over ${days} days, each on its own scale. Missing days are gaps.`}
              />
              <span className="text-xs text-[#9a9a9a]">
                Each line on its own scale. Missing days are gaps.
              </span>
            </section>
            <section
              aria-labelledby="scatter"
              className="flex flex-col gap-3.5 rounded-xl border border-border bg-card p-5"
            >
              <h2 id="scatter" className="m-0 text-[15px] font-semibold">
                Each {per}
              </h2>
              {enough ? (
                <Scatter
                  pairs={pairs}
                  compare={compare}
                  against={against}
                  label={`${pairs.length} ${per}s: ${compare.label.toLowerCase()} against ${against.label.toLowerCase()}, with the trend.`}
                />
              ) : null}
              {enough && pairs.some((p) => p.provisional) ? (
                <span className="text-xs text-[#9a9a9a]">
                  Hollow dots may still change: the next morning’s data hasn’t arrived yet.
                </span>
              ) : null}
              {enough ? null : (
                <p className="m-0 text-[#bcbcbc]">
                  {pairs.length === 0
                    ? `No ${per}s have both numbers in this range.`
                    : `Only ${pairs.length} ${pairs.length === 1 ? `${per} has` : `${per}s have`} both numbers in this range.`}{' '}
                  Pick a longer range or other measures.
                </p>
              )}
            </section>
          </div>
          <section
            aria-labelledby="pattern"
            className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-5 rounded-xl border border-border bg-card p-5"
          >
            <div className="flex flex-col gap-2">
              <h2 id="pattern" className="m-0 text-[15px] font-semibold">
                What your agent sees here
              </h2>
              <p className="m-0 text-[15px] text-pretty">
                {summary ??
                  `Not enough ${per}s with data from both apps to compare yet: ${pairs.length} so far.`}
              </p>
              <p className="m-0 text-[#9a9a9a]">
                A pattern in your own data, not a diagnosis. Days with missing data from either app
                are left out, never counted as zero.
              </p>
            </div>
            <div className="flex flex-col justify-end gap-2.5">
              {askEnabled && (
                <div className="flex flex-wrap gap-2">
                  <CloudLink
                    href="/dashboard/agents"
                    className="flex min-h-10 items-center rounded-lg bg-[#ededed] px-3.5 font-medium text-[#111111] no-underline hover:bg-white"
                  >
                    Ask about this
                  </CloudLink>
                </div>
              )}
              <span className="text-xs text-[#9a9a9a]">
                {pairs.length} {per}s with both · Sources: {apps[compare.app].name}{' '}
                {compare.label.toLowerCase()} · {apps[against.app].name}{' '}
                {against.label.toLowerCase()}
              </span>
            </div>
          </section>
        </>
      )}
    </>
  );
}
