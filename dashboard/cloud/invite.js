import { brand } from './brand.js';
import { useEffect, useState } from 'react';
import { primaryClass } from './dialog.js';
import { Avatar, CloudLink, navigate, setFlash, shortDay } from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./synthetic-sharing.js').InvitePreview} SharePreview */
/** @typedef {import('./synthetic-family.js').FamilyInvitePreview} FamilyPreview */

/** @param {{preview:SharePreview}} props */
function ShareInvite({ preview }) {
  const name = preview.from.name ?? 'Someone';
  const on = preview.labels.filter((c) => preview.categories[c.id] !== 'off');
  return (
    <>
      <div className="flex items-center gap-3">
        <Avatar initial={preview.from.initial} size="md" />
        <h1 id="invite" className="m-0 text-[22px] font-semibold">
          {name} wants to share with you
        </h1>
      </div>
      <p className="m-0 text-secondary-foreground">
        If you accept, you’ll see {name}’s{' '}
        {on.map((c) => c.label.toLowerCase()).join(', ') || 'data'}, and so will the AI assistants
        you connect. {name} can stop sharing at any time. The invite works once and expires{' '}
        {shortDay(preview.expires)}.
      </p>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {preview.labels.map((category) => (
          <li
            key={category.id}
            className="flex justify-between gap-3 border-b border-border pb-1.5 last:border-0"
          >
            <span>{category.label}</span>
            <span
              className={preview.categories[category.id] === 'off' ? 'text-muted-foreground' : ''}
            >
              {preview.categories[category.id] === 'off' ? 'Not shared' : 'Shared'}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** @param {{preview:FamilyPreview,confirmed:boolean,onConfirm:(value:boolean)=>void}} props */
function FamilyJoin({ preview, confirmed, onConfirm }) {
  const name = preview.from.name ?? 'Someone';
  const guardian = preview.guardian?.name ?? name;
  return (
    <>
      <div className="flex items-center gap-3">
        <Avatar initial={preview.from.initial} size="md" />
        <h1 id="invite" className="m-0 text-[22px] font-semibold">
          Join the {preview.family.name}
        </h1>
      </div>
      <p className="m-0 text-secondary-foreground">
        {name} invited you
        {preview.role === 'child' ? ' as a child.' : ' as a member.'} Joining a family shares
        nothing by itself: you start private and pick what to share with them.
      </p>
      {preview.role === 'child' && (
        <div className="flex flex-col gap-2 rounded-2xl border border-cl-warning-border bg-cl-warning-bg p-3 text-cl-warning">
          <p className="m-0">
            {guardian} will be your guardian. Until you reach the age of digital consent, {guardian}{' '}
            decides what your devices upload and who in the family sees it, and only this family can
            share with you. After that, you manage it yourself.
          </p>
          <label className="flex min-h-10 items-center gap-2.5 text-foreground">
            <input
              type="checkbox"
              className="size-5 accent-primary"
              checked={confirmed}
              onChange={(event) => onConfirm(event.target.checked)}
            />
            I understand {guardian} will be my guardian
          </label>
        </div>
      )}
    </>
  );
}

/** Accept a share or family invite. The token is in the URL fragment, so it never reaches server
 * logs. @param {{source:CloudSource}} props */
export function InvitePage({ source }) {
  const [token, setToken] = useState(() => decodeURIComponent(location.hash.slice(1)));
  const [preview, setPreview] = useState(/** @type {SharePreview|FamilyPreview|null} */ (null));
  const [error, setError] = useState(token ? '' : 'This link is missing its invite code.');
  const [accepting, setAccepting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    // A second invite link opened in the same tab changes only the fragment.
    const onHash = () => {
      const next = decodeURIComponent(location.hash.slice(1));
      setPreview(null);
      setAccepting(false);
      setConfirmed(false);
      setError(next ? '' : 'This link is missing its invite code.');
      setToken(next);
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (!token) return undefined;
    let active = true;
    source
      .invitePreview(token)
      .then((result) => {
        if (active) setPreview(result);
        return undefined;
      })
      .catch((reason) => {
        if (active)
          setError(
            reason instanceof Error
              ? reason.message
              : 'This invite has expired or was already used.',
          );
      });
    return () => {
      active = false;
    };
  }, [source, token]);
  const child = preview?.kind === 'family' && preview.role === 'child';
  const accept = async () => {
    if (!preview) return;
    setAccepting(true);
    setError('');
    try {
      await source.acceptInvite(token, child ? { confirm_role: 'child' } : {});
      const name = preview.from.name ?? 'Someone';
      if (preview.kind === 'family') {
        setFlash(`You joined the ${preview.family.name}. You share nothing until you choose to.`);
        navigate('/dashboard/family');
      } else {
        const on = preview.labels.filter((c) => preview.categories[c.id] !== 'off');
        setFlash(`${name} now shares ${on.map((c) => c.label.toLowerCase()).join(', ')} with you.`);
        navigate(`/dashboard/shared?person=${encodeURIComponent(preview.from.id)}`);
      }
    } catch (reason) {
      setAccepting(false);
      setError(
        reason instanceof Error ? reason.message : 'This invite can’t be used with your account.',
      );
    }
  };
  return (
    <section aria-labelledby="invite" className="flex max-w-[560px] flex-col gap-4 cl-card p-5">
      {!preview ? (
        <>
          <h1 id="invite" className="m-0 text-[22px] font-semibold">
            Invite
          </h1>
          <p
            role={error ? 'alert' : 'status'}
            className={`m-0 ${error ? 'text-destructive' : 'text-muted-foreground'}`}
          >
            {error || 'Opening the invite…'}
          </p>
          {error && <CloudLink href="/dashboard">Back to {brand.service}</CloudLink>}
        </>
      ) : (
        <>
          {preview.kind === 'family' ? (
            <FamilyJoin preview={preview} confirmed={confirmed} onConfirm={setConfirmed} />
          ) : (
            <ShareInvite preview={preview} />
          )}
          {error && (
            <p role="alert" className="m-0 text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-3">
            <CloudLink href="/dashboard">Not now</CloudLink>
            <button
              type="button"
              disabled={accepting || (child && !confirmed)}
              className={primaryClass}
              onClick={() => void accept()}
            >
              {accepting ? 'Joining…' : preview.kind === 'family' ? 'Join family' : 'Accept'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
