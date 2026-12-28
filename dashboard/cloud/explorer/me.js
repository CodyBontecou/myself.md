// Me on the Health.md host (docs/cloud/explorer.md): what stands out from the person's usual, then
// their pinned metrics, then today's note.
import { useEffect, useMemo, useState } from 'react';
import { reversed, sorted } from '../../../core/collections.js';
import { shiftDate } from '../../../core/daily-names.js';
import {
  chartDays,
  daySentences,
  findPatterns,
  inSentence,
  latestDate,
  leading,
  monthDay,
  outside,
  placeText,
  readingOn,
  readingsOn,
  streak,
  usualNeeds,
} from '../../../core/explore.js';
import { explorerMetric, formatMetric, formatRange } from '../../../core/explorer-metrics.js';
import { appShown } from '../scope.js';
import {
  CloudLink,
  PageHeader,
  Panel,
  ago,
  audienceName,
  listed,
  longDay,
  sharedLabel,
  shortDay,
} from '../ui.js';
import { ChartKey, DayChart } from './charts.js';
import { recent, useDaily, useShared } from './data.js';
import {
  NoteBox,
  NothingYet,
  RichText,
  StillReading,
  Waiting,
  dayPath,
  dayWords,
  metricPath,
  useTitle,
} from './parts.js';

/** @typedef {import('../../../core/explore.js').History} History */
/** @typedef {import('../../../core/explore.js').Reading} Reading */

/** The newest day with any number, up to yesterday. @param {History} history @param {string} yesterday */
export function newestDay(history, yesterday) {
  let newest = /** @type {string|null} */ (null);
  for (const days of history.values()) {
    const date = latestDate(days, yesterday);
    if (date && (!newest || date > newest)) newest = date;
  }
  return newest;
}

/** @param {import('./parts.js').PageProps} props */
export function ExplorerMe({ source, explorer }) {
  const { today } = explorer;
  const { daily, history, pending, error } = useDaily(explorer, recent(explorer));
  const { pins } = useShared(explorer);
  useTitle('Me');
  const date = useMemo(() => newestDay(history, shiftDate(today, -1)), [history, today]);
  const words = dayWords(date ?? today, today);
  return (
    <>
      <PageHeader
        title={longDay(today)}
        description={
          date ? <RichText text={daySentences(history, date, words)} /> : 'Your health in a note.'
        }
        action={<LastSent source={source} />}
      />
      {!daily ? (
        <Waiting error={error} />
      ) : !date ? (
        <NothingYet />
      ) : (
        <>
          <StillReading days={pending} />
          <StandsOut explorer={explorer} history={history} date={date} when={words.day} />
          <Panel
            id="pinned"
            title="Pinned"
            action={<CloudLink href="/dashboard/metrics">Change pins</CloudLink>}
          >
            <div className="flex flex-col gap-8">
              {pins.map((id) => (
                <Pinned key={id} id={id} history={history} today={today} />
              ))}
            </div>
            {pins.length ? (
              <p className="cl-small m-0">
                Yesterday’s number, or last night’s, then the last 30 days. Dots are days outside
                your usual range.
              </p>
            ) : (
              <p className="m-0">Nothing pinned. Pin a metric to keep it here.</p>
            )}
            <CloudLink href="/dashboard/metrics">All {daily.metrics.length} metrics</CloudLink>
          </Panel>
        </>
      )}
      <Panel id="today" title="Today">
        <NoteBox
          explorer={explorer}
          date={today}
          label="Add a note"
          placeholder="How are you feeling? What changed?"
        />
      </Panel>
      <WhoSees source={source} />
    </>
  );
}

