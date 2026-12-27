import { brand } from './brand.js';
import { useEffect, useState } from 'react';
import { Confirm, dangerClass, primaryClass } from './dialog.js';
import { addDays } from './source.js';
import { ConsentNeeded, ownerQuery, useScope, wardName } from './sharing.js';
import { CloudLink, PageHeader, Panel, listed, navigate, setFlash, shortDay } from './ui.js';

/** The other person's insights and answers may send what's shared to Anthropic (owner decision,
 * core/privacy.js "Insights and Ask your data"). Never for a child below the age of digital consent,
 * whose data is never sent. */
const sentToAnthropic = `Their ${brand.service} weekly insights can also send what you share to Anthropic, which makes the Claude AI models.`;

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').Shares} Shares */
/** @typedef {import('./synthetic-sharing.js').Contacts} Contacts */
/** @typedef {import('./synthetic-sharing.js').WireIntent} WireIntent */
/** @typedef {import('./synthetic-sharing.js').ShareCategory} ShareCategory */
/** @typedef {import('./synthetic-sharing.js').SensitiveClass} SensitiveClass */
/** @typedef {{kind:'person',id:string}|{kind:'family'}|{kind:'invite'}|null} Choice */

/** A type of data to tick. @param {{label:string,checked:boolean,onChange:(on:boolean)=>void}} props */
function Pick({ label, checked, onChange }) {
  return (
    <label className="cl-pick">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  );
}

/** `insights`: weekly insights are on (the server's flag). Only then can what's shared reach
 * Anthropic, so only then is it said. @param {{source:CloudSource,family:{name:string}|null,today:string,insights:boolean}} props */
