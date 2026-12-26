import { brand } from './brand.js';
import { useEffect, useState } from 'react';
import { Confirm, buttonClass, dangerClass, primaryClass } from './dialog.js';
import { addDays } from './source.js';
import { ConsentNeeded, ownerQuery, useScope, wardName } from './sharing.js';
import { CloudLink, navigate, setFlash, shortDay } from './ui.js';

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

/** How a contact relates to the owner: you, or the ward whose sharing you manage.
 * @param {Contacts['people'][number]} person @param {string|null} name */
const relation = (person, name) =>
  [
    person.family ? (name ? 'In the family' : 'In your family') : '',
    {
      none: '',
      you_share: name ? `${name} shares with them` : 'You share with them',
      shares_with_you: name ? `Shares with ${name}` : 'Shares with you',
      both: name ? `They and ${name} share with each other` : 'You share with each other',
    }[person.sharing],
  ]
    .filter(Boolean)
    .join(' · ');

const fieldClass = 'cl-field';
/** @param {boolean} on */
const cardClass = (on) =>
  `flex min-h-[64px] flex-col items-start gap-1 rounded-2xl border px-3.5 py-3 text-left ${on ? 'border-primary bg-accent' : 'border-border hover:border-input'}`;

/** `insights`: weekly insights are on (the server's flag). Only then can what's shared reach
 * Anthropic, so only then is it said. @param {{source:CloudSource,family:{name:string}|null,today:string,insights:boolean}} props */
