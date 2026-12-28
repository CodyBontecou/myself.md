import { useEffect, useState } from 'react';
import { brand } from './brand.js';
import { appShown, onlyApp } from './scope.js';
import { addDays, fillDays, metrics, notYet, strandMetrics } from './source.js';
import { comingSoon } from './destinations.js';
import {
  AppPill,
  Avatar,
  audienceName,
  sharedLabel,
  shortDay,
  Bars,
  CloudLink,
  Dot,
  PageHeader,
  Panel,
  PrimaryLink,
  Skeleton,
  StorageMeter,
  ago,
  apps,
  failure,
  formatMinutes,
} from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').RangeId} RangeId */
/** @typedef {import('./source.js').Series} Series */
/** @typedef {{series:Series[],cloud:import('./source.js').CloudApps,shares:import('./source.js').Shares,sharedWithMe:import('./synthetic-sharing.js').Incoming[],insights:import('./source.js').InsightList}} MeData */

const ranges = /** @type {const} */ ([
  { id: '7d', label: '7 days', days: 7, heading: 'Your last 7 days' },
  { id: '30d', label: '30 days', days: 30, heading: 'Your last 30 days' },
  { id: '1y', label: '1 year', days: 365, heading: 'Your last year' },
  { id: 'all', label: 'All', days: null, heading: 'All your history' },
]);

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
    strandMetrics
      .filter((strand) => appShown(strand.app))
      .map(async (strand) => {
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
        title="Me"
        description={
          brand.key === 'myselfmd'
            ? 'Everything Health.md, Whereday and screentime.md uploaded, in one place. Only you see this page.'
            : `Everything ${brand.name} uploaded, in one place. Only you see this page.`
        }
        action={
          <div role="group" aria-label="Range" className="cl-seg">
            {ranges.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={item.id === range}
                onClick={() => setRange(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        }
      />
      {error ? (
        <p role="alert" className="m-0 text-destructive">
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
          <Panel
            id="strands"
            title={
              selected.days
                ? selected.heading
                : `${selected.heading}, since ${new Date(`${viewer.since}T00:00:00Z`).toLocaleDateString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' })}`
            }
            action={
              onlyApp ? null : (
                <CloudLink href="/dashboard/across">Line them up in Across apps</CloudLink>
              )
            }
            className="gap-[18px]"
          >
            {globalThis.HEALTHMD_WEB && !loaded ? (
              <Skeleton label="Loading your numbers…" variant="strands" />
            ) : null}
            {data.series.map((series) => {
              const color = apps[series.app].color;
              const mean = average(series);
              const { bars, unit } = bucket(series.days);
              // Nothing stored and no device connected: in the family beta, Whereday and
              // screentime.md start like this (owner, 2026-12-24).
              const unplugged =
                mean === null &&
                !data.cloud.apps.some((entry) => entry.app === series.app) &&
                !data.cloud.pending_connections.some((item) => item.app === series.app);
              return (
                <div key={series.metric} className="flex flex-wrap items-center gap-x-6 gap-y-4">
                  <div className="flex flex-[0_0_200px] flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <Dot color={color} />
                      <span className="font-medium">{series.label}</span>
                    </div>
                    <span className="text-[13px] text-muted-foreground">
                      {apps[series.app].name}
                    </span>
                    <span className="text-[28px] leading-tight font-bold tracking-[-0.02em]">
                      {series.unavailable
                        ? 'Not yet'
                        : unplugged
                          ? 'Not connected'
                          : mean === null
                            ? 'No data'
                            : formatMinutes(mean)}
                    </span>
                    <span className="text-[13px] text-muted-foreground">
                      {series.unavailable
                        ? 'this daily number isn’t available yet'
                        : unplugged
                          ? comingSoon(series.app)
                            ? `${apps[series.app].name} joins soon`
                            : 'connect it in Apps and storage'
                          : mean === null
                            ? 'nothing uploaded in this range'
                            : `average a ${series.per}`}
                    </span>
                  </div>
                  {!unplugged && (
                    <Bars
                      values={bars}
                      color={color}
                      label={`${series.label} ${unit === 'day' ? `each ${series.per}` : `averaged by ${unit}`}, ${selected.heading.toLowerCase()}. Gaps are days with no data.`}
                    />
                  )}
                </div>
              );
            })}
          </Panel>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-4">
            {insightsOn && (
              <Panel
                id="insights"
                title="This week's insights"
                action={<CloudLink href="/dashboard/agents">All insights</CloudLink>}
              >
                {data.insights.insights.length ? (
                  data.insights.insights.map((insight, index) => (
                    <article
                      key={insight.id}
                      className={`flex flex-col gap-1.5 ${index < data.insights.insights.length - 1 ? 'border-b border-border pb-3.5' : ''}`}
                    >
                      <div className="flex flex-wrap gap-1.5">
                        {insight.apps.filter(appShown).map((app) => (
                          <AppPill key={app} app={app} />
                        ))}
                      </div>
                      <p className="m-0 text-sm text-pretty">{insight.text}</p>
                      <span className="text-[13px] text-muted-foreground">{insight.basis}</span>
                    </article>
                  ))
                ) : (
                  <p className="m-0 text-secondary-foreground">
                    No insights yet. They arrive every Monday.
                  </p>
                )}
                {data.insights.insights.length ? (
                  <p className="m-0 text-[13px] text-muted-foreground">{data.insights.note}</p>
                ) : null}
              </Panel>
            )}
            <Panel
              id="uploads"
              title="Uploading from"
              action={<CloudLink href="/dashboard/apps">Apps and storage</CloudLink>}
            >
              {data.cloud.apps
                .filter((entry) => appShown(entry.app))
                .map((entry) => {
                  const live = entry.connections.filter((item) => !item.disconnected_at);
                  const latest = live.reduce(
                    (newest, item) =>
                      item.last_upload_at && item.last_upload_at > newest
                        ? item.last_upload_at
                        : newest,
                    '',
                  );
                  const failing = live.find((item) => item.last_failure);
                  return (
                    <div key={entry.app} className="flex min-h-11 items-center gap-3">
                      <Dot color={apps[entry.app].color} />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="font-medium">{apps[entry.app].name}</span>
                        <span className="text-[13px] text-muted-foreground">
                          {live.length
                            ? live.map((item) => item.device_name).join(' · ')
                            : 'Not sending'}
                        </span>
                      </div>
                      <span
                        className={`font-mono text-[13px] ${failing ? 'text-cl-warning' : 'text-secondary-foreground'}`}
                      >
                        {failing?.last_failure
                          ? failure(failing.last_failure.reason, entry.app).short
                          : latest
                            ? ago(latest, source.now)
                            : 'Never'}
                      </span>
                    </div>
                  );
                })}
              <StorageMeter overview={data.cloud} className="border-t border-border pt-2" />
            </Panel>
            <Panel
              id="sharing"
              title="Sharing"
              action={<CloudLink href="/dashboard/sharing">Manage</CloudLink>}
            >
              <p className="m-0 text-secondary-foreground">{sharingSummary(data)}</p>
              {data.shares.shares.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {data.shares.shares.map((share) => {
                    const name = audienceName(share.audience);
                    return (
                      <span
                        key={share.share_id}
                        className="flex items-center gap-1.5 rounded-full border border-border py-1 pr-2.5 pl-1"
                      >
                        <Avatar initial={name.slice(0, 1)} />
                        {name} · {sharedLabel(share, data.shares.categories)}
                        {share.intent.until && ` until ${shortDay(share.intent.until)}`}
                      </span>
                    );
                  })}
                </div>
              )}
              <PrimaryLink href="/dashboard/sharing/new">Share something</PrimaryLink>
            </Panel>
          </div>
        </>
      )}
    </>
  );
}

/** @param {MeData} data */
function sharingSummary(data) {
  const family = data.shares.shares.some((share) => share.audience.type === 'family');
  const persons = data.shares.shares.filter((share) => share.audience.type === 'person').length;
  const out = [
    family ? 'your family' : '',
    persons ? `${persons} other ${persons === 1 ? 'person' : 'people'}` : '',
  ]
    .filter(Boolean)
    .join(' and ');
  const incoming = data.sharedWithMe.length;
  return `${out ? `You share with ${out}.` : 'You share nothing yet.'} ${
    incoming
      ? `${incoming} ${incoming === 1 ? 'person shares' : 'people share'} with you.`
      : 'Nobody shares with you yet.'
  }`;
}
