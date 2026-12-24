import QRCode from 'qrcode';
import { useEffect, useMemo, useState } from 'react';
import { DeleteData, DeleteRuns, appIds, deleteDetails, useDeleteRuns } from './apps.js';
import { Confirm, buttonClass, dangerClass, primaryClass } from './dialog.js';
import {
  CloudLink,
  PageHeader,
  Panel,
  PrimaryLink,
  formatBytes,
  navigate,
  shortDay,
  takeFlash,
} from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./synthetic-family.js').FamilyState} FamilyState */
/** @typedef {import('./synthetic-family.js').Member} Member */

/** What each guardian consent covers (docs/cloud/child-data-law.md). */
const purposes = /** @type {const} */ ([
  {
    id: 'collection',
    title: 'Storing their data',
    without: 'their apps can’t upload to myself.md',
    withdraw: (/** @type {string} */ child) =>
      `${child}’s apps stop uploading to myself.md at once. What’s already stored stays until you delete it.`,
  },
  {
    id: 'disclosure',
    title: 'Sharing their data',
    without: 'nobody, not even you, can widen what they share',
    withdraw: (/** @type {string} */ child) =>
      `Every share of ${child}’s data stops at once, and nothing of theirs can be shared until you consent again. Nothing is deleted.`,
  },
]);
const fieldClass =
  'min-h-10 rounded-lg border border-[#454545] bg-[#080808] px-2.5 text-[#ededed] [color-scheme:dark]';

/** @param {string} text @param {string} child */
const forChild = (text, child) => text.replaceAll('{child}', child);

/** @param {Member} member */
const nameOf = (member) => member.name ?? 'Someone';

/** A route error's HTTP status, when the source gives one. @param {unknown} reason */
const statusOf = (reason) =>
  reason instanceof Error && 'status' in reason ? Number(reason.status) : 0;

/** Sends the guardian to the card check: Stripe's hosted page, or a page of this app.
 * @param {CloudSource} source @param {string} child */
async function goToCardCheck(source, child) {
  const { card_check: check } = await source.startCardCheck(child);
  if (check.url.startsWith('/')) navigate(check.url);
  else location.assign(check.url);
}

/** The card check's result when Stripe sends the guardian back (`?card_check=&child=`).
 * @typedef {{kind:'verified'|'cancelled'}|{kind:'refused'|'retry',child:string}} CardReturn */

/** The invite link as a QR code, for a phone in the same room. It holds the same one-time link
 * as the text above, so it is shown only to the organizer who made it. @param {{link:string}} props */
function InviteQr({ link }) {
  const qr = useMemo(() => {
    const { modules } = QRCode.create(link);
    const path = Array.from(modules.data, (dark, index) =>
      dark ? `M${(index % modules.size) + 4} ${Math.floor(index / modules.size) + 4}h1v1h-1z` : '',
    ).join('');
    return { size: modules.size + 8, path };
  }, [link]);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <svg
        role="img"
        aria-label="QR code of the invite link"
        width={152}
        height={152}
        viewBox={`0 0 ${qr.size} ${qr.size}`}
        shapeRendering="crispEdges"
        className="rounded-md"
      >
        <rect width="100%" height="100%" fill="white" />
        <path d={qr.path} fill="black" />
      </svg>
      <p className="m-0 max-w-[26ch] text-xs text-[#9a9a9a]">
        Or let them scan it with their phone’s camera. Anyone who scans it can use it, so show it
        only to them.
      </p>
    </div>
  );
}

