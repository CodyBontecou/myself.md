// The explorer's charts (docs/cloud/explorer.md): one hue, thin lines, the person's usual range as
// a pale area behind them. Lines are SVG stretched to the box; dots and words are HTML placed over
// it, so they keep their shape at any width. A day without data is a gap, never a zero.
import { reversed } from '../../../core/collections.js';
import { mean, monthDay } from '../../../core/explore.js';
import { formatMetric, formatRange } from '../../../core/explorer-metrics.js';
import { formatMinutes } from '../ui.js';

/** @typedef {import('../../../core/explorer-metrics.js').ExplorerMetric} ExplorerMetric */
/** @typedef {import('../../../core/explore.js').ChartDay} ChartDay */
/** @typedef {{low:number, high:number, ticks:number[], y:(value:number)=>number}} Scale */

/** Steps between grid lines. @param {ExplorerMetric} metric @param {number} span */
function stepFor(metric, span) {
  if (metric.unit === 'duration')
    return [5, 10, 15, 30, 60, 120, 180, 240].find((step) => span / step <= 5) ?? 360;
  const power = 10 ** Math.floor(Math.log10(span / 6));
  const step = [1, 2, 5, 10].map((unit) => unit * power).find((size) => span / size <= 6) ?? span;
  return Math.max(step, 10 ** -metric.decimals);
}
/** The axis for these numbers, with a little room, and never below zero for a count.
 * @param {ExplorerMetric} metric @param {readonly number[]} values @returns {Scale} */
export function scaleFor(metric, values) {
  const lowest = values.length ? Math.min(...values) : 0;
  const highest = values.length ? Math.max(...values) : 1;
  const room = (highest - lowest || Math.abs(highest) || 1) * 0.08;
  const low = lowest >= 0 ? Math.max(0, lowest - room) : lowest - room;
  const high = highest + room;
  const step = stepFor(metric, high - low);
  const ticks = [];
  for (let at = Math.ceil(low / step); at * step <= high; at += 1) ticks.push(at * step);
  return { low, high, ticks, y: (value) => 100 - ((value - low) / (high - low)) * 100 };
}
/** @param {ExplorerMetric} metric @param {readonly ChartDay[]} days */
export const scaleOf = (metric, days) =>
  scaleFor(
    metric,
    days.flatMap(({ value, usual }) => [...(value === null ? [] : [value]), ...(usual ?? [])]),
  );
/** @param {ExplorerMetric} metric @param {number} value */
export function tickLabel(metric, value) {
  if (metric.unit !== 'duration')
    return value.toLocaleString('en', { maximumFractionDigits: metric.decimals });
  return value % 60 === 0 ? `${value / 60} h` : formatMinutes(value);
}

/** @param {number} index @param {number} count */
export const across = (index, count) => (count > 1 ? (index / (count - 1)) * 100 : 50);
const box = { viewBox: '0 0 100 100', preserveAspectRatio: 'none' };

/** The line through known days, broken where there is no data; a lone day is a point of its own.
 * @param {ReadonlyArray<number|null>} values @param {(value:number)=>number} y */
export function linePath(values, y) {
  let path = '';
  let drawing = false;
  for (const [index, value] of values.entries()) {
    if (value === null) {
      drawing = false;
      continue;
    }
    const point = `${across(index, values.length).toFixed(2)} ${y(value).toFixed(2)}`;
    path += drawing ? `L${point}` : `M${point}L${point}`;
    drawing = true;
  }
  return path;
}
/** Days with no data on either side, which no line reaches. @param {ReadonlyArray<number|null>} values @param {(value:number)=>number} y */
const lonePath = (values, y) =>
  linePath(
    values.map((value, index) =>
      (values[index - 1] ?? null) === null && (values[index + 1] ?? null) === null ? value : null,
    ),
    y,
  );
/** The usual range as closed shapes, one for each stretch of days that has one.
 * @param {readonly ChartDay[]} days @param {Scale} scale */
function bandPath(days, scale) {
  /** @type {Array<Array<{x:number, low:number, high:number}>>} */
  const parts = [];
  let open = false;
  for (const [index, { usual }] of days.entries()) {
    if (!usual) {
      open = false;
      continue;
    }
    if (!open) parts.push([]);
    open = true;
    parts.at(-1)?.push({
      x: across(index, days.length),
      low: scale.y(usual[0]),
      high: scale.y(usual[1]),
    });
  }
  return parts
    .map((part) => {
      const top = part.map(({ x, high }) => `${x.toFixed(2)} ${high.toFixed(2)}`);
      const bottom = reversed(part.map(({ x, low }) => `${x.toFixed(2)} ${low.toFixed(2)}`));
      return `M${[...top, ...bottom].join('L')}Z`;
    })
    .join('');
}