/** "Your iPhone last sent data 12 min ago." @param {{source:import('../source.js').CloudSource}} props */
function LastSent({ source }) {
  const [text, setText] = useState('');
  useEffect(() => {
    let active = true;
    source
      .apps()
      .then(({ apps }) => {
        const [newest] = sorted(
          apps
            .filter((entry) => appShown(entry.app))
            .flatMap((entry) => entry.connections)
            .flatMap(({ device_name: name, last_upload_at: at, disconnected_at: gone }) =>
              at && !gone ? [{ name, at }] : [],
            ),
          (a, b) => (a.at < b.at ? 1 : -1),
        );
        if (active)
          setText(
            newest
              ? `Your ${newest.name} last sent data ${ago(newest.at, source.now)}.`
              : 'No device is sending data right now.',
          );
        return undefined;
      })
      // Extra: the page stands without it, and Apps and storage says what is wrong.
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [source]);
  return <p className="cl-small m-0 min-h-6">{text}</p>;
}

/** The metric furthest from usual with its season, then what else is worth a look.
 * @param {{explorer:import('./data.js').Explorer, history:History, date:string, when:string}} props */
function StandsOut({ explorer, history, date, when }) {
  const { notes } = useShared(explorer);
  const seen = useMemo(() => {
    const readings = readingsOn(history, date);
    const top = leading(readings);
    return {
      top,
      known: readings.filter(({ usual }) => usual).length,
      row: top ? streak(history, top) : 0,
      others: outside(readings).filter((reading) => reading !== top),
      pattern: findPatterns(history, date).patterns[0],
      chart: top
        ? chartDays(top.metric, history.get(top.metric.id), shiftDate(date, -89), date)
        : [],
    };
  }, [history, date]);
  const { top, known, row, others, pattern, chart } = seen;
  const note = reversed(notes).find(
    (item) => item.date >= shiftDate(date, -6) && item.date < explorer.today,
  );
  const named = others.slice(0, 3).map(({ metric }) => inSentence(metric));
  const more = others.length - named.length;
  return (
    <Panel id="stands-out" title="What stands out">
      {top ? (
        <>
          <p className="m-0">
            <CloudLink href={metricPath(top.metric.id)}>{top.metric.name}</CloudLink>{' '}
            {row > 1 ? (
              <>
                has been {top.place} your usual for <b>{row} days in a row</b>.
              </>
            ) : (
              `was ${placeText(top)}.`
            )}
          </p>
          <DayChart metric={top.metric} days={chart} height={260} />
          <ChartKey />
        </>
      ) : known ? (
        <p className="m-0">
          Nothing did. {when} every metric we could compare, {known} in all, was in your usual
          range.
        </p>
      ) : (
        <p className="m-0">
          Your usual range needs {usualNeeds} days with data. Until then we only show the numbers.
        </p>
      )}
      {(others.length > 0 || pattern || note) && (
        <ul className="cl-notes">
          {others.length > 0 && (
            <li>
              <span>
                {when} your <b>{listed(more > 0 ? [...named, `${more} more`] : named)}</b>{' '}
                {others.length === 1 ? 'was' : 'were'} outside your usual range too.
              </span>
              <CloudLink href={dayPath(date)}>See the day</CloudLink>
            </li>
          )}
          {pattern && (
            <li>
              <span>
                {pattern.text.map((part) =>
                  typeof part === 'string' ? part : <b key={part.mark}>{part.mark}</b>,
                )}
              </span>
              <CloudLink href="/dashboard/patterns">See the pattern</CloudLink>
            </li>
          )}
          {note && (
            <li>
              <span className="hx-written">
                You wrote on {monthDay(note.date)}: “{note.text}”
              </span>
              <CloudLink href="/dashboard/days">Notes</CloudLink>
            </li>
          )}
        </ul>
      )}
    </Panel>
  );
}

/** @param {{id:string, history:History, today:string}} props */
function Pinned({ id, history, today }) {
  const metric = explorerMetric(id);
  const yesterday = shiftDate(today, -1);
  const days = history.get(id);
  const chart = useMemo(
    () => (metric ? chartDays(metric, days, shiftDate(yesterday, -29), yesterday) : []),
    [metric, days, yesterday],
  );
  if (!metric) return null;
  const date = latestDate(days, yesterday);
  const reading = date ? readingOn(history, metric, date) : null;
  return (
    <div className="hx-row">
      <div className="hx-number">
        <CloudLink href={metricPath(id)}>{metric.name}</CloudLink>
        <span className="hx-value">
          {reading ? formatMetric(metric, reading.value) : 'No data'}
        </span>
        <span className="cl-small">{reading && placeLine(reading, yesterday)}</span>
      </div>
      <DayChart metric={metric} days={chart} height={96} plain />
    </div>
  );
}
/** "Above your usual, 53 to 57", with the date when it isn't yesterday's.
 * @param {Reading} reading @param {string} yesterday */
export function placeLine({ metric, date, usual, place }, yesterday) {
  const old = date === yesterday ? '' : `${monthDay(date)}. `;
  if (!usual || !place) return `${old}Not enough days yet`;
  return `${old}${{ above: 'Above', below: 'Below', in: 'In' }[place]} your usual, ${formatRange(metric, usual)}`;
}

/** @param {{source:import('../source.js').CloudSource}} props */
function WhoSees({ source }) {
  const [shares, setShares] = useState(/** @type {import('../source.js').Shares|null} */ (null));
  useEffect(() => {
    let active = true;
    source
      .shares()
      .then((value) => {
        if (active) setShares(value);
        return undefined;
      })
      // The Sharing page says what is wrong.
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [source]);
  return (
    <Panel
      id="sharing"
      title="Who can see this"
      action={<CloudLink href="/dashboard/sharing">Sharing</CloudLink>}
    >
      {shares && (
        <p className="m-0">
          {shares.shares.length ? null : 'Only you. You share nothing yet. '}
          {shares.shares.map((share) => (
            <span key={share.share_id}>
              <b>{audienceName(share.audience)}</b> sees {sharedLabel(share, shares.categories)}
              {share.intent.until && ` until ${shortDay(share.intent.until)}`}.{' '}
            </span>
          ))}
          Your notes aren’t shared with anyone.
        </p>
      )}
    </Panel>
  );
}