export function SharePage({ source, family, today, insights }) {
  const shareId = new URLSearchParams(location.search).get('share');
  // From a person's row on Sharing: that person is already chosen.
  const withId = new URLSearchParams(location.search).get('with');
  const { scope, error: scopeError } = useScope(source);
  const owner = scope?.owner ?? undefined;
  const ward = scope?.owner ? scope.ward : null;
  const me = scope?.owner ? scope.me : null;
  const name = ward ? wardName(ward) : null;
  const consented = !ward || ward.guardian_consent?.disclosure !== false;
  const query = ownerQuery(owner ?? null);
  const back = `/dashboard/sharing${query ? `?${query}` : ''}`;
  const whose = name ? `${name}’s` : 'your';
  const [loaded, setLoaded] = useState(
    /** @type {{shares:Shares,contacts:Contacts}|null} */ (null),
  );
  const [error, setError] = useState('');
  const [choice, setChoice] = useState(/** @type {Choice} */ (null));
  const [all, setAll] = useState(false);
  const [categories, setCategories] = useState(/** @type {ShareCategory[]} */ ([]));
  const [sensitive, setSensitive] = useState(/** @type {SensitiveClass[]} */ ([]));
  const [from, setFrom] = useState(/** @type {'all'|'today'|'date'} */ ('all'));
  const [fromDate, setFromDate] = useState('');
  const [ends, setEnds] = useState(false);
  const [until, setUntil] = useState('');
  const [detail, setDetail] = useState(/** @type {'summary'|'full'} */ ('summary'));
  const [saving, setSaving] = useState(false);
  const [invite, setInvite] = useState(/** @type {{link:string,expires:string}|null} */ (null));
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    if (!scope) return undefined;
    let active = true;
    Promise.all([source.shares(owner), source.contacts(owner)])
      .then(([shares, contacts]) => {
        if (!active) return undefined;
        setLoaded({ shares, contacts });
        const existing = shares.shares.find((item) => item.share_id === shareId);
        if (existing) {
          const { intent } = existing;
          setChoice(
            existing.audience.type === 'family'
              ? { kind: 'family' }
              : { kind: 'person', id: existing.audience.person.id },
          );
          setAll(intent.what.type === 'all');
          setCategories(intent.what.type === 'some' ? intent.what.categories : []);
          setSensitive(intent.sensitive);
          setFrom(intent.from ? 'date' : 'all');
          setFromDate(intent.from ?? '');
          setEnds(Boolean(intent.until));
          setUntil(intent.until?.slice(0, 10) ?? '');
          setDetail(intent.detail);
        } else if (withId && contacts.people.some((item) => item.id === withId))
          setChoice({ kind: 'person', id: withId });
        return undefined;
      })
      .catch(() => {
        if (active) setError('This sharing could not be loaded. Reload the page to try again.');
      });
    return () => {
      active = false;
    };
  }, [source, shareId, withId, scope, owner]);
  if (scopeError || (error && !loaded) || !loaded)
    return (
      <p
        role={scopeError || error ? 'alert' : 'status'}
        className={scopeError || error ? 'cl-problem' : 'm-0 text-muted-foreground'}
      >
        {scopeError || error || 'Loading…'}
      </p>
    );
  const existing = loaded.shares.shares.find((item) => item.share_id === shareId) ?? null;
  const person =
    choice?.kind === 'person'
      ? (loaded.contacts.people.find((item) => item.id === choice.id) ??
        (existing?.audience.type === 'person' ? existing.audience.person : null))
      : null;
  /** A contact's card label: "You" for the guardian on their ward's list. @param {{id:string,name:string|null}} item */
  const nameOf = (item) => (me && item.id === me.id ? 'You' : (item.name ?? 'Someone'));
  const familyName = name ? 'The family' : 'Your family';
  const who =
    choice?.kind === 'family'
      ? `Everyone in ${name ? 'the' : 'your'} family`
      : choice?.kind === 'invite'
        ? 'Whoever accepts the invite link'
        : person
          ? (person.name ?? 'This person')
          : null;
  const whoShort = choice?.kind === 'family' ? familyName : who;
  const groups = {
    plain: loaded.shares.categories.filter((c) => !c.sensitive),
    sensitive: loaded.shares.categories.filter((c) => c.sensitive),
  };
  const nothing = !all && categories.length === 0 && sensitive.length === 0;
  const datesOk = (from !== 'date' || Boolean(fromDate)) && (!ends || until > today);
  /** @type {WireIntent} */
  const intent = {
    what: all ? { type: 'all' } : { type: 'some', categories, metric_ids: [] },
    sensitive,
    from: from === 'all' ? null : from === 'today' ? today : fromDate,
    until: ends && until ? `${until}T00:00:00Z` : null,
    detail,
    bulk_download: false,
  };
  const chosen = [
    ...(all
      ? ['everything that isn’t sensitive']
      : groups.plain.filter((c) => categories.includes(c.id)).map((c) => c.label.toLowerCase())),
    ...groups.sensitive
      .filter((c) => c.sensitive && sensitive.includes(c.sensitive))
      .map((c) => c.label.toLowerCase()),
  ];
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      if (choice?.kind === 'invite') {
        const created = await source.createShareInvite(intent, owner);
        setInvite({ link: created.invite.link, expires: created.invite.expires });
        setSaving(false);
        return;
      }
      if (!choice) return;
      await source.saveShare(
        choice.kind === 'family' ? { type: 'family' } : { type: 'person', person: choice.id },
        intent,
        owner,
      );
      setFlash(`${whoShort} can now see ${chosen.join(', ')}${name ? ` of ${name}’s data` : ''}.`);
      navigate(back);
    } catch (reason) {
      setSaving(false);
      setError(reason instanceof Error ? reason.message : 'The share could not be saved.');
    }
  };
  const backLink = (
    <p className="m-0 -mb-6">
      <CloudLink href={back}>← {name ? `${name}’s sharing` : 'Sharing'}</CloudLink>
    </p>
  );
  if (invite)
    return (
      <>
        {backLink}
        <PageHeader
          title="Send this link yourself"
          description={
            <>
              It works once and expires {shortDay(invite.expires)}. It shares{' '}
              <mark>{listed(chosen)}</mark> with whoever accepts it first, and the AI assistants
              they connect. Until then, it shares nothing.
              {!ward && insights && ` ${sentToAnthropic}`}
            </>
          }
        />
        <div className="flex flex-col gap-4">
          <code className="rounded-md bg-muted px-4 py-3 break-all">{invite.link}</code>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <button
              type="button"
              className={primaryClass}
              onClick={() => void navigator.clipboard?.writeText(invite.link)}
            >
              Copy link
            </button>
            <CloudLink href={back}>Done</CloudLink>
          </div>
        </div>
      </>
    );
  const choiceValue = !choice ? '' : choice.kind === 'person' ? `person:${choice.id}` : choice.kind;
  const nothingSensitive = sensitive.length === 0;
  return (
    <>
      {backLink}
      <h1>
        {existing
          ? `Edit what ${who ?? 'they'} can see${name ? ` of ${name}’s data` : ''}`
          : name
            ? `Share ${whose} data`
            : 'New share'}
      </h1>
      {ward && !consented && <ConsentNeeded ward={ward} />}
      <form
        className="flex min-w-0 flex-col gap-12"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="flex flex-col gap-6">
          <div className="cl-lead leading-[2]">
            {existing ? (
              `${whoShort ?? 'They'} can see what is ticked here:`
            ) : (
              <>
                Share with{' '}
                <select
                  aria-label="Share with"
                  className="cl-inline"
                  value={choiceValue}
                  onChange={(event) => {
                    const { value } = event.target;
                    setChoice(
                      value.startsWith('person:')
                        ? { kind: 'person', id: value.slice(7) }
                        : value === 'family' || value === 'invite'
                          ? { kind: value }
                          : null,
                    );
                  }}
                >
                  <option value="">choose who</option>
                  {loaded.contacts.people.map((item) => (
                    <option key={item.id} value={`person:${item.id}`}>
                      {nameOf(item)}
                    </option>
                  ))}
                  {family && (
                    <option value="family">
                      {name ? 'the whole family' : 'your whole family'}
                    </option>
                  )}
                  <option value="invite">someone new, by link</option>
                </select>{' '}
                what I tick here:
              </>
            )}
          </div>
          {choice?.kind === 'family' && !existing && family && (
            <p className="m-0 text-muted-foreground">
              Everyone in the {family.name} now, and anyone who joins later.
            </p>
          )}
          {choice?.kind === 'invite' && (
            <p className="m-0 text-muted-foreground">
              You get a link to send them. It shares nothing until they accept.
            </p>
          )}
          {!existing && loaded.contacts.people.some((item) => item.name === null) && (
            <p className="cl-small m-0">“Someone” hasn’t chosen a sharing name yet.</p>
          )}
          <label className="flex min-h-11 items-center gap-3">
            <input
              type="checkbox"
              checked={all}
              onChange={(event) => setAll(event.target.checked)}
            />
            <span>
              <b>Everything that isn’t sensitive</b>, including types added later
            </span>
          </label>
          {!all && (
            <div className="flex flex-wrap gap-3">
              {groups.plain.map((category) => (
                <Pick
                  key={category.id}
                  label={category.label}
                  checked={categories.includes(category.id)}
                  onChange={(on) =>
                    setCategories((current) =>
                      on ? [...current, category.id] : current.filter((id) => id !== category.id),
                    )
                  }
                />
              ))}
            </div>
          )}
        </div>
        <Panel id="sensitive" title="Sensitive">
          <p className="m-0">Off unless you turn each one on.</p>
          <div className="flex flex-wrap gap-3">
            {groups.sensitive.map((category) => {
              const kind = category.sensitive;
              return (
                kind && (
                  <Pick
                    key={category.id}
                    label={category.label}
                    checked={sensitive.includes(kind)}
                    onChange={(on) =>
                      setSensitive((current) =>
                        on ? [...current, kind] : current.filter((id) => id !== kind),
                      )
                    }
                  />
                )
              );
            })}
          </div>
        </Panel>
        <Panel id="how-long" title="How much, and how long">
          <div className="cl-lead leading-[2]">
            Include{' '}
            <select
              aria-label="From"
              className="cl-inline"
              value={from}
              onChange={(event) =>
                setFrom(/** @type {'all'|'today'|'date'} */ (event.target.value))
              }
            >
              <option value="all">all {name ? `${name}’s` : 'my'} history</option>
              <option value="today">from today</option>
              <option value="date">from a date</option>
            </select>
            {from === 'date' && (
              <>
                {' '}
                <input
                  type="date"
                  aria-label="First day"
                  className="cl-inline"
                  value={fromDate}
                  max={today}
                  onChange={(event) => setFromDate(event.target.value)}
                />
              </>
            )}{' '}
            as{' '}
            <select
              aria-label="Detail"
              className="cl-inline"
              value={detail}
              onChange={(event) => setDetail(/** @type {'summary'|'full'} */ (event.target.value))}
            >
              <option value="summary">daily summaries</option>
              <option value="full">every sample</option>
            </select>
            , until{' '}
            <select
              aria-label="Until"
              className="cl-inline"
              value={ends ? 'date' : 'stop'}
              onChange={(event) => setEnds(event.target.value === 'date')}
            >
              <option value="stop">I stop it</option>
              <option value="date">a date I pick</option>
            </select>
            {ends && (
              <>
                {' '}
                <input
                  type="date"
                  aria-label="Last day"
                  className="cl-inline"
                  value={until}
                  min={addDays(today, 1)}
                  onChange={(event) => setUntil(event.target.value)}
                />
              </>
            )}
            .
          </div>
        </Panel>
        <section
          aria-labelledby="before"
          aria-live="polite"
          className="flex flex-col gap-4 border-t-[1.5px] border-foreground pt-6"
        >
          <h2 id="before" className="m-0 text-[22px] font-bold">
            Before you {existing ? 'save' : 'share'}
          </h2>
          <p className="cl-lead">
            {!who ? (
              'Choose who to share with.'
            ) : nothing ? (
              'Nothing yet. Tick at least one type.'
            ) : (
              <>
                {who} will see <mark>{listed(chosen)}</mark>
                {name ? ` of ${name}’s data` : ''}.{' '}
                {nothingSensitive
                  ? 'Nothing sensitive is included.'
                  : `${sensitive.length} sensitive ${sensitive.length === 1 ? 'type is' : 'types are'} included.`}
              </>
            )}
          </p>
          {who && !nothing && (
            <p role="note" className="m-0 text-muted-foreground">
              {who}, and the AI assistants they connect, will be able to read this
              {ends && until ? ` until ${shortDay(`${until}T00:00:00Z`)}` : ''}. You can stop it any
              time, but what they already saw can’t be called back.
              {choice?.kind === 'family' && ' People who leave the family lose it at once.'}
              {!ward && insights && ` ${sentToAnthropic}`}
            </p>
          )}
          {ends && !datesOk && <p className="cl-small m-0">Pick the day it ends, after today.</p>}
          {error && (
            <p role="alert" className="cl-problem">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <button
              type="submit"
              disabled={!choice || nothing || !datesOk || saving || (!existing && !consented)}
              className={primaryClass}
            >
              {saving
                ? 'Saving…'
                : choice?.kind === 'invite'
                  ? 'Create invite link'
                  : existing
                    ? 'Save'
                    : 'Share'}
            </button>
            {existing && (
              <button type="button" className={dangerClass} onClick={() => setStopping(true)}>
                Stop sharing
              </button>
            )}
            <CloudLink href={back}>Cancel</CloudLink>
          </div>
        </section>
      </form>
      {stopping && existing && (
        <Confirm
          title={`Stop sharing with ${who ?? 'them'}?`}
          description="They lose access on their next read, including their assistants. They aren't told. What they already saw can't be called back."
          confirmLabel="Stop sharing"
          onClose={() => setStopping(false)}
          onConfirm={async () => {
            await source.revokeShare(existing.share_id, owner);
            setFlash(`${whoShort} no longer sees ${whose} data.`);
            navigate(back);
          }}
        />
      )}
    </>
  );
}
