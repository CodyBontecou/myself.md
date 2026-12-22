import { useEffect, useState } from 'react';
import { addDays, strandMetrics } from './source.js';
import {
  AppPill,
  Bars,
  CloudLink,
  Dot,
  PageHeader,
  Panel,
  PrimaryLink,
  ago,
  apps,
  formatBytes,
  formatMinutes,
} from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').RangeId} RangeId */
/** @typedef {import('./source.js').Series} Series */
/** @typedef {{series:Series[],uploads:import('./source.js').Uploads,sharesOut:import('./source.js').OutgoingShare[],sharedWithMe:import('./source.js').IncomingShare[],insights:import('./source.js').Insight[]}} MeData */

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

/** @param {Series} series */
function average(series) {
  const known = series.days.flatMap((entry) => (entry.value === null ? [] : [entry.value]));
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}

/** @param {{source:CloudSource,viewer:import('./source.js').Viewer}} props */
export function MePage({ source, viewer }) {
  const [range, setRange] = useState(/** @type {RangeId} */ ('30d'));
  const [data, setData] = useState(/** @type {MeData|null} */ (null));
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const selected = ranges.find((item) => item.id === range) ?? ranges[1];
    const start = selected.days ? addDays(source.today, 1 - selected.days) : viewer.since;
    Promise.all([
      Promise.all(
        strandMetrics.map((item) =>
          source.series({ owner: viewer.id, metric: item.metric, start, end: source.today }),
        ),
      ),
      source.uploads(),
      source.sharesOut(),
      source.sharedWithMe(),
      source.insights({ limit: 2 }),
    ])
      .then(([series, uploads, sharesOut, sharedWithMe, insights]) => {
        if (active) setData({ series, uploads, sharesOut, sharedWithMe, insights });
        return undefined;
      })
      .catch(() => {
        if (active) setError('Your data could not be loaded. Reload the page to try again.');
      });
    return () => {
      active = false;
    };
  }, [source, viewer, range]);
  const selected = ranges.find((item) => item.id === range) ?? ranges[1];
  return (
    <>
      <PageHeader
        title="Me"
        description="Everything Health.md, Whereday and screentime.md uploaded, in one place. Only you see this page."
        action={
          <div
            role="group"
            aria-label="Range"
            className="flex gap-0.5 rounded-lg border border-border bg-card p-[3px]"
          >
            {ranges.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={item.id === range}
                onClick={() => setRange(item.id)}
                className={`min-h-8 rounded-md px-3 ${
                  item.id === range
                    ? 'bg-[#242424] text-[#fafafa]'
                    : 'text-[#aaaaaa] hover:text-white'
                }`}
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
      ) : !data ? (
        <p role="status" className="m-0 text-[#aaaaaa]">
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
            action={<CloudLink href="/cloud/across">Line them up in Across apps</CloudLink>}
            className="gap-[18px]"
          >
            {data.series.map((series) => {
              const color = apps[series.app].color;
              const mean = average(series);
              const { bars, unit } = bucket(series.days);
              return (
                <div key={series.metric} className="flex flex-wrap items-center gap-x-6 gap-y-4">
                  <div className="flex flex-[0_0_200px] flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <Dot color={color} />
                      <span className="font-medium">{series.label}</span>
                    </div>
                    <span className="text-xs text-[#9a9a9a]">{apps[series.app].name}</span>
                    <span className="font-mono text-xl font-medium">
                      {mean === null ? 'No data' : formatMinutes(mean)}
                    </span>
                    <span className="text-xs text-[#9a9a9a]">
                      {mean === null ? 'nothing uploaded in this range' : `average a ${series.per}`}
                    </span>
                  </div>
                  <Bars
                    values={bars}
                    color={color}
                    label={`${series.label} ${unit === 'day' ? `each ${series.per}` : `averaged by ${unit}`}, ${selected.heading.toLowerCase()}. Gaps are days with no data.`}
                  />
                </div>
              );
            })}
          </Panel>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-4">
            <Panel
              id="insights"
              title="This week's insights"
              action={<CloudLink href="/cloud/agents">All insights</CloudLink>}
            >
              {data.insights.length ? (
                data.insights.map((insight, index) => (
                  <article
                    key={insight.id}
                    className={`flex flex-col gap-1.5 ${index < data.insights.length - 1 ? 'border-b border-border pb-3.5' : ''}`}
                  >
                    <div className="flex flex-wrap gap-1.5">
                      {insight.apps.map((app) => (
                        <AppPill key={app} app={app} />
                      ))}
                    </div>
                    <p className="m-0 text-sm text-pretty">{insight.text}</p>
                    <span className="text-xs text-[#9a9a9a]">{insight.basis}</span>
                  </article>
                ))
              ) : (
                <p className="m-0 text-[#bcbcbc]">No insights yet. They arrive every Monday.</p>
              )}
            </Panel>
            <Panel
              id="uploads"
              title="Uploading from"
              action={<CloudLink href="/cloud/apps">Apps and storage</CloudLink>}
            >
              {data.uploads.apps.map((entry) => {
                const latest = entry.devices.reduce(
                  (newest, device) => (device.lastUploadAt > newest ? device.lastUploadAt : newest),
                  '',
                );
                const failing = entry.devices.find((device) => device.status !== 'ok');
                return (
                  <div key={entry.app} className="flex min-h-11 items-center gap-3">
                    <Dot color={apps[entry.app].color} />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="font-medium">{apps[entry.app].name}</span>
                      <span className="text-xs text-[#9a9a9a]">
                        {entry.devices.map((device) => device.name).join(' · ')}
                      </span>
                    </div>
                    <span
                      className={`font-mono text-xs ${failing ? 'text-[#f0b36a]' : 'text-[#bcbcbc]'}`}
                    >
                      {failing
                        ? failing.status === 'signed_out'
                          ? 'Signed out'
                          : 'Storage full'
                        : latest
                          ? ago(latest, source.now)
                          : 'Never'}
                    </span>
                  </div>
                );
              })}
              <div className="flex flex-col gap-1.5 border-t border-border pt-2">
                <div className="flex justify-between gap-3">
                  <span className="text-[#aaaaaa]">Storage</span>
                  <span className="font-mono text-xs">
                    {formatBytes(data.uploads.usedBytes)} of{' '}
                    {data.uploads.includedBytes === null
                      ? '[INCLUDED STORAGE]'
                      : formatBytes(data.uploads.includedBytes)}
                  </span>
                </div>
                {data.uploads.includedBytes !== null && (
                  <div aria-hidden="true" className="h-1.5 rounded-sm bg-[#242424]">
                    <div
                      className="h-1.5 rounded-sm bg-[#ededed]"
                      style={{
                        width: `${Math.min(100, (data.uploads.usedBytes / data.uploads.includedBytes) * 100)}%`,
                      }}
                    />
                  </div>
                )}
              </div>
            </Panel>
            <Panel
              id="sharing"
              title="Sharing"
              action={<CloudLink href="/cloud/sharing">Manage</CloudLink>}
            >
              <p className="m-0 text-[#bcbcbc]">{sharingSummary(data)}</p>
              {data.sharesOut.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {data.sharesOut.map((share) => {
                    const name =
                      share.audience.type === 'family' ? 'Family' : share.audience.person.name;
                    return (
                      <span
                        key={share.id}
                        className="flex items-center gap-1.5 rounded-full border border-border py-1 pr-2.5 pl-1"
                      >
                        <span
                          aria-hidden="true"
                          className="flex size-[22px] items-center justify-center rounded-full bg-[#242424] text-[11px]"
                        >
                          {name.slice(0, 1)}
                        </span>
                        {name} · {share.categories.join(', ')}
                        {share.expiresAt &&
                          ` until ${new Date(share.expiresAt).toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`}
                      </span>
                    );
                  })}
                </div>
              )}
              <PrimaryLink href="/cloud/sharing/new">Share something</PrimaryLink>
            </Panel>
          </div>
        </>
      )}
    </>
  );
}

/** @param {MeData} data */
function sharingSummary(data) {
  const family = data.sharesOut.some((share) => share.audience.type === 'family');
  const persons = data.sharesOut.filter((share) => share.audience.type === 'person').length;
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
