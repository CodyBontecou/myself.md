import { useEffect, useState } from 'react';
import { otherDataOn } from './scope.js';
import { Confirm, buttonClass, dangerClass } from './dialog.js';
import {
  Avatar,
  CloudLink,
  PageHeader,
  Panel,
  PrimaryLink,
  audienceName,
  shortDay,
  takeFlash,
} from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').Shares} Shares */
/** @typedef {import('./synthetic-sharing.js').CategoryState} CategoryState */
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
      <p className="m-0 text-secondary-foreground">
        {name} shares nothing until your consent to sharing {name}’s data is verified. Until then
        you can still narrow or stop any share.
      </p>
      <CloudLink href={`/dashboard/family#guardian-${ward.id}`}>
        Give consent on the Family page
      </CloudLink>
    </Panel>
  );
}

/** @param {{state:CategoryState}} props */
function Cell({ state }) {
  return state === 'off' ? (
    <span className="text-muted-foreground">Off</span>
  ) : (
    <span
      className={`rounded-full px-2 py-px text-[13px] ${state === 'all' ? 'bg-[#EFEAFD] font-medium text-cl-primary-strong' : 'border border-input text-foreground'}`}
    >
      {state === 'all' ? 'All' : 'Some'}
    </span>
  );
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
      <p className="m-0 text-secondary-foreground">
        Your family, the people you share with and the people who share with you see this name.
        Nobody else does, and your sign-in name and email are never shown.
        {saved === null && ' Until you choose one, they see “Someone”.'}
      </p>
      <form
        className="flex flex-wrap items-end gap-2"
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
        <label className="flex min-w-0 flex-[1_1_180px] flex-col gap-1.5">
          <span className="text-[13px] text-muted-foreground">Name</span>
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
          className={`m-0 ${message.failed ? 'text-destructive' : ''}`}
        >
          {message.text}
        </p>
      )}
    </Panel>
  );
}

