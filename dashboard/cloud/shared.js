import { useEffect, useState } from 'react';
import { appShown, otherDataOn } from './scope.js';
import { buttonClass } from './dialog.js';
import { addDays, fillDays, metrics, notYet } from './source.js';
import {
  Avatar,
  Bars,
  CloudLink,
  PageHeader,
  Panel,
  apps,
  formatValue,
  shortDay,
  takeFlash,
} from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./synthetic-sharing.js').Incoming} Incoming */
/** @typedef {import('./source.js').Shares['categories']} Categories */
/** @typedef {{metric:(typeof metrics)[number],days:import('./source.js').DayValue[]}} Card */

const days = 14;

/** "Sleep, steps until Jan 31". @param {Incoming} owner @param {Categories} categories */
function sharedSummary(owner, categories) {
  const on = categories.filter((c) => owner.categories[c.id] !== 'off').map((c) => c.label);
  // Shared data this host doesn't show (scope.js) is still shared: named as other data.
  if (otherDataOn(owner.categories)) on.push('other data');
  const text = on
    .join(', ')
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());
  return `${text || 'Nothing right now'}${owner.expires ? ` until ${shortDay(owner.expires)}` : ''}`;
}

/** @param {Incoming} owner */
function viaText(owner) {
  const via =
    owner.via.length === 2
      ? 'Shares with you directly and through the family'
      : owner.via[0] === 'family'
        ? 'Through the family'
        : 'Shares with you directly';
  return `${via}${owner.expires ? ` · until ${shortDay(owner.expires)}` : ''}`;
}