/** @param {{x:number, y:number, className?:string}} props */
export const Dot = ({ x, y, className = '' }) => (
  <span className={`hx-dot ${className}`} style={{ left: `${x}%`, top: `${y}%` }} />
);
/** Grid lines with their numbers at the left. @param {{metric:ExplorerMetric, scale:Scale}} props */
const Grid = ({ metric, scale }) =>
  scale.ticks.map((tick) => (
    <span key={tick} className="hx-grid" style={{ top: `${scale.y(tick)}%` }}>
      <span>{tickLabel(metric, tick)}</span>
    </span>
  ));

/** What a chart shows, in words. @param {ExplorerMetric} metric @param {readonly ChartDay[]} days */
export function chartLabel(metric, days) {
  const known = days.filter(({ value }) => value !== null);
  const last = known.at(-1);
  if (!last || last.value === null) return `${metric.name}: no data in these ${days.length} days.`;
  const out = days.filter(({ place }) => place === 'above' || place === 'below').length;
  const missing = days.length - known.length;
  return [
    `${metric.name}, ${monthDay(days[0]?.date ?? '')} to ${monthDay(days.at(-1)?.date ?? '')}.`,
    `Latest ${formatMetric(metric, last.value)}${last.usual ? `, usual range ${formatRange(metric, last.usual)}` : ''}.`,
    `Outside the usual range on ${out} ${out === 1 ? 'day' : 'days'}.`,
    ...(missing ? [`No data on ${missing} ${missing === 1 ? 'day' : 'days'}.`] : []),
  ].join(' ');
}

/** @type {readonly string[]} */
const none = [];
/** Spread up and down so equal days don't hide each other; height means nothing. @param {readonly number[]} values */
const spread = (values) => values.map((value, id) => ({ id, value, y: 26 + ((id * 37) % 49) }));

/**
 * One metric day by day. `plain` leaves out the numbers and dates around it; `quiet` marks only
 * the latest day, for a line too small for more. With `at` and
 * `onMove`, the pointer picks a day.
 * @param {{metric:ExplorerMetric, days:readonly ChartDay[], height:number, plain?:boolean, quiet?:boolean,
 *   noteDates?:readonly string[], at?:number, onMove?:(index:number)=>void, children?:import('react').ReactNode}} props
 * `children` go under the dates, as wide as the plot.
 */
export function DayChart({
  metric,
  days,
  height,
  plain = false,
  quiet = false,
  noteDates = none,
  at,
  onMove,
  children,
}) {
  const scale = scaleOf(metric, days);
  const count = days.length;
  // Past a season the dots would run into each other; the line and the area still show it.
  const dots = count <= 100 && !quiet;
  const lastKnown = days.reduce((last, { value }, index) => (value === null ? last : index), -1);
  const picked = at === undefined ? undefined : days[at];
  return (
    <div className={plain ? 'hx-chart' : 'hx-chart hx-axes'}>
      <div
        role="img"
        aria-label={chartLabel(metric, days)}
        className={`hx-plot ${onMove ? 'hx-live' : ''}`}
        style={{ height }}
        onPointerMove={
          onMove
            ? (event) => {
                const area = event.currentTarget.getBoundingClientRect();
                const share = (event.clientX - area.left) / area.width;
                onMove(Math.max(0, Math.min(count - 1, Math.round(share * (count - 1)))));
              }
            : undefined
        }
      >
        {!plain && <Grid metric={metric} scale={scale} />}
        <svg aria-hidden="true" {...box}>
          <path d={bandPath(days, scale)} className="hx-band" />
          <path
            d={linePath(
              days.map(({ value }) => value),
              scale.y,
            )}
            className="hx-line"
          />
          <path
            d={lonePath(
              days.map(({ value }) => value),
              scale.y,
            )}
            className="hx-points hx-lone"
          />
        </svg>
        {noteDates.map((date) => {
          const index = days.findIndex((day) => day.date === date);
          if (index < 0) return null;
          const x = across(index, count);
          return (
            <span key={date} className="hx-note-mark" style={{ left: `${x}%` }}>
              <span className={x > 85 ? 'hx-left' : ''}>{monthDay(date)}</span>
            </span>
          );
        })}
        {days.map(({ date, value, place }, index) =>
          value !== null &&
          (index === lastKnown || (dots && (place === 'above' || place === 'below'))) ? (
            <Dot key={date} x={across(index, count)} y={scale.y(value)} />
          ) : null,
        )}
        {at !== undefined && picked && (
          <>
            <span className="hx-cursor" style={{ left: `${across(at, count)}%` }} />
            {picked.value !== null && (
              <Dot x={across(at, count)} y={scale.y(picked.value)} className="hx-picked" />
            )}
          </>
        )}
      </div>
      {!plain && <DateAxis dates={days.map(({ date }) => date)} />}
      {children}
    </div>
  );
}
/** The first, middle and last day under a chart. @param {{dates:readonly string[]}} props */
function DateAxis({ dates }) {
  const first = dates[0] ?? '';
  const last = dates.at(-1) ?? '';
  const long = first.slice(0, 4) !== last.slice(0, 4);
  return (
    <div aria-hidden="true" className="hx-dates">
      {[...new Set([first, dates[Math.floor(dates.length / 2)] ?? '', last])].map((date) => (
        <span key={date}>
          {monthDay(date)}
          {long && `, ${date.slice(0, 4)}`}
        </span>
      ))}
    </div>
  );
}