/** @param {{source:CloudSource}} props */
export function SharingPage({ source }) {
  const { scope, error: scopeError } = useScope(source);
  const owner = scope?.owner ?? null;
  const [shares, setShares] = useState(/** @type {Shares|null} */ (null));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(takeFlash);
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    if (!scope) return undefined;
    let active = true;
    source
      .shares(scope.owner ?? undefined)
      .then((result) => {
        if (active) setShares(result);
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
  const header = (
    <>
      {ward && <CloudLink href="/dashboard/family">← Family</CloudLink>}
      <PageHeader
        title={name ? `${name}’s sharing` : 'Sharing'}
        description={
          name
            ? `What each person can see of ${name}’s data. As ${name}’s guardian you manage it until ${name} reaches the age of digital consent. ${name} can see it too, and can narrow or stop any share.`
            : 'What each person can see of your data. When a person is covered by more than one share, they see everything any of them allows.'
        }
        action={
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={dangerClass}
              disabled={!shares || (shares.shares.length === 0 && shares.invites.length === 0)}
              onClick={() => setStopping(true)}
            >
              Stop all sharing
            </button>
            {consented && (
              <PrimaryLink href={`/dashboard/sharing/new${query ? `?${query}` : ''}`}>
                Share with someone
              </PrimaryLink>
            )}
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
          className={`m-0 ${scopeError || error ? 'text-destructive' : 'text-muted-foreground'}`}
        >
          {scopeError || error || 'Loading sharing…'}
        </p>
      </>
    );
  const shareName = (/** @type {string} */ shareId) => {
    const share = shares.shares.find((item) => item.share_id === shareId);
    return !share
      ? 'a share'
      : share.audience.type === 'family'
        ? 'Family share'
        : `${audienceName(share.audience)}’s share`;
  };
  const rows = [
    ...shares.shares.filter((share) => share.audience.type === 'family'),
    ...shares.shares.filter((share) => share.audience.type !== 'family'),
  ];
  const withdraw = async (/** @type {string} */ inviteId) => {
    setShares(await source.withdrawInvite(inviteId, owner ?? undefined));
    setNotice('The invite link no longer works.');
  };
  const open = shares.invites.filter((invite) => invite.status !== 'accepted');
  return (
    <>
      {header}
      {notice && (
        <p role="status" className="m-0 cl-card rounded-2xl px-3.5 py-2.5">
          {notice}
        </p>
      )}
      {ward && !consented && <ConsentNeeded ward={ward} />}
      {rows.length === 0 && open.length === 0 ? (
        <Panel
          id="none"
          title={name ? `${name} doesn’t share anything` : 'You don’t share anything'}
        >
          <p className="m-0 text-secondary-foreground">
            {name
              ? `Nobody can see ${name}’s data.`
              : 'Nobody can see your data. Share some of it with one person or with your whole family, and stop whenever you like.'}
          </p>
        </Panel>
      ) : (
        <div
          role="region"
          aria-label="Sharing grid"
          tabIndex={0}
          className="relative overflow-x-auto cl-card"
        >
          <table className="w-full min-w-[1040px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border text-[13px] text-muted-foreground">
                <th
                  scope="col"
                  className="sticky left-0 min-w-[190px] bg-card px-5 py-3 font-medium"
                >
                  Who
                </th>
                {shares.categories.map((category) => (
                  <th key={category.id} scope="col" className="px-2 py-3 font-medium">
                    {category.label}
                    {category.sensitive && (
                      <span className="block text-[11px] text-cl-warning">sensitive</span>
                    )}
                  </th>
                ))}
                <th scope="col" className="px-2 py-3 font-medium">
                  Until
                </th>
                <th scope="col" className="px-4 py-3">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((share) => {
                const label = audienceName(share.audience);
                return (
                  <tr key={share.share_id} className="border-b border-border last:border-0">
                    <th scope="row" className="sticky left-0 bg-card px-5 py-3 font-normal">
                      <div className="flex flex-col">
                        <span className="font-medium">{label}</span>
                        <span className="text-[13px] text-muted-foreground">
                          {share.audience.type === 'family'
                            ? `Everyone in ${share.audience.family.name ? `the ${share.audience.family.name}` : 'the family'} · ${share.audience.family.size} ${share.audience.family.size === 1 ? 'person' : 'people'}`
                            : 'Person'}
                          {share.pending && ' · nothing to share yet'}
                        </span>
                      </div>
                    </th>
                    {shares.categories.map((category) => (
                      <td key={category.id} className="px-2 py-3">
                        <Cell state={share.grid[category.id]} />
                      </td>
                    ))}
                    <td className="px-2 py-3 whitespace-nowrap">
                      {share.intent.until ? shortDay(share.intent.until) : 'No end'}
                    </td>
                    <td className="px-4 py-3">
                      <CloudLink
                        href={`/dashboard/sharing/new?share=${share.share_id}${query ? `&${query}` : ''}`}
                      >
                        Edit<span className="sr-only"> what {label} sees</span>
                      </CloudLink>
                    </td>
                  </tr>
                );
              })}
              {open.map((invite) => (
                <tr key={invite.invite_id} className="border-b border-border last:border-0">
                  <th scope="row" className="sticky left-0 bg-card px-5 py-3 font-normal">
                    <div className="flex flex-col">
                      <span className="font-medium">Invite link</span>
                      <span className="text-[13px] text-muted-foreground">
                        {invite.status === 'open'
                          ? `Not accepted yet · expires ${shortDay(invite.expires)}`
                          : invite.status === 'not_accepted'
                            ? 'Not accepted'
                            : 'Expired'}
                      </span>
                    </div>
                  </th>
                  <td
                    colSpan={shares.categories.length + 1}
                    className="px-2 py-3 text-muted-foreground"
                  >
                    Shares nothing until someone accepts it.
                  </td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      className="cl-link"
                      onClick={() => void withdraw(invite.invite_id)}
                    >
                      Withdraw
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-4">
        <Panel id="effective" title="What each person ends up seeing">
          {shares.effective.length === 0 ? (
            <p className="m-0 text-secondary-foreground">
              Nobody sees anything of {name ? `${name}’s` : 'yours'} right now.
            </p>
          ) : (
            shares.effective.map((entry) => {
              const on = shares.categories.filter((c) => entry.categories[c.id] !== 'off');
              return (
                <div key={entry.person.id} className="flex items-start gap-3">
                  <Avatar initial={entry.person.initial} size="md" />
                  <div className="flex min-w-0 flex-col">
                    <span className="font-medium">{entry.person.name ?? 'Someone'}</span>
                    <span className="text-[13px] text-muted-foreground">
                      {entry.share_ids.map(shareName).join(' + ')}:{' '}
                      {[
                        ...on.map((c) => c.label.toLowerCase()),
                        ...(otherDataOn(entry.categories) ? ['other data'] : []),
                      ].join(', ')}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </Panel>
        <Panel id="sensitive" title="Sensitive categories">
          <p className="m-0 text-secondary-foreground">
            {shares.categories
              .filter((c) => c.sensitive)
              .map((c) => c.label)
              .join(', ')}{' '}
            stay off even when “Everything” is chosen. Turn each one on for one share at a time.
          </p>
        </Panel>
        {!ward && <SharingName source={source} />}
        <Panel id="assistants" title="Their assistants can read it too">
          <p className="m-0 text-secondary-foreground">
            Anything shared with a person can also be read by the AI assistants they connect, like
            ChatGPT or Claude. Stopping a share stops that at once, but what they already saw can’t
            be called back.
          </p>
        </Panel>
      </div>
      {stopping && (
        <Confirm
          title={name ? `Stop all of ${name}’s sharing?` : 'Stop all sharing?'}
          description="Everyone loses access on their next read, including their assistants, and open invite links stop working. Nobody is told. What they already saw can’t be called back."
          confirmLabel="Stop all sharing"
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
