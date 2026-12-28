import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { appShown, otherDataOn } from './scope.js';
import { Confirm, buttonClass, dangerClass } from './dialog.js';
import { addDays, fillDays, metrics, notYet } from './source.js';
import {
  Bars,
  CloudLink,
  PageHeader,
  Panel,
  PrimaryLink,
  audienceName,
  formatValue,
  listed,
  shortDay,
  takeFlash,
} from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').Shares} Shares */
/** @typedef {import('./source.js').DayValue} DayValue */
/** @typedef {import('./synthetic-sharing.js').Grid} Grid */
/** @typedef {import('./synthetic-sharing.js').Incoming} Incoming */
/** One person, both ways: what they end up seeing of yours (`out`), a share made just for them
 * (`share`), and what they share with you (`incoming`).
 * @typedef {{person:import('./synthetic-sharing.js').Person,out:Shares['effective'][number]|null,share:Shares['shares'][number]|null,incoming:Incoming|null}} PersonRow */
/** @typedef {import('./synthetic-family.js').Member} Member */
/** Whose sharing a page manages: yours, or a ward's, as their guardian (`?owner=<handle>`).
 * @typedef {{owner:null}|{owner:string,ward:Member,me:Member|null}} Scope */

/** The `?owner=` query for links that stay on a ward's sharing. @param {string|null} owner */
export const ownerQuery = (owner) => (owner ? `owner=${encodeURIComponent(owner)}` : '');

/**
 * Reads `?owner=` and, when it is set, the family, to name the ward and check their consent. A
 * handle that isn't one of your wards is an error, as the routes answer 404 for it.
 * @param {CloudSource} source @returns {{scope:Scope|null,error:string}}
 */
export function useScope(source) {
  const owner = new URLSearchParams(location.search).get('owner');
  const [loaded, setLoaded] = useState(
    /** @type {{scope:Scope|null,error:string}} */ ({
      scope: owner ? null : { owner: null },
      error: '',
    }),
  );
  useEffect(() => {
    if (!owner) return undefined;
    let active = true;
    source
      .family()
      .then((state) => {
        const members = state.family?.members ?? [];
        const me = members.find((member) => member.you) ?? null;
        const ward = members.find(
          (member) =>
            member.id === owner && member.under_consent_age && member.guardian?.id === me?.id,
        );
        if (active)
          setLoaded(
            ward
              ? { scope: { owner, ward, me }, error: '' }
              : {
                  scope: null,
                  error: 'You can only manage the sharing of a child whose guardian you are.',
                },
          );
        return undefined;
      })
      .catch(() => {
        if (active) setLoaded({ scope: null, error: 'Your family could not be loaded.' });
      });
    return () => {
      active = false;
    };
  }, [source, owner]);
  return loaded;
}

/** @param {Member} ward */
export const wardName = (ward) => ward.name ?? 'this child';

/** Shown on a ward's sharing pages until the guardian's consent to sharing is verified.
 * @param {{ward:Member}} props */
export function ConsentNeeded({ ward }) {
  const name = wardName(ward);
  return (
    <Panel id="consent-needed" title="Sharing needs your verified consent">
      <p className="m-0 text-foreground">
        {name} shares nothing until your consent to sharing {name}’s data is verified. Until then
        you can still narrow or stop any share.
      </p>
      <CloudLink href={`/dashboard/family#guardian-${ward.id}`}>
        Give consent on the Family page
      </CloudLink>
    </Panel>
  );
}

/** A grid in words: "Activity, Sleep", "Everything that isn’t sensitive, plus Places", or '' for
 * nothing. A category that is only partly shared says so.
 * @param {Grid} grid @param {Shares['categories']} categories */
function seen(grid, categories) {
  const plain = categories.filter((c) => !c.sensitive);
  const name = (/** @type {Shares['categories'][number]} */ c) =>
    grid[c.id] === 'some' ? `some ${c.label}` : c.label;
  const extra = categories.filter((c) => c.sensitive && grid[c.id] !== 'off').map(name);
  // A category this host doesn't show (scope.js) still flows: named as other data.
  if (otherDataOn(grid)) extra.push('other data');
  if (plain.length > 0 && plain.every((c) => grid[c.id] === 'all'))
    return `Everything that isn’t sensitive${extra.length ? `, plus ${listed(extra)}` : ''}`;
  return [...plain.filter((c) => grid[c.id] !== 'off').map(name), ...extra]
    .join(', ')
    .replace(/^./, (c) => c.toUpperCase());
}

