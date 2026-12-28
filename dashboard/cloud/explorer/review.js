// A week, a month or a year of the person's days (docs/cloud/explorer.md, core/explore-review.js),
// as a page and as Markdown.
import { useMemo, useState } from 'react';
import { shiftDate } from '../../../core/daily-names.js';
import { chartDays, datesBetween, mean, monthDay, valuesOn } from '../../../core/explore.js';
import { explorerMetric, formatMetric } from '../../../core/explorer-metrics.js';
import {
  chartedMetrics,
  latestReview,
  periodOf,
  periodsUntil,
  rememberedDays,
  reviewMarkdown,
  reviewMetrics,
  reviewOf,
  valueOr,
} from '../../../core/explore-review.js';
import { CloudLink, PageHeader, Panel, navigate } from '../ui.js';
import { ChartKey, DayChart, YearStrip, across } from './charts.js';
import { useDaily, useShared } from './data.js';
import {
  NoteBox,
  NoteLines,
  NothingYet,
  RichText,
  StillReading,
  Table,
  Waiting,
  dayPath,
  metricPath,
  reviewPath,
  saveFile,
  useTitle,
} from './parts.js';

/** @typedef {import('../../../core/explore-review.js').Period} Period */
/** @typedef {import('../../../core/explore-review.js').Review} Review */
/** @typedef {import('../../../core/explore.js').History} History */
/** @typedef {import('./data.js').Explorer} Explorer */

/** @param {import('./parts.js').PageProps} props */
export function ReviewPage({ explorer }) {
  const { today } = explorer;
  const asked = periodOf(new URLSearchParams(location.search).get('period') ?? '');
  const period = asked && asked.start < today ? asked : periodOf(latestReview(today));
  return period && <ReviewOf key={period.id} explorer={explorer} period={period} />;
}

/** @param {{explorer:Explorer, period:Period}} props */
function ReviewOf({ explorer, period }) {
  const { today } = explorer;
  const [markdown, setMarkdown] = useState(false);
  const year = period.kind === 'year';
  // The period before for the comparison, or 90 days for the usual range, whichever is earlier.
  const usualFrom = shiftDate(period.start, -90);
  const { daily, history, pending, error } = useDaily(explorer, {
    start: period.before.start < usualFrom ? period.before.start : usualFrom,
    end: period.end < today ? period.end : shiftDate(today, -1),
    metrics: reviewMetrics,
  });
  const { notes } = useShared(explorer);
  const review = useMemo(
    () => reviewOf(history, notes, period, today),
    [history, notes, period, today],
  );
  useTitle(period.title);
  const text = reviewMarkdown(review);
  const title = `${period.title}${review.ongoing ? ' so far' : ''}`;
  return (
    <>
      <PageHeader
        title={title}
        description={
          daily ? <RichText text={review.lede} /> : 'Your days, summed up from your own numbers.'
        }
        action={
          <div className="hx-tools">
            <PeriodPicker
              today={today}
              first={daily?.first_date ?? shiftDate(today, -365)}
              period={period}
            />
            <button type="button" className="cl-btn" onClick={() => setMarkdown(!markdown)}>
              {markdown ? 'Show as a page' : 'Show the Markdown'}
            </button>
            <button
              type="button"
              className="cl-btn"
              disabled={!daily || pending > 0}
              onClick={() => saveFile(`health-review-${period.id.toLowerCase()}.md`, text)}
            >
              Save as Markdown
            </button>
            <button type="button" className="cl-btn" onClick={() => window.print()}>
              Print
            </button>
          </div>
        }
      />
      <StillReading days={pending} />
      {!daily ? (
        <Waiting error={error} />
      ) : !daily.first_date ? (
        <NothingYet />
      ) : markdown ? (
        // Scrolls sideways, so the keyboard needs to reach it.
        <pre tabIndex={0} aria-label="The review as Markdown" className="hx-markdown">
          {text}
        </pre>
      ) : (
        <>
          {year ? (
            <YearPicture review={review} history={history} today={today} />
          ) : (
            <PeriodCharts review={review} history={history} today={today} />
          )}
          {year && <Months review={review} />}
          {review.rows.length > 0 && (
            <Panel
              id="compared"
              title={`Compared with ${period.kind === 'week' ? 'the week before' : period.before.short}`}
            >
              <Table
                head={['Metric', period.short, period.before.short, 'Change']}
                rows={review.rows.map(({ metric, now, before, change }) => ({
                  key: metric.id,
                  cells: [
                    <CloudLink key="name" href={metricPath(metric.id)}>
                      {metric.name}
                    </CloudLink>,
                    valueOr(metric, now),
                    valueOr(metric, before),
                    change,
                  ],
                }))}
              />
            </Panel>
          )}
          <Remembered review={review} />
          <Panel id="review-notes" title="Notes">
            {!review.notes.length ? (
              <p className="m-0">You wrote nothing in these days.</p>
            ) : (
              !year && <NoteLines notes={review.notes} />
            )}
            <ReviewNote explorer={explorer} period={period} />
          </Panel>
          <p className="cl-small m-0">
            Only you can see this review. Days without data are left out, never counted as zero.
          </p>
        </>
      )}
    </>
  );
}

/** Written on the period's last day, which it names. @param {{explorer:Explorer, period:Period}} props */
function ReviewNote({ explorer, period }) {
  const date = period.end < explorer.today ? period.end : explorer.today;
  return (
    <NoteBox
      explorer={explorer}
      date={date}
      label={`A note for ${monthDay(date)}`}
      placeholder={`Sum up the ${period.kind} in your own words`}
    />
  );
}

