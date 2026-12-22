import { useEffect, useState } from 'react';
import { primaryClass } from './dialog.js';
import { Avatar, CloudLink, navigate, setFlash, shortDay } from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./synthetic-sharing.js').InvitePreview} InvitePreview */

/** Accept a share invite. The token is in the URL fragment, so it never reaches server logs.
 * @param {{source:CloudSource}} props */
export function InvitePage({ source }) {
  const [token, setToken] = useState(() => decodeURIComponent(location.hash.slice(1)));
  const [preview, setPreview] = useState(/** @type {InvitePreview|null} */ (null));
  const [categories, setCategories] = useState(
    /** @type {import('./source.js').Shares['categories']} */ ([]),
  );
  const [error, setError] = useState(token ? '' : 'This link is missing its invite code.');
  const [accepting, setAccepting] = useState(false);
  useEffect(() => {
    // A second invite link opened in the same tab changes only the fragment.
    const onHash = () => {
      const next = decodeURIComponent(location.hash.slice(1));
      setPreview(null);
      setAccepting(false);
      setError(next ? '' : 'This link is missing its invite code.');
      setToken(next);
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (!token) return undefined;
    let active = true;
    Promise.all([source.invitePreview(token), source.shares()])
      .then(([result, shares]) => {
        if (!active) return undefined;
        setPreview(result);
        setCategories(shares.categories);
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
  const name = preview?.from.name ?? 'Someone';
  const on = preview ? categories.filter((c) => preview.categories[c.id] !== 'off') : [];
  const accept = async () => {
    setAccepting(true);
    try {
      await source.acceptInvite(token);
      setFlash(`${name} now shares ${on.map((c) => c.label.toLowerCase()).join(', ')} with you.`);
      navigate(
        preview ? `/cloud/shared?person=${encodeURIComponent(preview.from.id)}` : '/cloud/shared',
      );
    } catch (reason) {
      setAccepting(false);
      setError(
        reason instanceof Error ? reason.message : 'This invite can’t be used with your account.',
      );
    }
  };
  return (
    <section
      aria-labelledby="invite"
      className="flex max-w-[560px] flex-col gap-4 rounded-xl border border-border bg-card p-5"
    >
      {!preview ? (
        <>
          <h1 id="invite" className="m-0 text-[22px] font-semibold">
            Share invite
          </h1>
          <p
            role={error ? 'alert' : 'status'}
            className={`m-0 ${error ? 'text-[#f08484]' : 'text-[#aaaaaa]'}`}
          >
            {error || 'Opening the invite…'}
          </p>
          {error && <CloudLink href="/cloud/shared">Shared with me</CloudLink>}
        </>
      ) : (
        <>
          <div className="flex items-center gap-3">
            <Avatar initial={preview.from.initial} size="md" />
            <h1 id="invite" className="m-0 text-[22px] font-semibold">
              {name} wants to share with you
            </h1>
          </div>
          <p className="m-0 text-[#bcbcbc]">
            If you accept, you’ll see {name}’s{' '}
            {on.map((c) => c.label.toLowerCase()).join(', ') || 'data'}, and so will the AI
            assistants you connect. {name} can stop sharing at any time. The invite works once and
            expires {shortDay(preview.expires)}.
          </p>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {categories.map((category) => (
              <li
                key={category.id}
                className="flex justify-between gap-3 border-b border-border pb-1.5 last:border-0"
              >
                <span>{category.label}</span>
                <span className={preview.categories[category.id] === 'off' ? 'text-[#8a8a8a]' : ''}>
                  {preview.categories[category.id] === 'off' ? 'Not shared' : 'Shared'}
                </span>
              </li>
            ))}
          </ul>
          {error && (
            <p role="alert" className="m-0 text-[#f08484]">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-3">
            <CloudLink href="/cloud">Not now</CloudLink>
            <button
              type="button"
              disabled={accepting || Boolean(error)}
              className={primaryClass}
              onClick={() => void accept()}
            >
              {accepting ? 'Accepting…' : 'Accept'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