/** @param {PersonRow['person']} person */
const nameOf = (person) => person.name ?? 'Someone';

/** "ends Mar 1". @param {string|null} until */
const endText = (until) => (until ? `ends ${shortDay(until)}` : 'no end date');

/** @param {string|null} until */
const untilText = (until) => (until ? `, until ${shortDay(until)}` : '');

/** Everyone you share with or who shares with you, once each.
 * @param {Shares} shares @param {Incoming[]} incoming @returns {PersonRow[]} */
function peopleOf(shares, incoming) {
  const rows = /** @type {Map<string, PersonRow>} */ (new Map());
  const row = (/** @type {PersonRow['person']} */ person) => {
    const found = rows.get(person.id) ?? { person, out: null, share: null, incoming: null };
    rows.set(person.id, found);
    return found;
  };
  incoming.forEach((entry) => {
    row(entry.person).incoming = entry;
  });
  shares.effective.forEach((entry) => {
    row(entry.person).out = entry;
  });
  shares.shares.forEach((share) => {
    if (share.audience.type === 'person') row(share.audience.person).share = share;
  });
  return [...rows.values()];
}

/** The menu re-reads the viewer when this event fires (the sharing name changed). */
export const viewerChanged = 'myselfmd-cloud-viewer';

/** Your sharing name: what the people you have a relationship with see. @param {{source:CloudSource}} props */
function SharingName({ source }) {
  const [saved, setSaved] = useState(/** @type {string|null|undefined} */ (undefined));
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState({ text: '', failed: false });
  useEffect(() => {
    let active = true;
    source
      .profile()
      .then(({ name }) => {
        if (active) {
          setSaved(name);
          setDraft(name ?? '');
        }
        return undefined;
      })
      .catch(() => {
        if (active) setSaved(null);
      });
    return () => {
      active = false;
    };
  }, [source]);
  const trimmed = draft.trim();
  return (
    <Panel id="sharing-name" title="Your sharing name">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          source
            .setProfileName(trimmed)
            .then(({ name }) => {
              setSaved(name);
              setDraft(name);
              setMessage({ text: `People now see you as ${name}.`, failed: false });
              window.dispatchEvent(new Event(viewerChanged));
              return undefined;
            })
            .catch((/** @type {unknown} */ reason) =>
              setMessage({
                text:
                  reason instanceof Error ? reason.message : 'Your name wasn’t saved. Try again.',
                failed: true,
              }),
            );
        }}
      >
        <label className="flex min-w-0 flex-[0_1_320px] flex-col gap-1.5">
          Name
          <input
            className="cl-field min-w-0"
            value={draft}
            maxLength={40}
            autoComplete="nickname"
            disabled={saved === undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              setMessage({ text: '', failed: false });
            }}
          />
        </label>
        <button
          type="submit"
          className={buttonClass}
          disabled={!trimmed || trimmed === saved || saved === undefined}
        >
          Save name
        </button>
      </form>
      {message.text && (
        <p
          role={message.failed ? 'alert' : 'status'}
          className={message.failed ? 'cl-problem' : 'cl-notice'}
        >
          {message.text}
        </p>
      )}
      <p className="m-0 text-muted-foreground">
        Your family, the people you share with and the people who share with you see this name.
        Nobody else does, and your sign-in name and email are never shown.
        {saved === null && ' Until you choose one, they see “Someone”.'}
      </p>
    </Panel>
  );
}

const chartDays = 14;

/** What one person shares with you: the last 14 days of each daily number, and what else.
 * @param {{source:CloudSource,today:string,entry:Incoming,categories:Shares['categories'],onHidden:(value:boolean)=>void}} props */
