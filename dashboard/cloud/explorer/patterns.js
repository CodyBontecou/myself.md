// What went together in the last 8 weeks (docs/cloud/explorer.md, core/explore.js): the person's
// own days compared with each other by plain arithmetic, no AI.
import { useMemo, useState } from 'react';
import { shiftDate } from '../../../core/daily-names.js';
import {
  chartDays,
  comparePair,
  datesBetween,
  findPatterns,
  inSentence,
  pairNeeds,
  patternDays,
  valuesOn,
} from '../../../core/explore.js';
import { explorerMetric, explorerMetrics } from '../../../core/explorer-metrics.js';
import { CloudLink, PageHeader, Panel } from '../ui.js';
import { ChartKey, DayChart, DotStrips } from './charts.js';
import { recent, useDaily } from './data.js';
import { NothingYet, RichText, StillReading, Waiting, metricPath, useTitle } from './parts.js';

/** @typedef {import('../../../core/explore.js').History} History */
/** @typedef {import('../../../core/explore.js').Pattern} Pattern */

const counts = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];

/** @param {import('./parts.js').PageProps} props */
export function PatternsPage({ explorer }) {
  const end = shiftDate(explorer.today, -1);
  const { daily, history, pending, error } = useDaily(explorer, recent(explorer));
  useTitle('Patterns');
  const { patterns, unclear } = useMemo(() => findPatterns(history, end), [history, end]);
  return (
    <>
      <PageHeader
        title="Patterns"
        description={
          daily
            ? `${counts[patterns.length] ?? patterns.length} ${patterns.length === 1 ? 'pattern' : 'patterns'} in your last 8 weeks ${patterns.length === 1 ? 'was' : 'were'} large and steady enough to mention.`
            : 'What went together in your last 8 weeks.'
        }
        action={
          <p className="m-0">
            We compare your own days with each other, with plain arithmetic and no AI. A pattern
            says two things went together. It doesn’t say one caused the other.
          </p>
        }
      />
      <StillReading days={pending} />
      {!daily ? (
        <Waiting error={error} />
      ) : !daily.first_date ? (
        <NothingYet />
      ) : (
        <>
          {patterns.map((pattern) => (
            <Finding
              key={`${pattern.kind}${pattern.metric.id}`}
              pattern={pattern}
              history={history}
              end={end}
            />
          ))}
          {unclear.length > 0 && (
            <Panel id="unclear" title="Checked, nothing clear">
              <ul className="cl-notes">
                {unclear.map((pair) => (
                  <li key={pair.with.id + pair.metric.id}>
                    <span>
                      <b>
                        {pair.with.name} and {inSentence(pair.metric)}.
                      </b>{' '}
                      No clear difference in {pair.days} days.
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <OwnPair history={history} end={end} />
        </>
      )}
    </>
  );
}

/** @param {{pattern:Pattern, history:History, end:string}} props */
function Finding({ pattern, history, end }) {
  const { kind, metric, sides, text, basis } = pattern;
  return (
    <section className="flex flex-col gap-4">
      <h2 className="hx-finding">
        <RichText text={text} />
      </h2>
      {kind === 'change' ? (
        <>
          <DayChart
            metric={metric}
            days={chartDays(metric, history.get(metric.id), shiftDate(end, 1 - patternDays), end)}
            height={200}
          />
          <ChartKey />
        </>
      ) : (
        <DotStrips metric={metric} sides={sides} />
      )}
      <p className="cl-small m-0">
        {basis}{' '}
        <CloudLink href={metricPath(metric.id)}>
          Open the metric<span className="sr-only">, {metric.name}</span>
        </CloudLink>
      </p>
    </section>
  );
}

/** Any two metrics with enough days. @param {{history:History, end:string}} props */
function OwnPair({ history, end }) {
  const dates = useMemo(() => datesBetween(shiftDate(end, 1 - patternDays), end), [end]);
  const offered = explorerMetrics.filter(
    ({ id }) => valuesOn(history.get(id), dates).length >= pairNeeds,
  );
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [asked, setAsked] = useState(/** @type {[string, string]|null} */ (null));
  const driver = first || (offered.at(-1)?.id ?? '');
  const outcome = second || (offered.find(({ id }) => id !== driver)?.id ?? '');
  if (offered.length < 2) return null;
  const from = explorerMetric(asked?.[0] ?? '');
  const to = explorerMetric(asked?.[1] ?? '');
  const answer = from && to ? comparePair(history, from, to, dates) : null;
  /** @param {string} label @param {string} value @param {(id:string)=>void} change @param {string} other */
  const pick = (label, value, change, other) => (
    <select
      aria-label={label}
      className="cl-field"
      value={value}
      onChange={(event) => change(event.target.value)}
    >
      {offered
        .filter(({ id }) => id !== other)
        .map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
    </select>
  );
  return (
    <Panel id="own-pair" title="Check a pair yourself">
      <form
        className="hx-ask"
        onSubmit={(event) => {
          event.preventDefault();
          setAsked([driver, outcome]);
        }}
      >
        <span>Does</span>
        {pick('First metric', driver, setFirst, outcome)}
        <span>go with</span>
        {pick('Second metric', outcome, setSecond, driver)}
        <button type="submit" className="cl-btn-primary">
          Compare my days
        </button>
      </form>
      <div role="status" className="flex flex-col gap-4">
        {from &&
          to &&
          (answer ? (
            <>
              <p className="hx-finding">
                {answer.clear ? (
                  <RichText text={answer.text} />
                ) : (
                  `Nothing clear between ${inSentence(from)} and ${inSentence(to)} in ${answer.days} days.`
                )}
              </p>
              <DotStrips metric={to} sides={answer.sides} />
              <p className="cl-small m-0">
                {answer.basis} You chose this pair, and with many pairs to try, one can look clear
                by chance.
              </p>
            </>
          ) : (
            <p className="m-0">
              Not enough days with both {inSentence(from)} and {inSentence(to)} that differ to
              compare them.
            </p>
          ))}
      </div>
      <p className="cl-small m-0">Needs at least {pairNeeds} days with both.</p>
    </Panel>
  );
}