/** @param {{today:string, first:string, period:Period}} props */
function PeriodPicker({ today, first, period }) {
  const { weeks, months, years } = periodsUntil(today, first);
  const offered = [...weeks, ...months, ...years];
  const groups = /** @type {const} */ ([
    ['Months', months],
    ['Weeks', weeks],
    ['Years', years],
  ]);
  return (
    <label>
      Review
      <select
        className="cl-field"
        value={period.id}
        onChange={(event) => navigate(reviewPath(event.target.value))}
      >
        {/* A link can open a week older than the ones listed. */}
        {!offered.some(({ id }) => id === period.id) && (
          <option value={period.id}>{period.title}</option>
        )}
        {groups.map(([name, list]) => (
          <optgroup key={name} label={name}>
            {list.map(({ id, title, kind }) => (
              <option key={id} value={id}>
                {kind === 'year' ? `The year ${id}` : title}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

/** @param {{review:Review, history:History, today:string}} props */
function PeriodCharts({ review, history, today }) {
  const { period } = review;
  const end = period.end < today ? period.end : shiftDate(today, -1);
  return (
    <section aria-label="Day by day" className="flex flex-col gap-5">
      <div className="hx-charts">
        {chartedMetrics.map((metric) => {
          const days = chartDays(metric, history.get(metric.id), period.start, end);
          const known = days.flatMap(({ value }) => value ?? []);
          return (
            <div key={metric.id}>
              <p>
                <b>{metric.name}</b>
                <span>
                  {known.length ? `average ${formatMetric(metric, mean(known))}` : 'no data'}
                </span>
              </p>
              <DayChart metric={metric} days={days} height={110} plain />
              <div aria-hidden="true" className="hx-dates">
                <span>{monthDay(period.start)}</span>
                <span>{monthDay(end)}</span>
              </div>
            </div>
          );
        })}
      </div>
      <ChartKey />
    </section>
  );
}

/** Four metrics over the whole year on one line of time, with the person's notes across them.
 * @param {{review:Review, history:History, today:string}} props */
function YearPicture({ review, history, today }) {
  const { period, notes, months } = review;
  const end = period.end < today ? period.end : shiftDate(today, -1);
  const dates = datesBetween(period.start, end);
  /** @param {string} date */
  const x = (date) => across(dates.indexOf(date), dates.length);
  const visible = notes.filter(({ date }) => date <= end);
  return (
    <Panel id="picture" title="The year in one picture">
      <div className="hx-year">
        {visible.map(({ date }, index) => (
          <span
            key={date}
            aria-hidden="true"
            className="hx-note-mark"
            style={{ left: `${x(date)}%` }}
          >
            <span className={x(date) > 95 ? 'hx-left' : ''}>{index + 1}</span>
          </span>
        ))}
        {chartedMetrics.map((metric) => {
          const days = history.get(metric.id);
          const values = dates.map((date) => days?.get(date) ?? null);
          const known = valuesOn(days, dates);
          const said = known.length
            ? `${formatMetric(metric, mean(known))} ${metric.night ? 'a night' : metric.id === 'health.steps' ? 'a day' : 'on average'}`
            : 'no data';
          return (
            <div key={metric.id}>
              <p>
                <span>
                  <b>{metric.name}</b> {said}
                </span>
              </p>
              {known.length > 0 && (
                <YearStrip
                  metric={metric}
                  values={values}
                  label={`${metric.name} through ${period.id}: ${said}.`}
                />
              )}
            </div>
          );
        })}
        <div aria-hidden="true" className="hx-hours">
          {months.map(({ name, start }) => (
            <span key={name} style={{ left: `${x(start)}%` }}>
              {name.slice(0, 3)}
            </span>
          ))}
        </div>
      </div>
      <p className="cl-small m-0">
        Dots are days, the line is the average of the days around each one.
        {visible.length > 0 && ' Numbered lines are your notes.'}
      </p>
      {visible.length > 0 && (
        <ol className="hx-numbered">
          {visible.map(({ date, text }) => (
            <li key={date}>
              <b>{monthDay(date)}</b> <span className="hx-written">{text}</span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

const sleep = explorerMetric('health.sleep_minutes');
const steps = explorerMetric('health.steps');
const resting = explorerMetric('health.resting_heart_rate');
/** @param {{review:Review}} props */
const Months = ({ review }) => (
  <Panel id="months" title="Month by month">
    <Table
      head={['Month', 'Sleep', 'Steps a day', 'Resting heart rate', 'Days with 30 min exercise']}
      rows={review.months.map((month) => ({
        key: month.start,
        cells: [
          <CloudLink key="name" href={reviewPath(month.start.slice(0, 7))}>
            {month.name}
          </CloudLink>,
          sleep && valueOr(sleep, month.sleep),
          steps && valueOr(steps, month.steps),
          resting && valueOr(resting, month.resting),
          month.exerciseDays ?? 'No data',
        ],
      }))}
    />
  </Panel>
);

/** @param {{review:Review}} props */
const Remembered = ({ review }) =>
  review.remember.length > 0 && (
    <Panel id="remember" title={review.period.kind === 'year' ? 'Records' : 'Days to remember'}>
      <ul className="cl-notes">
        {review.remember.map((entry) => (
          <li key={entry.label}>
            <span>
              <b>{entry.label}:</b> {entry.value}, {rememberedDays(entry)}.
            </span>
            {entry.start === entry.end && (
              <CloudLink href={dayPath(entry.start)}>
                Open the day<span className="sr-only">, {entry.label.toLowerCase()}</span>
              </CloudLink>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
