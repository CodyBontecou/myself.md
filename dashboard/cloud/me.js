import { useEffect, useState } from 'react';
import { appShown, onlyApp } from './scope.js';
import { addDays, fillDays, metrics, notYet, strandMetrics } from './source.js';
import { comingSoon } from './destinations.js';
import {
  AppPill,
  Bars,
  CloudLink,
  PageHeader,
  Panel,
  PrimaryLink,
  Skeleton,
  ago,
  apps,
  audienceName,
  failure,
  formatBytes,
  formatValue,
  listed,
  longDay,
  sharedLabel,
  shortDay,
} from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').RangeId} RangeId */
/** @typedef {import('./source.js').Series} Series */
/** @typedef {{series:Series[],cloud:import('./source.js').CloudApps,shares:import('./source.js').Shares,sharedWithMe:import('./synthetic-sharing.js').Incoming[],insights:import('./source.js').InsightList}} MeData */

const ranges = /** @type {const} */ ([
  { id: '7d', label: 'the last 7 days', days: 7 },
  { id: '30d', label: 'the last 30 days', days: 30 },
  { id: '1y', label: 'the last year', days: 365 },
  { id: 'all', label: 'all history', days: null },
]);

/** The measures on Me: one per app, or on a one-app host every daily number of that app. */
const shownMetrics = onlyApp ? metrics.filter((item) => appShown(item.app)) : strandMetrics;

/** How the opening sentence says a daily average: words before and after the highlighted value.
 * @type {Record<string, [string, string]>} */
const phrases = {
  'health.sleep_minutes': ['slept', 'a night'],
  'health.steps': ['walked', 'a day'],
  time_away_from_home: ['were away from home', 'a day'],
  screen_time_total: ['spent', 'a day on screens'],
  'screentime.late_phone_minutes': ['used your phone', 'a night after 11 pm'],
};

/** "7 h 01 min", "7,680 steps". @param {Series} series @param {number} value */
const amount = (series, value) =>
  `${formatValue(value, series.unit)}${series.metric === 'health.steps' ? ' steps' : ''}`;

/**
 * Average days into at most 60 bars, newest last. A bar with no known day stays a gap.
 * @param {import('./source.js').DayValue[]} days
 */
function bucket(days) {
  const size = days.length <= 60 ? 1 : days.length <= 400 ? 7 : 30;
  /** @type {{key:string,value:number|null}[]} */
  const bars = [];
  for (let end = days.length; end > 0; end -= size) {
    const known = days
      .slice(Math.max(0, end - size), end)
      .flatMap((entry) => (entry.value === null ? [] : [entry.value]));
    bars.unshift({
      key: days[end - 1]?.date ?? String(end),
      value: known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null,
    });
  }
  return { bars, unit: size === 1 ? 'day' : size === 7 ? 'week' : 'month' };
}

/** Me's strands for the range starting `start`, one series request per app this host shows.
 * @param {CloudSource} source @param {string} start @returns {Promise<Series[]>} */
function loadStrands(source, start) {
  return Promise.all(
    // Another brand's host shows its own app only (Health.md on cloud.healthmd.app).
    shownMetrics.map(async (strand) => {
      // Live screen time has no daily total yet: late phone use stands in for it.
      const item =
        notYet(source, strand) && strand.app === 'screentime_md'
          ? (metrics.find((m) => m.metric === 'screentime.late_phone_minutes') ?? strand)
          : strand;
      if (notYet(source, item))
        return Object.assign(
          { owner: null, days: fillDays([], start, source.today), unavailable: true },
          item,
        );
      const response = await source.series({
        metric: item.metric,
        owners: [null],
        start,
        end: source.today,
      });
      return Object.assign(
        { owner: null, days: fillDays(response.series[0]?.days ?? [], start, source.today) },
        item,
      );
    }),
  );
}

/** Strands started before Me mounted, by source: used once, for the same start day. */
const warm = /** @type {WeakMap<CloudSource,{start:string,strands:Promise<Series[]>}>} */ (
  new WeakMap()
);

/** Start Me's default range (30 days) while the shell still loads the viewer and permission, so
 * the slow series request runs alongside them instead of after. @param {CloudSource} source */
export function warmMe(source) {
  const start = addDays(source.today, -29);
  const strands = loadStrands(source, start);
  // Me reports a failure when it takes the promise; nothing is unhandled meanwhile.
  strands.catch(() => undefined);
  warm.set(source, { start, strands });
}

/** @param {CloudSource} source @param {string} start */
function takeWarm(source, start) {
  const entry = warm.get(source);
  warm.delete(source);
  return entry?.start === start ? entry.strands : null;
}

/** @param {Series} series */
function average(series) {
  const known = series.days.flatMap((entry) => (entry.value === null ? [] : [entry.value]));
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}

/** `insights`: weekly insights are on (the server's flag; off for now, owner 2026-12-24).
 * @param {{source:CloudSource,viewer:import('./source.js').Viewer,insights:boolean}} props */