/** @param {{source:CloudSource,today:string}} props */
export function SharedPage({ source, today }) {
  const [owners, setOwners] = useState(/** @type {Incoming[]|null} */ (null));
  const [categories, setCategories] = useState(/** @type {Categories} */ ([]));
  const [picked, setPicked] = useState(
    () => new URLSearchParams(location.search).get('person') ?? '',
  );
  const [cards, setCards] = useState(/** @type {Card[]|null} */ (null));
  const [showHidden, setShowHidden] = useState(false);
  const [notice, setNotice] = useState(takeFlash);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    Promise.all([source.sharedWithMe(), source.shares()])
      .then(([incoming, shares]) => {
        if (!active) return undefined;
        setOwners(incoming.owners);
        setCategories(shares.categories);
        return undefined;
      })
      .catch(() => {
        if (active)
          setError('What people share with you could not be loaded. Reload to try again.');
      });
    return () => {
      active = false;
    };
  }, [source]);
  const visible = owners?.filter((owner) => !owner.hidden) ?? [];
  const hidden = owners?.filter((owner) => owner.hidden) ?? [];
  const selected = owners?.find((owner) => owner.person.id === picked) ?? visible[0] ?? null;
  useEffect(() => {
    if (!selected) return undefined;
    let active = true;
    const start = addDays(today, 1 - days);
    const chartable = metrics.filter(
      (item) =>
        appShown(item.app) && selected.categories[item.category] !== 'off' && !notYet(source, item),
    );
    Promise.all(
      chartable.map(async (metric) => {
        const response = await source.series({
          metric: metric.metric,
          owners: [selected.person.id],
          start,
          end: today,
        });
        return { metric, days: fillDays(response.series[0]?.days ?? [], start, today) };
      }),
    )
      .then((result) => {
        if (active) setCards(result);
        return undefined;
      })
      .catch(() => {
        if (active) setCards([]);
      });
    return () => {
      active = false;
      setCards(null);
    };
  }, [source, today, selected]);
  const setHidden = async (/** @type {Incoming} */ owner, /** @type {boolean} */ value) => {
    await source.setHidden(owner.person.id, value);
    setOwners((current) =>
      (current ?? []).map((item) =>
        item.person.id === owner.person.id ? Object.assign({}, item, { hidden: value }) : item,
      ),
    );
    const name = owner.person.name ?? 'Someone';
    setNotice(
      value
        ? `${name} is hidden from your view. They aren’t told, and nothing they share changes.`
        : `${name} is back in your view.`,
    );
    if (value) setPicked('');
  };
  const header = (
    <PageHeader
      title="Shared with me"
      description="People who chose to share some of their data with you. You only ever see the parts they picked."
    />
  );
  if (error || !owners)
    return (
      <>
        {header}
        <p
          role={error ? 'alert' : 'status'}
          className={`m-0 ${error ? 'text-destructive' : 'text-muted-foreground'}`}
        >
          {error || 'Loading…'}
        </p>
      </>
    );
  const off = selected ? categories.filter((c) => selected.categories[c.id] === 'off') : [];
  const unchartable = selected
    ? categories.filter(
        (c) =>
          selected.categories[c.id] !== 'off' &&
          !metrics.some(
            (item) => item.category === c.id && appShown(item.app) && !notYet(source, item),
          ),
      )
    : [];
  const name = selected?.person.name ?? 'Someone';
  return (
    <>
      {header}
      {notice && (
        <p role="status" className="m-0 cl-card rounded-2xl px-3.5 py-2.5">
          {notice}
        </p>
      )}
      {visible.length === 0 && !selected ? (
        <Panel id="nobody" title="Nobody shares with you yet">
          <p className="m-0 text-secondary-foreground">
            When someone shares with you, or accepts your family invite, what they pick shows up
            here.
          </p>
        </Panel>
      ) : (
        <div className="flex flex-wrap items-start gap-4">
          <nav aria-label="People" className="flex min-w-0 flex-[1_1_260px] flex-col gap-2">
            {[...visible, ...(showHidden || selected?.hidden ? hidden : [])].map((owner) => {
              const on = owner.person.id === selected?.person.id;
              return (
                <button
                  key={owner.person.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPicked(owner.person.id)}
                  className={`flex min-h-[60px] items-center gap-3 rounded-2xl border px-3 py-2.5 text-left ${on ? 'border-primary bg-accent' : 'border-border bg-card hover:border-input'}`}
                >
                  <Avatar initial={owner.person.initial} size="md" />
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">
                      {owner.person.name ?? 'Someone'}
                      {owner.hidden && <span className="text-muted-foreground"> · hidden</span>}
                    </span>
                    <span className="text-[13px] text-muted-foreground">
                      {sharedSummary(owner, categories)}
                    </span>
                  </span>
                </button>
              );
            })}
            {hidden.length > 0 && (
              <button
                type="button"
                aria-expanded={showHidden}
                className="cl-link self-start"
                onClick={() => setShowHidden((value) => !value)}
              >
                {showHidden ? 'Hide' : 'Show'} {hidden.length} hidden
              </button>
            )}
          </nav>
          {selected && (
            <section
              aria-labelledby="person"
              className="flex min-w-0 flex-[999_1_560px] flex-col gap-[18px] cl-card p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex flex-col gap-0.5">
                  <h2 id="person" className="m-0 text-[20px] font-semibold">
                    {name}
                  </h2>
                  <span className="text-muted-foreground">{viaText(selected)}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <CloudLink
                    href={`/dashboard/compare?with=${encodeURIComponent(selected.person.id)}`}
                    className={`${buttonClass} no-underline`}
                  >
                    Compare with me
                  </CloudLink>
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => void setHidden(selected, !selected.hidden)}
                  >
                    {selected.hidden ? 'Show in my view' : 'Hide from my view'}
                  </button>
                </div>
              </div>
              {!cards ? (
                <p role="status" className="m-0 text-muted-foreground">
                  Loading {name}’s data…
                </p>
              ) : (
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-3">
                  {cards.map(({ metric, days: values }) => {
                    const known = values.flatMap((entry) =>
                      entry.value === null ? [] : [entry.value],
                    );
                    const mean = known.length
                      ? known.reduce((sum, value) => sum + value, 0) / known.length
                      : null;
                    return (
                      <div
                        key={metric.metric}
                        className="flex flex-col gap-2 rounded-2xl border border-border p-3.5"
                      >
                        <div className="flex justify-between gap-2">
                          <span className="font-medium">{metric.label}</span>
                          <span className="text-[13px] text-muted-foreground">
                            {apps[metric.app].name}
                          </span>
                        </div>
                        <span className="text-[24px] leading-tight font-bold tracking-[-0.02em]">
                          {mean === null ? 'No data' : formatValue(mean, metric.unit)}
                        </span>
                        <span className="-mt-2 text-[13px] text-muted-foreground">
                          {mean === null
                            ? `nothing uploaded in the last ${days} days`
                            : `average a ${metric.per}, last ${days} days`}
                        </span>
                        <div className="flex">
                          <Bars
                            values={values.map((entry) => ({
                              key: entry.date,
                              value: entry.value,
                            }))}
                            color={apps[metric.app].color}
                            label={`${name}’s ${metric.label.toLowerCase()} for ${days} ${metric.per === 'night' ? 'nights' : 'days'}. Gaps are days with no data.`}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              {unchartable.length > 0 && (
                <p className="m-0 text-secondary-foreground">
                  Also shared with you: {unchartable.map((c) => c.label.toLowerCase()).join(', ')}.
                  Ask your assistant about it; these have no daily chart yet.
                </p>
              )}
              <div className="flex flex-col gap-1.5 border-t border-border pt-3">
                <span className="text-[13px] text-muted-foreground">Not shared with you</span>
                <span className="text-secondary-foreground">
                  {off.length
                    ? `${off.map((c) => c.label).join(', ')}.`
                    : `${name} shares every category with you.`}
                </span>
              </div>
            </section>
          )}
        </div>
      )}
    </>
  );
}