function TheirSide({ source, today, entry, categories, onHidden }) {
  const [charts, setCharts] = useState(
    /** @type {{metric:(typeof metrics)[number],days:DayValue[]}[]|null} */ (null),
  );
  const name = entry.person.name ?? 'Someone';
  useEffect(() => {
    let active = true;
    const start = addDays(today, 1 - chartDays);
    Promise.all(
      metrics
        .filter(
          (item) =>
            appShown(item.app) &&
            entry.categories[item.category] !== 'off' &&
            !notYet(source, item),
        )
        .map(async (metric) => {
          const response = await source.series({
            metric: metric.metric,
            owners: [entry.person.id],
            start,
            end: today,
          });
          return { metric, days: fillDays(response.series[0]?.days ?? [], start, today) };
        }),
    )
      .then((result) => {
        if (active) setCharts(result);
        return undefined;
      })
      .catch(() => {
        if (active) setCharts([]);
      });
    return () => {
      active = false;
    };
  }, [source, today, entry]);
  const unchartable = categories.filter(
    (c) =>
      entry.categories[c.id] !== 'off' &&
      !metrics.some(
        (item) => item.category === c.id && appShown(item.app) && !notYet(source, item),
      ),
  );
  const off = categories.filter((c) => entry.categories[c.id] === 'off');
  const via =
    entry.via.length === 2
      ? 'Shares with you directly and through the family.'
      : entry.via[0] === 'family'
        ? 'Shares with you through the family.'
        : 'Shares with you directly.';
  return (
    <>
      <p className="m-0">
        <mark>{seen(entry.categories, categories) || 'Nothing right now'}</mark>
      </p>
      {!charts ? (
        <p role="status" className="m-0 text-muted-foreground">
          Loading {name}’s data…
        </p>
      ) : (
        charts.length > 0 && (
          <div className="flex flex-col gap-5">
            <p className="cl-small m-0">Last {chartDays} days</p>
            {charts.map(({ metric, days }) => {
              const known = days.flatMap((day) => (day.value === null ? [] : [day.value]));
              const mean = known.length
                ? known.reduce((sum, value) => sum + value, 0) / known.length
                : null;
              return (
                <div key={metric.metric} className="flex flex-col gap-2">
                  <span>
                    {metric.label},{' '}
                    <b>
                      {mean === null
                        ? 'no data'
                        : `${formatValue(mean, metric.unit)} a ${metric.per}`}
                    </b>
                  </span>
                  {mean !== null && (
                    <Bars
                      values={days.map((day) => ({ key: day.date, value: day.value }))}
                      label={`${name}’s ${metric.label.toLowerCase()} for ${chartDays} ${metric.per}s. Dashed lines are days with no data.`}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )
      )}
      {unchartable.length > 0 && (
        <p className="m-0">
          Also shared with you: {listed(unchartable.map((c) => c.label.toLowerCase()))}. Ask your
          assistant about it; there is no daily chart yet.
        </p>
      )}
      {off.length > 0 && (
        <p className="m-0 text-muted-foreground">
          Not shared with you: {listed(off.map((c) => c.label.toLowerCase()))}.
        </p>
      )}
      <p className="m-0 text-muted-foreground">
        {via} {entry.expires ? `Ends ${shortDay(entry.expires)}.` : 'No end date.'}
      </p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <CloudLink href={`/dashboard/compare?with=${encodeURIComponent(entry.person.id)}`}>
          Compare with me
        </CloudLink>
        <button type="button" className="cl-link" onClick={() => onHidden(!entry.hidden)}>
          {entry.hidden ? 'Show in my view' : 'Hide from my view'}
        </button>
      </div>
    </>
  );
}

/** Scroll to a section that starts below the screen, so choosing something on a phone shows it.
 * @param {string} id the section's heading */
function showHeading(id) {
  const heading = document.getElementById(id);
  if (heading && heading.getBoundingClientRect().bottom > innerHeight)
    heading.scrollIntoView({ block: 'start' });
}

/** Sharing in both directions (owner, 2026-12-27: one page, not two): each person with what they
 * see of yours and what you see of theirs. A guardian's page for their child (`?owner=`) has the
 * child's side only.
 * @param {{source:CloudSource,today:string}} props */
export function SharingPage({ source, today }) {
  const { scope, error: scopeError } = useScope(source);
  const owner = scope?.owner ?? null;
  const [shares, setShares] = useState(/** @type {Shares|null} */ (null));
  const [incoming, setIncoming] = useState(/** @type {Incoming[]} */ ([]));
  const [picked, setPicked] = useState(
    () => new URLSearchParams(location.search).get('person') ?? '',
  );
  const [showHidden, setShowHidden] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(takeFlash);
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    if (!scope) return undefined;
    let active = true;
    Promise.all([
      source.shares(scope.owner ?? undefined),
      // What others share with a child is the child's own view, not their guardian's.
      scope.owner ? { owners: [] } : source.sharedWithMe(),
    ])
      .then(([result, shared]) => {
        if (!active) return undefined;
        setShares(result);
        setIncoming(shared.owners);
        return undefined;
      })
      .catch(() => {
        if (active) setError('This sharing could not be loaded. Reload the page to try again.');
      });
    return () => {
      active = false;
    };
  }, [source, scope]);
  const ward = scope?.owner ? scope.ward : null;
  const name = ward ? wardName(ward) : null;
  const consented = !ward || ward.guardian_consent?.disclosure !== false;
  const query = ownerQuery(owner);
  const visible = incoming.filter((entry) => !entry.hidden);
  const hidden = incoming.filter((entry) => entry.hidden);
  /** @param {string} rest e.g. `share=…` or `with=…` */
  const editHref = (rest) =>
    `/dashboard/sharing/new${[rest, query].some(Boolean) ? `?${[rest, query].filter(Boolean).join('&')}` : ''}`;
  const familyShare = shares?.shares.find((share) => share.audience.type === 'family') ?? null;
  const sharesWith = (shares?.shares ?? []).map((share) =>
    share.audience.type === 'family'
      ? name
        ? 'the family'
        : 'your family'
      : audienceName(share.audience),
  );
  const header = (
    <>
      {ward && (
        <p className="m-0 -mb-6">
          <CloudLink href="/dashboard/family">← Family</CloudLink>
        </p>
      )}
      <PageHeader
        title={name ? `${name}’s sharing` : 'Sharing'}
        description={
          !shares ? (
            'What each person can see, in both directions.'
          ) : (
            <>
              {name ?? 'You'} {name ? 'shares' : 'share'}{' '}
              {sharesWith.length ? (
                <>
                  with <mark>{listed(sharesWith)}</mark>.
                </>
              ) : (
                'nothing.'
              )}{' '}
              {name
                ? `As ${name}’s guardian you manage it until ${name} reaches the age of digital consent. ${name} can see it too, and can narrow or stop any share.`
                : visible.length
                  ? `${listed(visible.map((entry) => nameOf(entry.person)))} ${visible.length === 1 ? 'shares' : 'share'} with you.`
                  : 'Nobody shares with you yet.'}
            </>
          )
        }
        action={
          <div className="flex flex-wrap gap-3">
            {consented && <PrimaryLink href={editHref('')}>Share with someone</PrimaryLink>}
            <button
              type="button"
              className={dangerClass}
              disabled={!shares || (shares.shares.length === 0 && shares.invites.length === 0)}
              onClick={() => setStopping(true)}
            >
              {name ? 'Stop all sharing' : 'Stop all my sharing'}
            </button>
          </div>
        }
      />
    </>
  );
  if (scopeError || error || !shares)
    return (
      <>
        {header}
        <p
          role={scopeError || error ? 'alert' : 'status'}
          className={scopeError || error ? 'cl-problem' : 'm-0 text-muted-foreground'}
        >
          {scopeError || error || 'Loading sharing…'}
        </p>
      </>
    );
  const withdraw = async (/** @type {string} */ inviteId) => {
    setShares(await source.withdrawInvite(inviteId, owner ?? undefined));
    setNotice('The invite link no longer works.');
  };
  const setHidden = async (/** @type {Incoming} */ entry, /** @type {boolean} */ value) => {
    const who = nameOf(entry.person);
    try {
      await source.setHidden(entry.person.id, value);
    } catch {
      setNotice('That didn’t work. Try again.');
      return;
    }
    setIncoming((current) =>
      current.map((item) =>
        item.person.id === entry.person.id ? Object.assign({}, item, { hidden: value }) : item,
      ),
    );
    setNotice(
      value
        ? `${who} is hidden from your view. They aren’t told, and nothing they share changes.`
        : `${who} is back in your view.`,
    );
  };
  const open = shares.invites.filter((invite) => invite.status !== 'accepted');
  // A hidden person who still sees something of yours keeps their row: hiding is about their side.
  const people = peopleOf(shares, incoming).filter(
    (row) => row.out || row.share || !row.incoming?.hidden || showHidden,
  );
  const selected = people.find((row) => row.person.id === picked) ?? people[0] ?? null;
  const selectedName = selected ? nameOf(selected.person) : '';
  return (
    <>
      {header}
      {notice && (
        <p role="status" className="cl-notice">
          {notice}
        </p>
      )}
      {ward && !consented && <ConsentNeeded ward={ward} />}
      {people.length > 0 && (
        <Panel id="people" title="People">
          <div
            role="region"
            aria-label="Sharing with each person"
            tabIndex={0}
            className="overflow-x-auto"
          >
            <table className="cl-table">
              <thead>
                <tr>
                  <th scope="col">Person</th>
                  <th scope="col">Sees of {name ? `${name}’s` : 'yours'}</th>
                  {!ward && <th scope="col">You see of theirs</th>}
                </tr>
              </thead>
              <tbody>
                {people.map((row) => {
                  const on = row.person.id === selected?.person.id;
                  return (
                    <tr key={row.person.id}>
                      <th scope="row">
                        <button
                          type="button"
                          aria-pressed={on}
                          className={`cl-link -ml-2 min-h-11 rounded-[4px] px-2 text-left font-bold ${on ? 'bg-accent' : ''}`}
                          onClick={() => {
                            flushSync(() => setPicked(row.person.id));
                            showHeading('person');
                          }}
                        >
                          {nameOf(row.person)}
                        </button>
                      </th>
                      <td>
                        {(row.out && seen(row.out.categories, shares.categories)) || (
                          <span className="text-muted-foreground">
                            {row.share?.pending ? 'Nothing yet' : 'Nothing'}
                          </span>
                        )}
                        {untilText(onlyEnd(row, familyShare))}
                      </td>
                      {!ward && (
                        <td>
                          {row.incoming?.hidden ? (
                            <span className="text-muted-foreground">Hidden</span>
                          ) : (
                            (row.incoming && seen(row.incoming.categories, shares.categories)) || (
                              <span className="text-muted-foreground">Nothing</span>
                            )
                          )}
                          {row.incoming && !row.incoming.hidden && untilText(row.incoming.expires)}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!ward && <p className="cl-small m-0">Pick a person to see both sides.</p>}
          {hidden.length > 0 && (
            <button
              type="button"
              aria-expanded={showHidden}
              className="cl-link w-fit"
              onClick={() => setShowHidden((value) => !value)}
            >
              {showHidden ? 'Leave out' : 'Show'} {hidden.length} hidden
            </button>
          )}
        </Panel>
      )}
      {selected && (
        <Panel id="person" title={name ? selectedName : `${selectedName} and you`}>
          <div className="flex flex-wrap gap-x-12 gap-y-9">
            <div className="flex min-w-0 flex-[1_1_min(300px,100%)] flex-col gap-3">
              <h3 className="m-0 text-[20px] font-bold">What {selectedName} sees</h3>
              <p className="m-0">
                <mark>
                  {(selected.out && seen(selected.out.categories, shares.categories)) || 'Nothing'}
                </mark>
              </p>
              <p className="m-0 text-muted-foreground">
                {whyText(selected, familyShare, selectedName, name)}
              </p>
              {selected.share ? (
                <CloudLink href={editHref(`share=${selected.share.share_id}`)}>
                  Edit {selectedName}’s share
                </CloudLink>
              ) : (
                consented && (
                  <CloudLink href={editHref(`with=${encodeURIComponent(selected.person.id)}`)}>
                    Share {selected.out ? 'more ' : 'something '}with {selectedName}
                  </CloudLink>
                )
              )}
            </div>
            {!ward && (
              <div className="flex min-w-0 flex-[1_1_min(300px,100%)] flex-col gap-3">
                <h3 className="m-0 text-[20px] font-bold">What you see</h3>
                {selected.incoming ? (
                  <TheirSide
                    key={selected.person.id}
                    source={source}
                    today={today}
                    entry={selected.incoming}
                    categories={shares.categories}
                    onHidden={(value) => {
                      if (selected.incoming) void setHidden(selected.incoming, value);
                    }}
                  />
                ) : (
                  <p className="m-0">{selectedName} doesn’t share anything with you.</p>
                )}
              </div>
            )}
          </div>
        </Panel>
      )}
      {familyShare && familyShare.audience.type === 'family' && (
        <Panel id="family-share" title={name ? 'The whole family' : 'Your whole family'}>
          <ul className="cl-notes">
            <li>
              <span>
                <b>The {familyShare.audience.family.name ?? 'family'}</b> sees{' '}
                {familyShare.pending ? 'nothing yet' : seen(familyShare.grid, shares.categories)},
                including anyone who joins later.{' '}
                {familyShare.intent.until
                  ? `Ends ${shortDay(familyShare.intent.until)}.`
                  : 'No end date.'}
              </span>
              <CloudLink href={editHref(`share=${familyShare.share_id}`)}>
                Edit<span className="sr-only"> what the family sees</span>
              </CloudLink>
            </li>
          </ul>
        </Panel>
      )}
      {open.length > 0 && (
        <Panel id="invites" title="Invite links">
          <ul className="cl-notes">
            {open.map((invite) => (
              <li key={invite.invite_id}>
                <span>
                  <b>Invite link:</b>{' '}
                  {invite.status === 'open'
                    ? `not accepted yet, expires ${shortDay(invite.expires)}. Shares nothing until someone accepts it.`
                    : invite.status === 'not_accepted'
                      ? 'not accepted.'
                      : 'expired.'}
                </span>
                <button
                  type="button"
                  className="cl-link"
                  onClick={() => void withdraw(invite.invite_id)}
                >
                  Withdraw
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {people.length === 0 && !familyShare && open.length === 0 && (
        <Panel
          id="none"
          title={name ? `${name} doesn’t share anything` : 'You don’t share anything'}
        >
          <p className="m-0">
            {name
              ? `Nobody can see ${name}’s data.`
              : 'Nobody can see your data. Share some of it with one person or with your whole family, and stop whenever you like. What others share with you shows up here too.'}
          </p>
        </Panel>
      )}
      {!ward && <SharingName source={source} />}
      <p className="m-0 text-muted-foreground">
        People’s assistants, like ChatGPT or Claude, can read what you share with them. Stopping a
        share stops that at once, but what they already saw can’t be called back.{' '}
        {listed(shares.categories.filter((c) => c.sensitive).map((c) => c.label))} are sensitive:
        they stay off even when “Everything” is chosen, until you turn each one on.
      </p>
      {stopping && (
        <Confirm
          title={name ? `Stop all of ${name}’s sharing?` : 'Stop all my sharing?'}
          description="Everyone loses access on their next read, including their assistants, and open invite links stop working. Nobody is told. What they already saw can’t be called back."
          confirmLabel={name ? 'Stop all sharing' : 'Stop all my sharing'}
          onClose={() => setStopping(false)}
          onConfirm={async () => {
            setShares(await source.stopAllSharing(owner ?? undefined));
            setNotice(name ? `${name} shares nothing now.` : 'You share nothing now.');
          }}
        />
      )}
    </>
  );
}

/** When what a person sees ends, if one share is all they have. With two, each end is under their
 * name instead. @param {PersonRow} row @param {Shares['shares'][number]|null} family */
function onlyEnd(row, family) {
  const viaFamily = family && row.out?.share_ids.includes(family.share_id) ? family : null;
  if (viaFamily && row.share) return null;
  return (viaFamily ?? row.share)?.intent.until ?? null;
}

/** Which shares add up to what a person sees, and when each ends. When more than one covers them,
 * they see everything any of them allows.
 * @param {PersonRow} row @param {Shares['shares'][number]|null} family @param {string} name
 * @param {string|null} ward the child whose sharing this is, or null for yours */
function whyText(row, family, name, ward) {
  const viaFamily = family && row.out?.share_ids.includes(family.share_id) ? family : null;
  if (!viaFamily && !row.share)
    return `${ward ?? 'You'} ${ward ? 'shares' : 'share'} nothing with them.`;
  return [
    viaFamily ? `From the family share (${endText(viaFamily.intent.until)}).` : '',
    row.share ? `From a share just for ${name} (${endText(row.share.intent.until)}).` : '',
  ]
    .filter(Boolean)
    .join(' ');
}