export function MePage({ source, viewer, insights: insightsOn }) {
  const [range, setRange] = useState(/** @type {RangeId} */ ('30d'));
  const [rest, setRest] = useState(/** @type {Omit<MeData,'series'>|null} */ (null));
  const [error, setError] = useState('');
  // Series by the range it was loaded for: Health.md shows a skeleton until the current one is in.
  const [strands, setStrands] = useState(
    /** @type {{range:RangeId,series:Series[]}|null} */ (null),
  );
  useEffect(() => {
    let active = true;
    const selected = ranges.find((item) => item.id === range) ?? ranges[1];
    const start = selected.days ? addDays(source.today, 1 - selected.days) : viewer.since;
    // Series is the slow request: the rest of Me shows without waiting for it (Health.md).
    (takeWarm(source, start) ?? loadStrands(source, start))
      .then((value) => {
        if (active) setStrands({ range, series: value });
        return undefined;
      })
      .catch(() => {
        if (active) setError('Your data could not be loaded. Reload the page to try again.');
      });
    Promise.all([
      source.apps(),
      source.shares(),
      source.sharedWithMe(),
      // Insights are extra: if they fail, the rest of Me still shows.
      insightsOn
        ? source.insights({ limit: 2 }).catch(() => ({ insights: [], note: '' }))
        : { insights: [], note: '' },
    ])
      .then(([cloud, shares, sharedWithMe, insights]) => {
        if (active)
          setRest({
            cloud,
            shares,
            sharedWithMe: sharedWithMe.owners.filter((owner) => !owner.hidden),
            insights,
          });
        return undefined;
      })
      .catch(() => {
        if (active) setError('Your data could not be loaded. Reload the page to try again.');
      });
    return () => {
      active = false;
    };
  }, [source, viewer, range, insightsOn]);
  // myself.md waits for everything and keeps the last range's numbers until the new ones are in,
  // as before; Health.md shows the cards while series loads.
  const loaded = globalThis.HEALTHMD_WEB
    ? strands?.range === range
      ? strands.series
      : null
    : (strands?.series ?? null);
  const data =
    rest && (globalThis.HEALTHMD_WEB || loaded) ? { ...rest, series: loaded ?? [] } : null;
  const selected = ranges.find((item) => item.id === range) ?? ranges[1];
  return (
    <>
      <PageHeader
        title={longDay(source.today)}
        description={
          data ? (
            <Summary data={data} range={selected.label} now={source.now} />
          ) : (
            'Your day in a note.'
          )
        }
        action={
          <label className="flex flex-wrap items-center gap-2.5">
            Show
            <select
              className="cl-field font-medium"
              value={range}
              onChange={(event) => setRange(/** @type {RangeId} */ (event.target.value))}
            >
              {ranges.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        }
      />
      {error ? (
        <p role="alert" className="cl-problem">
          {error}
        </p>
      ) : globalThis.HEALTHMD_WEB && !data ? (
        <Skeleton label="Loading your data…" variant="me" />
      ) : !data ? (
        <p role="status" className="m-0 text-muted-foreground">
          Loading your data…
        </p>
      ) : (
        <>
          {globalThis.HEALTHMD_WEB && !loaded ? (
            <Skeleton label="Loading your numbers…" variant="strands" />
          ) : null}
          {data.series.map((series) => (
            <Measure key={series.metric} series={series} range={selected.label} data={data} />
          ))}
          {!onlyApp && (
            <p className="m-0">
              <CloudLink href="/dashboard/across">Line them up in Across apps</CloudLink>
            </p>
          )}
          {insightsOn && (
            <Panel
              id="insights"
              title="This week's insights"
              action={<CloudLink href="/dashboard/agents">All insights</CloudLink>}
            >
              {data.insights.insights.length ? (
                <>
                  {data.insights.insights.map((insight) => (
                    <article key={insight.id} className="flex flex-col gap-1.5">
                      <p className="m-0 text-pretty">{insight.text}</p>
                      <span className="cl-small flex flex-wrap items-center gap-1.5">
                        {insight.apps.filter(appShown).map((app) => (
                          <AppPill key={app} app={app} />
                        ))}
                        {insight.basis}
                      </span>
                    </article>
                  ))}
                  <p className="cl-small m-0">{data.insights.note}</p>
                </>
              ) : (
                <p className="m-0">No insights yet. They arrive every Monday.</p>
              )}
            </Panel>
          )}
          <Panel id="sharing" title="Who can see this">
            {data.shares.shares.length > 0 ? (
              <ul className="cl-notes">
                {data.shares.shares.map((share) => {
                  const name = audienceName(share.audience);
                  return (
                    <li key={share.share_id}>
                      <span>
                        <b>{name}</b> sees {sharedLabel(share, data.shares.categories)}
                        {share.intent.until && ` until ${shortDay(share.intent.until)}`}.
                      </span>
                      <CloudLink href={`/dashboard/sharing/new?share=${share.share_id}`}>
                        Edit<span className="sr-only"> what {name} sees</span>
                      </CloudLink>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="m-0">Only you. You share nothing yet.</p>
            )}
            {data.sharedWithMe.length > 0 && (
              <p className="m-0">
                {listed(data.sharedWithMe.map((item) => item.person.name ?? 'Someone'))}{' '}
                {data.sharedWithMe.length === 1 ? 'shares' : 'share'} with you.{' '}
                <CloudLink href="/dashboard/sharing" className="cl-link min-h-0">
                  See both sides in Sharing
                </CloudLink>
              </p>
            )}
            <PrimaryLink href="/dashboard/sharing/new">Share something</PrimaryLink>
          </Panel>
          <Panel
            id="uploads"
            title="Where it comes from"
            action={<CloudLink href="/dashboard/apps">Apps and storage</CloudLink>}
          >
            <Sources data={data} now={source.now} />
          </Panel>
        </>
      )}
    </>
  );
}

/** The newest upload of the apps shown here, and its device. @param {MeData} data */
function newestUpload(data) {
  return data.cloud.apps
    .filter((entry) => appShown(entry.app))
    .flatMap((entry) => entry.connections)
    .filter((item) => !item.disconnected_at && item.last_upload_at)
    .reduce(
      (newest, item) =>
        !newest || String(item.last_upload_at) > String(newest.last_upload_at) ? item : newest,
      /** @type {import('./source.js').Connection|null} */ (null),
    );
}

/** The day in a sentence or two: the averages, then when data last arrived.
 * @param {{data:MeData,range:string,now:number}} props */
function Summary({ data, range, now }) {
  const known = data.series.flatMap((series) => {
    const mean = average(series);
    const phrase = phrases[series.metric];
    return mean === null || !phrase ? [] : [{ series, mean, phrase }];
  });
  const newest = newestUpload(data);
  return (
    <>
      {known.length ? (
        <>
          You{' '}
          {known.map(({ series, mean, phrase }, index) => (
            <span key={series.metric}>
              {index === 0 ? '' : index === known.length - 1 ? ' and ' : ', '}
              {phrase[0]} <mark>{amount(series, mean)}</mark> {phrase[1]}
              {index === 0
                ? range === 'all history'
                  ? ' over all your history'
                  : ` over ${range}`
                : ''}
            </span>
          ))}
          .
        </>
      ) : (
        `No daily numbers for ${range} yet.`
      )}{' '}
      {newest?.last_upload_at
        ? `Your ${newest.device_name} last sent data ${ago(newest.last_upload_at, now)}.`
        : 'No device has sent anything yet.'}
    </>
  );
}

/** One measure: its average beside the heading, then a bar per day (or week, or month).
 * @param {{series:Series,range:string,data:MeData}} props */
function Measure({ series, range, data }) {
  const mean = average(series);
  const { bars, unit } = bucket(series.days);
  // Nothing stored and no device connected: in the family beta, Whereday and screentime.md start
  // like this (owner, 2026-12-24).
  const unplugged =
    mean === null &&
    !data.cloud.apps.some((entry) => entry.app === series.app) &&
    !data.cloud.pending_connections.some((item) => item.app === series.app);
  const missing = series.unavailable
    ? 'Not yet: this daily number isn’t available yet.'
    : unplugged
      ? comingSoon(series.app)
        ? `Not connected. ${apps[series.app].name} joins soon.`
        : 'Not connected. Connect it in Apps and storage.'
      : mean === null
        ? 'No data: nothing uploaded in this range.'
        : '';
  return (
    <Panel
      id={`measure-${series.metric.replaceAll('.', '-')}`}
      title={series.label}
      action={
        mean === null ? null : (
          <span>
            average {formatValue(mean, series.unit)} a {series.per}
          </span>
        )
      }
    >
      {missing ? (
        <p className="m-0 text-muted-foreground">{missing}</p>
      ) : (
        <Bars
          dates
          values={bars}
          label={`${series.label} ${unit === 'day' ? `each ${series.per}` : `averaged by ${unit}`}, ${range}. Dashed lines are days with no data.`}
        />
      )}
      {!onlyApp && <span className="cl-small">From {apps[series.app].name}</span>}
    </Panel>
  );
}

/** Each device that sends, when it last did, and the storage used.
 * @param {{data:MeData,now:number}} props */
function Sources({ data, now }) {
  const shown = data.cloud.apps.filter((entry) => appShown(entry.app));
  const rows = shown.flatMap((entry) =>
    entry.connections.filter((item) => !item.disconnected_at).map((item) => ({ entry, item })),
  );
  const { used_bytes: used, quota_bytes: quota } = data.cloud.plan;
  return (
    <>
      {rows.length ? (
        <ul className="cl-notes">
          {rows.map(({ entry, item }) => (
            <li key={item.connection_id}>
              <span>
                <b>{item.device_name}</b>
                {onlyApp ? '' : `, ${apps[entry.app].name}`}:{' '}
                {item.last_failure ? (
                  <span className="text-cl-warning">
                    {failure(item.last_failure.reason, entry.app).short}
                  </span>
                ) : item.last_upload_at ? (
                  `sent ${ago(item.last_upload_at, now)}`
                ) : (
                  'nothing sent yet'
                )}
                .
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0">No device is sending right now.</p>
      )}
      <p className="m-0">
        {quota ? `${formatBytes(used)} of ${formatBytes(quota)} used` : `${formatBytes(used)} used`}
        .
      </p>
    </>
  );
}
