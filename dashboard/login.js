/* The sign-in page at /login for OAuth clients (MCP assistants, the phone app): the authorization
   server sends them here with `client_id`. The web app itself signs in on /dashboard. */
import { useEffect, useState } from 'react';
import { AccountError } from './account-error.js';
import { errorJSON } from '../packages/support-chat/errors.js';
import { providerLogos } from '../server/provider-logos.js';
import { initializeSession, signIn } from './session.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './components/ui/card.js';
import { brandLockup, brandLockupOf } from '../core/brand-mark.js';
import { brand } from './cloud/brand.js';

function BrandWordmark() {
  // Another host's brand shows its own mark and name (core/brand-mark.js, core/brands.js).
  if (brand.key !== 'myselfmd')
    return (
      <span
        className="dashboard-wordmark flex items-center gap-2.5"
        dangerouslySetInnerHTML={{ __html: brandLockupOf(brand.name, brand.key) }}
      />
    );
  return (
    <span
      className="dashboard-wordmark flex items-center gap-2.5"
      dangerouslySetInnerHTML={{ __html: brandLockup }}
    />
  );
}

/** /login: continues a provider-hinted login, else offers the providers. Without `client_id`
 * there is nothing to authorize, so it goes to the web app. */
export function LoginPage() {
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!new URLSearchParams(location.search).has('client_id')) {
      location.replace('/dashboard');
      return undefined;
    }
    let active = true;
    initializeSession()
      .catch((/** @type {unknown} */ error) => {
        if (active) setNotice(errorJSON(error));
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, []);
  return <LoginCard ready={ready} notice={notice} />;
}

/** @param {{ready:boolean,notice?:string}} props */
function LoginCard({ ready, notice = '' }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** @param {'apple'|'github'|'google'|'reviewer'} provider */
  async function login(provider) {
    setBusy(true);
    setError('');
    try {
      await signIn(provider);
    } catch (reason) {
      setError(errorJSON(reason));
      setBusy(false);
    }
  }
  return (
    <div className="dashboard-sign-in flex min-h-full flex-1 flex-col">
      <header className="flex min-h-14 shrink-0 items-center border-b bg-background px-5 sm:px-8">
        <BrandWordmark />
      </header>
      <div className="flex flex-1 flex-col items-center justify-start px-4 py-6 sm:justify-center sm:px-6 sm:py-12 min-h-[calc(100svh-3.5rem)]">
        <Card className="w-full max-w-[440px] gap-5 rounded-xl border-border bg-card py-6 sm:gap-6 sm:py-8 text-card-foreground shadow-none">
          <CardHeader className="gap-2 px-5 sm:gap-3 sm:px-8">
            <CardTitle className="text-2xl leading-tight tracking-[-0.02em] sm:text-[26px]">
              <h1>Sign in to {brand.name}</h1>
            </CardTitle>
            <CardDescription className="text-sm leading-relaxed text-muted-foreground sm:text-base">
              {brand.key === 'myselfmd'
                ? 'Use the same account as your myself.md apps.'
                : brand.accountNote}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 px-5 sm:space-y-6 sm:px-8">
            {(error || notice) && (
              <AccountError
                error={error || notice}
                actionHref={null}
                actionLabel="Start sign-in again"
              />
            )}
            <div className="space-y-2.5">
              {
                /** @type {const} */ (['apple', 'github', 'google']).map((provider) => (
                  <button
                    key={provider}
                    type="button"
                    className="grid min-h-12 w-full touch-manipulation select-none active:bg-accent grid-cols-[20px_1fr_20px] items-center gap-2 rounded-[9px] border border-input text-foreground px-3 py-3 sm:gap-3 sm:px-[18px] text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-current disabled:pointer-events-none disabled:opacity-50 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent"
                    disabled={!ready || busy}
                    onClick={() => void login(provider)}
                  >
                    <span
                      aria-hidden="true"
                      dangerouslySetInnerHTML={{ __html: providerLogos[provider] }}
                    />
                    <span>
                      Continue with{' '}
                      {provider === 'github' ? 'GitHub' : provider === 'apple' ? 'Apple' : 'Google'}
                    </span>
                  </button>
                ))
              }
            </div>
            <nav
              className="flex flex-wrap items-center justify-between gap-x-4 text-[13px] text-muted-foreground"
              aria-label="Other sign-in options"
            >
              <button
                type="button"
                className="min-h-11 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-current disabled:pointer-events-none disabled:opacity-50"
                disabled={!ready || busy}
                onClick={() => void login('reviewer')}
              >
                Reviewer sign-in
              </button>
              <a
                href={brand.home}
                className="flex min-h-11 items-center underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-current"
              >
                Back to {brand.name}
              </a>
            </nav>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