export function SharePage({ source, family, today, insights }) {
  const shareId = new URLSearchParams(location.search).get('share');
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
          setUntil(intent.until?.slice(0, 10) ?? '');
          setDetail(intent.detail);
        }
        return undefined;
      })
      .catch(() => {
        if (active) setError('This sharing could not be loaded. Reload the page to try again.');
      });
    return () => {
      active = false;
    };
  }, [source, shareId, scope, owner]);
  if (scopeError || (error && !loaded) || !loaded)
    return (
      <p
        role={scopeError || error ? 'alert' : 'status'}
        className={`m-0 ${scopeError || error ? 'text-destructive' : 'text-muted-foreground'}`}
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
  const datesOk = (from !== 'date' || Boolean(fromDate)) && (!until || until > today);
  /** @type {WireIntent} */
  const intent = {
    what: all ? { type: 'all' } : { type: 'some', categories, metric_ids: [] },
    sensitive,
    from: from === 'all' ? null : from === 'today' ? today : fromDate,
    until: until ? `${until}T00:00:00Z` : null,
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
  if (invite)
    return (
      <>
        <CloudLink href={back}>← {name ? `${name}’s sharing` : 'Sharing'}</CloudLink>
        <section className="flex max-w-[640px] flex-col gap-3 cl-card p-5">
          <h1 className="m-0 text-[22px] font-semibold">Send this link yourself</h1>
          <p className="m-0 text-secondary-foreground">
            It works once and expires {shortDay(invite.expires)}. It shares {chosen.join(', ')} with
            whoever accepts it first, and the AI assistants they connect. Until then, it shares
            nothing.{!ward && insights && ` ${sentToAnthropic}`}
          </p>
          <code className="rounded-2xl border border-border bg-background px-3 py-2 break-all">
            {invite.link}
          </code>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonClass}
              onClick={() => void navigator.clipboard?.writeText(invite.link)}
            >
              Copy link
            </button>
            <CloudLink href={back}>Done</CloudLink>
          </div>
        </section>
      </>
    );
  return (
    <>
      <CloudLink href={back}>← {name ? `${name}’s sharing` : 'Sharing'}</CloudLink>
      {ward && !consented && <ConsentNeeded ward={ward} />}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] items-start gap-4">
        <form
          className="flex min-w-0 flex-col gap-5 cl-card p-5"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em]">
            {existing
              ? `Edit what ${who ?? 'they'} can see${name ? ` of ${name}’s data` : ''}`
              : `Share ${whose} data`}
          </h1>
          {!existing && (
            <fieldset className="m-0 flex flex-col gap-2.5 border-0 p-0">
              <legend className="mb-2.5 p-0 font-medium">With</legend>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-2">
                {family && (
                  <button
                    type="button"
                    aria-pressed={choice?.kind === 'family'}
                    className={cardClass(choice?.kind === 'family')}
                    onClick={() => setChoice({ kind: 'family' })}
                  >
                    <span className="font-medium">
                      {name ? 'The whole family' : 'Your whole family'}
                    </span>
                    <span className="text-[13px] text-muted-foreground">
                      Everyone in the {family.name} now, and anyone who joins later
                    </span>
                  </button>
                )}
                {loaded.contacts.people.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={choice?.kind === 'person' && choice.id === item.id}
                    className={cardClass(choice?.kind === 'person' && choice.id === item.id)}
                    onClick={() => setChoice({ kind: 'person', id: item.id })}
                  >
                    <span className="font-medium">{nameOf(item)}</span>
                    <span className="text-[13px] text-muted-foreground">
                      {relation(item, name)}
                    </span>
                  </button>
                ))}
                <button
                  type="button"
                  aria-pressed={choice?.kind === 'invite'}
                  className={cardClass(choice?.kind === 'invite')}
                  onClick={() => setChoice({ kind: 'invite' })}
                >
                  <span className="font-medium">Invite someone</span>
                  <span className="text-[13px] text-muted-foreground">
                    Get a link to send them. It shares nothing until they accept.
                  </span>
                </button>
              </div>
              {loaded.contacts.people.some((item) => item.name === null) && (
                <span className="text-[13px] text-muted-foreground">
                  “Someone” hasn’t chosen a sharing name yet.
                </span>
              )}
            </fieldset>
          )}
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="mb-2.5 p-0 font-medium">What</legend>
            <label className="flex min-h-12 flex-row-reverse items-center justify-between gap-3">
              <input
                type="checkbox"
                className="cl-switch"
                checked={all}
                onChange={(event) => setAll(event.target.checked)}
              />
              <span className="flex flex-col">
                <span>Everything that isn’t sensitive</span>
                <span className="text-[13px] text-muted-foreground">
                  Including categories added later
                </span>
              </span>
            </label>
            {!all && (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-x-8">
                {groups.plain.map((category) => (
                  <label
                    key={category.id}
                    className="flex min-h-12 flex-row-reverse items-center justify-between gap-3"
                  >
                    <input
                      type="checkbox"
                      className="cl-switch"
                      checked={categories.includes(category.id)}
                      onChange={(event) =>
                        setCategories((current) =>
                          event.target.checked
                            ? [...current, category.id]
                            : current.filter((id) => id !== category.id),
                        )
                      }
                    />
                    {category.label}
                  </label>
                ))}
              </div>
            )}
            <span className="mt-2 text-[13px] text-cl-warning">
              Sensitive: off unless you turn each one on
            </span>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-x-8">
              {groups.sensitive.map((category) => {
                const kind = category.sensitive;
                if (!kind) return null;
                return (
                  <label
                    key={category.id}
                    className="flex min-h-12 flex-row-reverse items-center justify-between gap-3"
                  >
                    <input
                      type="checkbox"
                      className="cl-switch"
                      checked={sensitive.includes(kind)}
                      onChange={(event) =>
                        setSensitive((current) =>
                          event.target.checked
                            ? [...current, kind]
                            : current.filter((id) => id !== kind),
                        )
                      }
                    />
                    {category.label}
                  </label>
                );
              })}
            </div>
          </fieldset>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(160px,100%),1fr))] gap-3">
            <label className="flex flex-col gap-1.5">
              <span className="text-muted-foreground">From</span>
              <select
                className={fieldClass}
                value={from}
                onChange={(event) =>
                  setFrom(/** @type {'all'|'today'|'date'} */ (event.target.value))
                }
              >
                <option value="all">{name ? `All of ${name}’s history` : 'All my history'}</option>
                <option value="today">From today</option>
                <option value="date">From a date</option>
              </select>
            </label>
            {from === 'date' && (
              <label className="flex flex-col gap-1.5">
                <span className="text-muted-foreground">First day</span>
                <input
                  type="date"
                  className={fieldClass}
                  value={fromDate}
                  max={today}
                  onChange={(event) => setFromDate(event.target.value)}
                />
              </label>
            )}
            <label className="flex flex-col gap-1.5">
              <span className="text-muted-foreground">Until (optional)</span>
              <input
                type="date"
                className={fieldClass}
                value={until}
                min={addDays(today, 1)}
                onChange={(event) => setUntil(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-muted-foreground">Detail</span>
              <select
                className={fieldClass}
                value={detail}
                onChange={(event) =>
                  setDetail(/** @type {'summary'|'full'} */ (event.target.value))
                }
              >
                <option value="summary">Daily summaries</option>
                <option value="full">Every sample</option>
              </select>
            </label>
          </div>
          {who && !nothing && (
            <p
              role="note"
              className="m-0 rounded-2xl border border-border bg-muted p-3 text-secondary-foreground"
            >
              {who}, and the AI assistants they connect, will be able to read this
              {until ? ` until ${shortDay(`${until}T00:00:00Z`)}` : ''}. You can stop it any time,
              but what they already saw can’t be called back.
              {choice?.kind === 'family' && ' People who leave the family lose it at once.'}
              {!ward && insights && ` ${sentToAnthropic}`}
            </p>
          )}
          {error && (
            <p role="alert" className="m-0 text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-3">
            {existing && (
              <button
                type="button"
                className={`${dangerClass} mr-auto`}
                onClick={() => setStopping(true)}
              >
                Stop sharing
              </button>
            )}
            <CloudLink href={back}>Cancel</CloudLink>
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
          </div>
        </form>
        <aside aria-labelledby="preview" className="flex flex-col gap-3 cl-card p-5">
          <h2 id="preview" className="m-0 text-[15px] font-semibold">
            {who
              ? `What ${choice?.kind === 'family' ? familyName.toLowerCase() : who} will see`
              : 'Preview'}
          </h2>
          <p className="m-0 text-secondary-foreground">
            {!who
              ? 'Choose who to share with.'
              : nothing
                ? 'Nothing yet. Choose at least one category.'
                : `${chosen.join(', ').replace(/^./, (c) => c.toUpperCase())}, ${
                    intent.from
                      ? `from ${shortDay(`${intent.from}T00:00:00Z`)}`
                      : `all of ${whose} history`
                  }, as ${detail === 'summary' ? 'daily summaries' : 'every sample'}.`}
          </p>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {loaded.shares.categories.map((category) => {
              const on = category.sensitive
                ? sensitive.includes(category.sensitive)
                : all || categories.includes(category.id);
              return (
                <li
                  key={category.id}
                  className="flex justify-between gap-3 border-b border-border pb-1.5 last:border-0"
                >
                  <span>{category.label}</span>
                  <span className={on ? 'text-foreground' : 'text-muted-foreground'}>
                    {on ? 'Shared' : 'Hidden'}
                  </span>
                </li>
              );
            })}
          </ul>
        </aside>
      </div>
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