/** What the line, the area and the marks are. @param {{notes?:boolean}} props */
export const ChartKey = ({ notes = false }) => (
  <div className="hx-key">
    <span>
      <i className="hx-key-line" aria-hidden="true" />
      each day
    </span>
    <span>
      <i className="hx-key-band" aria-hidden="true" />
      your usual range
    </span>
    {notes && (
      <span>
        <i className="hx-key-note" aria-hidden="true" />a note you wrote
      </span>
    )}
  </div>
);

/** Two groups of days as dots on one scale, with each group's average as a black line.
 * @param {{metric:ExplorerMetric, sides:ReadonlyArray<import('../../../core/explore.js').Side>}} props */
export function DotStrips({ metric, sides }) {
  const scale = scaleFor(
    metric,
    sides.flatMap(({ values }) => values),
  );
  const unit = metric.night ? 'nights' : 'days';
  /** @param {number} value */
  const x = (value) => 100 - scale.y(value);
  return (
    <div
      role="img"
      aria-label={sides
        .map(
          ({ name, values, average }) =>
            `${name}: ${formatMetric(metric, average)} on average, ${values.length} ${unit}.`,
        )
        .join(' ')}
      className="hx-strips"
    >
      {sides.map(({ name, values, average }) => (
        <div key={name} className="hx-strip">
          <span>
            <b>{name}</b>
            <span className="cl-small">
              {values.length} {unit}, average {formatMetric(metric, average)}
            </span>
          </span>
          <div>
            {scale.ticks.map((tick) => (
              <i key={tick} className="hx-tick" style={{ left: `${x(tick)}%` }} />
            ))}
            {spread(values).map(({ id, value, y }) => (
              <Dot key={id} x={x(value)} y={y} className="hx-many" />
            ))}
            <i className="hx-average" style={{ left: `${x(average)}%` }} />
          </div>
        </div>
      ))}
      <div className="hx-strip" aria-hidden="true">
        <span />
        <div className="hx-strip-axis">
          {scale.ticks.map((tick) => (
            <span key={tick} style={{ left: `${x(tick)}%` }}>
              {tickLabel(metric, tick)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** A year of one metric: a dot per day and the average of the 13 days around each.
 * @param {{metric:ExplorerMetric, values:ReadonlyArray<number|null>, label:string}} props */
export function YearStrip({ metric, values, label }) {
  const known = values.flatMap((value) => value ?? []);
  const scale = scaleFor(metric, known);
  const smooth = values.map((_, index) => {
    const around = values.slice(Math.max(0, index - 6), index + 7).flatMap((value) => value ?? []);
    return around.length ? mean(around) : null;
  });
  const points = values
    .map((value, index) => {
      if (value === null) return '';
      const point = `${across(index, values.length).toFixed(2)} ${scale.y(value).toFixed(2)}`;
      return `M${point}L${point}`;
    })
    .join('');
  return (
    <div role="img" aria-label={label} className="hx-plot" style={{ height: 130 }}>
      <svg aria-hidden="true" {...box}>
        <path d={points} className="hx-points" />
        <path d={linePath(smooth, scale.y)} className="hx-line hx-thick" />
      </svg>
    </div>
  );
}