/** @param {{source:CloudSource,state:FamilyState,onState:(state:FamilyState)=>void}} props */
function InviteSomeone({ source, state, onState }) {
  const [role, setRole] = useState(/** @type {'member'|'child'} */ ('member'));
  const [birthMonth, setBirthMonth] = useState('');
  const [country, setCountry] = useState('');
  const [link, setLink] = useState(/** @type {{link:string,expires:string}|null} */ (null));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ready =
    role === 'member' || (/^\d{4}-\d{2}$/.test(birthMonth) && /^[A-Za-z]{2}$/.test(country));
  const create = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await source.createFamilyInvite(
        role === 'child'
          ? { role, birth_month: birthMonth, country: country.toUpperCase() }
          : { role },
      );
      setLink({ link: result.invite.link, expires: result.invite.expires });
      onState(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The invite could not be created.');
    }
    setBusy(false);
  };
  const withdraw = async (/** @type {string} */ inviteId) =>
    onState(await source.withdrawFamilyInvite(inviteId));
  const open = state.family?.invites ?? [];
  return (
    <Panel id="invite" title="Invite someone">
      {link ? (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-[#bcbcbc]">
            Send this link yourself. It works for one person and expires {shortDay(link.expires)}.
          </p>
          <code className="rounded-lg border border-border bg-[#080808] px-3 py-2 break-all">
            {link.link}
          </code>
          <InviteQr link={link.link} />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonClass}
              onClick={() => void navigator.clipboard?.writeText(link.link)}
            >
              Copy link
            </button>
            <button type="button" className={buttonClass} onClick={() => setLink(null)}>
              Invite someone else
            </button>
          </div>
        </div>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
            <legend className="mb-1.5 p-0 text-[#aaaaaa]">Invite as</legend>
            {[
              ['member', 'A member', 'An adult, or a teen past the age of digital consent.'],
              ['child', 'A child', 'Under the age of digital consent. You become their guardian.'],
            ].map(([value, label, help]) => (
              <label key={value} className="flex min-h-10 items-start gap-2.5 py-1">
                <input
                  type="radio"
                  name="role"
                  className="mt-1 size-4 accent-[#ededed]"
                  checked={role === value}
                  onChange={() => setRole(value === 'child' ? 'child' : 'member')}
                />
                <span className="flex flex-col">
                  <span>{label}</span>
                  <span className="text-xs text-[#9a9a9a]">{help}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {role === 'child' && (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))] gap-3">
              <label className="flex flex-col gap-1.5">
                <span className="text-[#aaaaaa]">Birth month</span>
                <input
                  type="month"
                  className={fieldClass}
                  value={birthMonth}
                  onChange={(event) => setBirthMonth(event.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-[#aaaaaa]">Country (2 letters)</span>
                <input
                  className={`${fieldClass} uppercase`}
                  maxLength={2}
                  autoComplete="country"
                  placeholder="US"
                  value={country}
                  onChange={(event) => setCountry(event.target.value)}
                />
              </label>
              <span className="col-span-full text-xs text-[#9a9a9a]">
                Used only to work out when they reach the age of digital consent, then deleted.
              </span>
            </div>
          )}
          {error && (
            <p role="alert" className="m-0 text-[#f08484]">
              {error}
            </p>
          )}
          <button type="submit" disabled={!ready || busy} className={`${primaryClass} self-start`}>
            {busy ? 'Creating…' : 'Create invite link'}
          </button>
        </form>
      )}
      {open.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-2 border-t border-border p-0 pt-3">
          {open.map((invite) => (
            <li
              key={invite.invite_id}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <span className="text-[#bcbcbc]">
                {invite.role === 'child' ? 'Child' : 'Member'} invite · expires{' '}
                {shortDay(invite.expires)}
              </span>
              <button
                type="button"
                className="underline underline-offset-3 hover:text-white"
                onClick={() => void withdraw(invite.invite_id)}
              >
                Withdraw<span className="sr-only"> {invite.role} invite</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** @param {{source:CloudSource}} props */
export function FamilyPage({ source }) {
  const [state, setState] = useState(/** @type {FamilyState|null} */ (null));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(takeFlash);
  const { runs: deleting, follow: followDelete } = useDeleteRuns(source, (run) =>
    setNotice(
      run.job.status === 'completed'
        ? [
            `Deleted: ${run.label}. It no longer shows anywhere; stored copies are erased within 24 hours.`,
            ...deleteDetails(run.job),
          ].join(' ')
        : `${run.label}: this delete stopped because the account is being deleted.`,
    ),
  );
  const [name, setName] = useState('');
  const [dialog, setDialog] = useState(
    /** @type {{kind:'leave'}|{kind:'remove',member:Member}|{kind:'consent'|'withdraw',member:Member,purpose:'collection'|'disclosure'}|{kind:'delete',member:Member}|null} */ (
      null
    ),
  );
  const [agreed, setAgreed] = useState(false);
  const [legalNotice, setLegalNotice] = useState(
    /** @type {import('./source.js').ConsentNotice|null} */ (null),
  );
  useEffect(() => {
    if (dialog?.kind !== 'consent' || legalNotice) return;
    source
      .consentNotice()
      .then(setLegalNotice)
      .catch(() => setNotice('The consent notice could not be loaded. Try again.'));
  }, [source, dialog, legalNotice]);
  const [cardReturn, setCardReturn] = useState(/** @type {CardReturn|null} */ (null));
  // The card check returns to this path with a query, which doesn't change the route.
  const [search, setSearch] = useState(location.search);
  useEffect(() => {
    const follow = () => setSearch(location.search);
    window.addEventListener('popstate', follow);
    return () => window.removeEventListener('popstate', follow);
  }, []);
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(search);
    const session = params.get('card_check');
    const child = params.get('child') ?? '';
    const load = async () => {
      if (session === 'cancelled') {
        history.replaceState(null, '', '/cloud/family');
        if (active) setCardReturn({ kind: 'cancelled' });
      } else if (session) {
        // Always complete on return: it is idempotent, and the webhook may have finished it.
        try {
          const done = await source.completeCardCheck(session);
          history.replaceState(null, '', '/cloud/family');
          if (active) {
            setCardReturn({ kind: 'verified' });
            setState(done);
          }
          return;
        } catch (reason) {
          // 503: nothing was recorded; keep the query so a reload retries.
          if (statusOf(reason) !== 503) history.replaceState(null, '', '/cloud/family');
          if (active)
            setCardReturn({ kind: statusOf(reason) === 503 ? 'retry' : 'refused', child });
        }
      }
      const result = await source.family();
      if (active) setState(result);
    };
    load().catch(() => {
      if (active) setError('Your family could not be loaded. Reload the page to try again.');
    });
    return () => {
      active = false;
    };
  }, [source, search]);
  const tryCardCheck = async (/** @type {string} */ child) => {
    try {
      await goToCardCheck(source, child);
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : 'The card check could not start.');
    }
  };
  const start = async () => {
    try {
      setState(await source.createFamily(name));
      setNotice('Your family is ready. Invite the people in it.');
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : 'Try again.');
    }
  };
  if (error || !state)
    return (
      <>
        <PageHeader
          title="Family"
          description="Who is in your family, guardians and the Family plan."
        />
        <p
          role={error ? 'alert' : 'status'}
          className={`m-0 ${error ? 'text-[#f08484]' : 'text-[#aaaaaa]'}`}
        >
          {error || 'Loading your family…'}
        </p>
      </>
    );
  const family = state.family;
  const noticeLine = (
    <>
      {notice && (
        <p role="status" className="m-0 rounded-lg border border-border bg-card px-3.5 py-2.5">
          {notice}
        </p>
      )}
      <DeleteRuns runs={deleting} onFollow={followDelete} />
      {cardReturn?.kind === 'verified' && (
        <p role="status" className="m-0 rounded-lg border border-border bg-card px-3.5 py-2.5">
          Verified. The 0.50 charge was refunded.
        </p>
      )}
      {cardReturn?.kind === 'cancelled' && (
        <p role="status" className="m-0 rounded-lg border border-border bg-card px-3.5 py-2.5">
          You cancelled the card check, so nothing was charged. Your consent still waits for it.
        </p>
      )}
      {(cardReturn?.kind === 'refused' || cardReturn?.kind === 'retry') && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-[#5a2a2a] bg-card px-3.5 py-2.5"
        >
          <span className="text-[#f08484]">
            {cardReturn.kind === 'refused'
              ? 'The card check didn’t go through, so nothing was verified.'
              : 'The card check couldn’t be finished just now. Nothing was recorded, so it’s safe to try again.'}
          </span>
          <button
            type="button"
            className={buttonClass}
            onClick={() =>
              cardReturn.kind === 'retry' ? location.reload() : void tryCardCheck(cardReturn.child)
            }
          >
            Try again
          </button>
        </div>
      )}
    </>
  );
  const plan = (
    <Panel id="plan" title="Family plan">
      <p className="m-0 text-[#bcbcbc]">
        Everyone who bought one of the apps already has myself.md included. A Family plan adds
        [FAMILY STORAGE] and agent use for up to 6 people.
      </p>
      <div className="flex justify-between border-t border-border py-2">
        <span className="text-[#aaaaaa]">Price</span>
        <span>[FAMILY PRICE]</span>
      </div>
      <PrimaryLink href="/pricing">See plans</PrimaryLink>
    </Panel>
  );
  if (!family)
    return (
      <>
        <PageHeader
          title="Family"
          description="A family lets you share with everyone in it at once, and lets a guardian look after a child’s data. Being in a family shares nothing by itself."
        />
        {noticeLine}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-4">
          <Panel id="start" title="Start a family">
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void start();
              }}
            >
              <label className="flex flex-col gap-1.5">
                <span className="text-[#aaaaaa]">Family name</span>
                <input
                  className={fieldClass}
                  maxLength={60}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <button
                type="submit"
                disabled={!name.trim()}
                className={`${primaryClass} self-start`}
              >
                Start a family
              </button>
            </form>
            <p className="m-0 text-xs text-[#9a9a9a]">
              You can be in one family. To join someone else’s, open the invite link they send you.
            </p>
          </Panel>
          {plan}
        </div>
      </>
    );
  const me = family.members.find((member) => member.you);
  const organizer = state.you.role === 'organizer';
  const wards = family.members.filter(
    (member) => member.under_consent_age && member.guardian?.id === me?.id,
  );
  const canRemove = (/** @type {Member} */ member) =>
    !member.you && (organizer || (member.under_consent_age && member.guardian?.id === me?.id));
  return (
    <>
      <PageHeader
        title={family.name}
        description={`${family.members.length} ${family.members.length === 1 ? 'person' : 'people'}. Being in a family shares nothing by itself: everyone starts private and picks what to share.`}
        action={
          state.you.under_consent_age ? undefined : (
            <button
              type="button"
              className={buttonClass}
              onClick={() => setDialog({ kind: 'leave' })}
            >
              Leave family
            </button>
          )
        }
      />
      {noticeLine}
      <div
        role="region"
        aria-label="Family members"
        tabIndex={0}
        className="relative overflow-x-auto rounded-xl border border-border bg-card"
      >
        <table className="w-full min-w-[560px] border-collapse text-left">
          <thead>
            <tr className="border-b border-border text-[#aaaaaa]">
              <th scope="col" className="px-4 py-3 font-medium">
                Person
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Role
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Who controls their data
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                Storage
              </th>
              <th scope="col" className="px-4 py-3">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {family.members.map((member) => (
              <tr key={member.id} className="border-b border-border last:border-0">
                <th scope="row" className="px-4 py-3 font-medium">
                  {nameOf(member)}
                  {member.you && ' (you)'}
                </th>
                <td className="px-4 py-3">
                  {member.role === 'organizer'
                    ? 'Organizer'
                    : member.under_consent_age
                      ? 'Child'
                      : 'Member'}
                </td>
                <td className="px-4 py-3 text-[#bcbcbc]">
                  {member.under_consent_age
                    ? `${member.guardian?.id === me?.id ? 'You' : (member.guardian?.name ?? 'Someone')}, as guardian`
                    : member.you
                      ? 'You'
                      : nameOf(member)}
                </td>
                <td className="px-4 py-3 text-right font-mono text-xs whitespace-nowrap">
                  {/* Only your own and your child's (under the consent age); others stay private. */}
                  {member.storage_bytes === null ? (
                    <span className="text-[#9a9a9a]">
                      <span aria-hidden="true">—</span>
                      <span className="sr-only">Not shown</span>
                    </span>
                  ) : (
                    formatBytes(member.storage_bytes)
                  )}
                </td>
                <td className="px-4 py-3 text-right">
                  {canRemove(member) && (
                    <button
                      type="button"
                      className="underline underline-offset-3 hover:text-white"
                      onClick={() => setDialog({ kind: 'remove', member })}
                    >
                      Remove<span className="sr-only"> {nameOf(member)}</span>
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-4">
        {organizer && <InviteSomeone source={source} state={state} onState={setState} />}
        {wards.map((ward) => (
          <Panel
            key={ward.id}
            id={`guardian-${ward.id}`}
            title={`You’re ${nameOf(ward)}’s guardian`}
          >
            <p className="m-0 text-[#bcbcbc]">
              You decide what {nameOf(ward)}’s devices upload and who in the family sees it.{' '}
              {nameOf(ward)} can only receive shares from this family, and no outside assistants can
              connect to {nameOf(ward)}’s account. When {nameOf(ward)} reaches the age of digital
              consent, they manage it themselves.
            </p>
            {ward.guardian_consent?.required && (
              <ul className="m-0 flex list-none flex-col gap-3 border-t border-border p-0 pt-3">
                {purposes.map((purpose) => {
                  const given = ward.guardian_consent?.[purpose.id] === true;
                  const latest = ward.guardian_consent?.records?.find(
                    (record) => record.purpose === purpose.id,
                  );
                  const verified = ward.guardian_consent?.records?.find(
                    (record) => record.purpose === purpose.id && record.status === 'verified',
                  );
                  return (
                    <li key={purpose.id} className="flex flex-col gap-1.5">
                      <span className="font-medium">{purpose.title}</span>
                      {given ? (
                        <span className="text-xs text-[#9a9a9a]">
                          Parental consent verified
                          {verified?.verified ? ` ${shortDay(verified.verified)}` : ''}
                          {verified?.method ? ` · ${verified.method.replaceAll('_', ' ')}` : ''}
                          {verified ? ` · notice version ${verified.notice_version}` : ''}
                        </span>
                      ) : null}
                      {given ? null : latest?.status === 'pending' &&
                        ward.guardian_consent?.verification === 'card_check' ? (
                        <>
                          <span className="text-xs text-[#f0b36a]">
                            Requested {shortDay(latest.requested)}. Waiting for your card check.
                            Until then, {purpose.without}.
                          </span>
                          <button
                            type="button"
                            className={buttonClass}
                            onClick={() => void tryCardCheck(ward.id)}
                          >
                            Finish with a card check
                            <span className="sr-only"> for {purpose.title.toLowerCase()}</span>
                          </button>
                        </>
                      ) : latest?.status === 'pending' ? (
                        <span className="text-xs text-[#f0b36a]">
                          Requested {shortDay(latest.requested)}. Verification isn’t available yet,
                          so until it is, {purpose.without}.
                        </span>
                      ) : (
                        <>
                          <span className="text-xs text-[#f0b36a]">
                            Needs your verified consent. Until then, {purpose.without}.
                          </span>
                          <button
                            type="button"
                            className={buttonClass}
                            onClick={() => {
                              setAgreed(false);
                              setDialog({ kind: 'consent', member: ward, purpose: purpose.id });
                            }}
                          >
                            Give consent
                            <span className="sr-only"> to {purpose.title.toLowerCase()}</span>
                          </button>
                        </>
                      )}
                      {given || latest?.status === 'pending' ? (
                        <button
                          type="button"
                          className="self-start text-xs text-[#bcbcbc] underline underline-offset-3 hover:text-white"
                          onClick={() =>
                            setDialog({ kind: 'withdraw', member: ward, purpose: purpose.id })
                          }
                        >
                          Withdraw consent
                          <span className="sr-only"> to {purpose.title.toLowerCase()}</span>
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <CloudLink href={`/cloud/sharing?owner=${encodeURIComponent(ward.id)}`}>
                Manage {nameOf(ward)}’s sharing
              </CloudLink>
              {ward.under_consent_age && (
                <button
                  type="button"
                  className={dangerClass}
                  onClick={() => setDialog({ kind: 'delete', member: ward })}
                >
                  Delete {nameOf(ward)}’s data
                </button>
              )}
            </div>
          </Panel>
        ))}
        {state.you.under_consent_age && state.you.guardian && (
          <Panel
            id="your-guardian"
            title={`${state.you.guardian.name ?? 'Someone'} is your guardian`}
          >
            <p className="m-0 text-[#bcbcbc]">
              Until you reach the age of digital consent, your guardian decides what your devices
              upload and who in the family sees it. After that, you manage it yourself.
            </p>
            {me?.guardian_consent?.required && !me.guardian_consent.collection && (
              <span className="text-xs text-[#f0b36a]">
                Your guardian hasn’t verified consent to storing your data yet, so your apps can’t
                upload.
              </span>
            )}
          </Panel>
        )}
        {plan}
      </div>
      {dialog?.kind === 'leave' && (
        <Confirm
          title={`Leave the ${family.name}?`}
          description="Your family shares end at once, and you stop seeing what the family shares with you. Shares with single people stay."
          confirmLabel="Leave family"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            setState(await source.leaveFamily());
            setNotice('You left the family.');
          }}
        />
      )}
      {dialog?.kind === 'remove' && (
        <Confirm
          title={`Remove ${nameOf(dialog.member)} from the family?`}
          description={`${nameOf(dialog.member)}’s family shares end at once, and they stop seeing what the family shares. Shares with single people stay.`}
          confirmLabel="Remove"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            setState(await source.removeMember(dialog.member.id));
            setNotice(`${nameOf(dialog.member)} is no longer in the family.`);
          }}
        />
      )}
      {dialog?.kind === 'consent' && (
        <Confirm
          title={`Consent to ${dialog.purpose === 'collection' ? 'storing' : 'sharing'} ${nameOf(dialog.member)}’s data`}
          description={
            legalNotice ? forChild(legalNotice.title, nameOf(dialog.member)) : 'Loading the notice…'
          }
          confirmLabel={
            dialog.member.guardian_consent?.verification === 'card_check'
              ? 'Continue to card check'
              : 'Continue to verification'
          }
          ready={agreed && Boolean(legalNotice)}
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const result = await source.requestConsent({
              child: dialog.member.id,
              purpose: dialog.purpose,
              notice_version: legalNotice?.version ?? '',
            });
            setState(result);
            if (result.consent.verification === 'card_check')
              await goToCardCheck(source, dialog.member.id);
            else
              setNotice(
                'Your consent request is saved. It counts once you complete a verification, which isn’t available yet.',
              );
          }}
        >
          {legalNotice && (
            <div
              role="document"
              aria-label="Consent notice"
              className="flex max-h-[40vh] flex-col gap-3 overflow-auto rounded-lg border border-border bg-[#080808] p-3.5"
            >
              {legalNotice.sections.map((section) => (
                <section key={section.heading} className="flex flex-col gap-1">
                  <h3 className="m-0 text-[13px] font-semibold">
                    {forChild(section.heading, nameOf(dialog.member))}
                  </h3>
                  <p className="m-0 leading-relaxed text-[#bcbcbc]">
                    {forChild(section.body, nameOf(dialog.member))}
                  </p>
                </section>
              ))}
              {legalNotice.status === 'draft_pending_legal_review' && (
                <p className="m-0 text-xs text-[#9a9a9a]">
                  Draft, pending legal review · version {legalNotice.version}
                </p>
              )}
            </div>
          )}
          <label className="flex min-h-10 items-center gap-2.5">
            <input
              type="checkbox"
              className="size-4 accent-[#ededed]"
              checked={agreed}
              onChange={(event) => setAgreed(event.target.checked)}
            />
            I’m {nameOf(dialog.member)}’s parent or legal guardian and I’ve read this notice
          </label>
          {dialog.member.guardian_consent?.verification === 'card_check' && (
            <p className="m-0 text-[#bcbcbc]">
              Next, a card check confirms you’re an adult: a 0.50 charge that is refunded right
              away. Stripe handles your card on its own page; we never see or keep card details.
            </p>
          )}
        </Confirm>
      )}
      {dialog?.kind === 'withdraw' && (
        <Confirm
          title={`Withdraw consent to ${dialog.purpose === 'collection' ? 'storing' : 'sharing'} ${nameOf(dialog.member)}’s data?`}
          description={
            purposes
              .find((purpose) => purpose.id === dialog.purpose)
              ?.withdraw(nameOf(dialog.member)) ?? ''
          }
          confirmLabel="Withdraw consent"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const result = await source.withdrawConsent({
              child: dialog.member.id,
              purpose: dialog.purpose,
            });
            setState(result);
            setNotice(
              dialog.purpose === 'collection'
                ? `Consent withdrawn. ${nameOf(dialog.member)}’s apps no longer upload.`
                : `Consent withdrawn. Nothing of ${nameOf(dialog.member)}’s is shared now.`,
            );
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteData
          choices={appIds}
          title={`Delete ${nameOf(dialog.member)}’s data`}
          description={`Removes it everywhere at once: from ${nameOf(dialog.member)}’s store, from everyone it was shared with, and from any insight that cited it. This can’t be undone.`}
          whose={`${nameOf(dialog.member)}’s`}
          onDelete={(selection) => source.deleteChildData(dialog.member.id, selection)}
          onClose={() => setDialog(null)}
          onDone={(job, run) => {
            if (job.status === 'completed')
              setNotice(
                [
                  `Deleted ${nameOf(dialog.member)}’s data. It no longer shows anywhere; stored copies are erased within 24 hours.`,
                  ...deleteDetails(job),
                ].join(' '),
              );
            else {
              // A big delete goes on in the background; it's hidden everywhere already.
              setNotice('');
              followDelete({ ...run, job });
            }
          }}
        />
      )}
    </>
  );
}
