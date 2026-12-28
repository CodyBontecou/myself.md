import { brand } from './brand.js';
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { createSyntheticSource } from './source.js';
import { createLiveSource } from './live-source.js';
import {
  api,
  hasSession,
  initializeSession,
  signIn,
  signInProviders,
  signOut,
  signedOutByPage,
} from '../session.js';
import { MePage, warmMe } from './me.js';
import { AppsPage } from './apps.js';
import { SharingPage, viewerChanged } from './sharing.js';
import { SharePage } from './share.js';
import { ComparePage } from './compare.js';
import { InvitePage } from './invite.js';
import { FamilyPage } from './family.js';
import { AccessPage } from './access.js';
import { AcrossPage } from './across.js';
import { AgentsPage } from './agents.js';
import { ClinicsPage } from './clinics.js';
import { CloudLink, PageHeader, Skeleton, setPreviewing } from './ui.js';
import { claudeOff, featuresOf } from './features.js';
import { onlyApp, scopedSource } from './scope.js';

/** @typedef {import('./source.js').Viewer} Viewer */
/** @typedef {import('./features.js').ClaudeFeatures} ClaudeFeatures */
/** `label` is the menu's word, `title` the page's when it says more.
 * @typedef {{id:string,label:string,title?:string,path:string}} CloudPage */

/** The health explorer (docs/cloud/explorer.md): the Health.md build only, so myself.md's bundle
 * holds none of it (dashboard/build-flags.d.ts). */
const Explorer = globalThis.HEALTHMD_WEB ? lazy(() => import('./explorer/index.js')) : null;
const explorerMenu = /** @type {CloudPage[]} */ (
  globalThis.HEALTHMD_WEB
    ? [
        { id: 'metrics', label: 'Metrics', path: '/dashboard/metrics' },
        { id: 'days', label: 'Days', path: '/dashboard/days' },
        { id: 'patterns', label: 'Patterns', path: '/dashboard/patterns' },
        { id: 'reviews', label: 'Reviews', path: '/dashboard/review' },
      ]
    : []
);
/** Pages opened from the explorer's own; the menu marks the page they belong to. */
const explorerDetails = /** @type {CloudPage[]} */ (
  globalThis.HEALTHMD_WEB
    ? [
        { id: 'metrics', label: 'Metric', path: '/dashboard/metric' },
        { id: 'days', label: 'Day', path: '/dashboard/day' },
      ]
    : []
);
/** @param {CloudPage|null} page */
const explores = (page) =>
  Boolean(Explorer && page && [...explorerMenu, ...explorerDetails].includes(page)) ||
  Boolean(Explorer && page?.id === 'me');

/** @type {CloudPage} */
const agents = { id: 'agents', label: 'Agents and insights', path: '/dashboard/agents' };
/** The menu, in the order of the design. Paths stay under /dashboard. A one-app host (scope.js) has
 * no cross-app page: Across apps lines up several apps. */
const menu = /** @type {CloudPage[]} */ ([
  { id: 'me', label: 'Me', path: '/dashboard' },
  ...explorerMenu,
  { id: 'across', label: 'Across apps', path: '/dashboard/across' },
  ...(globalThis.HEALTHMD_WEB ? [] : [agents]),
  { id: 'compare', label: 'Compare', path: '/dashboard/compare' },
  { id: 'sharing', label: 'Sharing', path: '/dashboard/sharing' },
  { id: 'family', label: 'Family', path: '/dashboard/family' },
  { id: 'clinics', label: 'Clinics', path: '/dashboard/clinics' },
  ...(globalThis.HEALTHMD_WEB ? [agents] : []),
  {
    id: 'access',
    label: 'Who looked',
    title: 'Who looked at my data',
    path: '/dashboard/access',
  },
  { id: 'apps', label: 'Apps and storage', path: '/dashboard/apps' },
]).filter((page) => !onlyApp || page.id !== 'across');
/** The Health.md menu in three groups: the person's health, who it is shared with, and what reads
 * and stores it. One list elsewhere. */
const groups = globalThis.HEALTHMD_WEB
  ? [
      ['me', 'metrics', 'days', 'patterns', 'reviews'],
      ['compare', 'sharing', 'family', 'clinics'],
      ['agents', 'access', 'apps'],
    ].map((ids) => menu.filter(({ id }) => ids.includes(id)))
  : [menu];
/** @type {CloudPage} */
const newShare = { id: 'sharing', label: 'New share', path: '/dashboard/sharing/new' };
/** @type {CloudPage} */
const invite = { id: 'sharing', label: 'Share invite', path: '/dashboard/invite' };
/** "Shared with me" is part of Sharing (owner, 2026-12-27). Its old address, in bookmarks and
 * older links, opens Sharing and keeps `?person=`. */
const oldSharedPath = '/dashboard/shared';

/** With in-app Claude off (owner, 2026-12-24), the Agents page is only the assistants people connect
 * over MCP. @param {CloudPage} page @param {ClaudeFeatures} features */
function labelOf(page, features) {
  if (page.id !== 'agents' || features.ask || features.insights) return page.label;
  return 'Assistants';
}

/** @param {string} pathname */
function pageFor(pathname) {
  const path = pathname.replace(/\/+$/, '') || '/dashboard';
  if (path === newShare.path) return newShare;
  if (path === invite.path) return invite;
  return (
    [...menu, ...explorerDetails].find(
      (page) => page.path === (path === oldSharedPath ? '/dashboard/sharing' : path),
    ) ?? null
  );
}

function Wordmark() {
  return <span className="cl-wordmark">{brand.name}</span>;
}

const accountLinkClass =
  'flex min-h-10 items-center text-left text-[16px] text-muted-foreground no-underline underline-offset-3 hover:text-foreground hover:underline';

/** Usage analytics exist on myself.md only (server/hosts.js: off on cloud.healthmd.app). */
const usageAnalytics = brand.key === 'myselfmd';
/** The account's own settings, signed in only: sign-in methods, the analytics choice, product
 * analytics for operators and account deletion (the old dashboard's account menu). */
function AccountLinks() {
  const [operator, setOperator] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    // No product analytics on another brand's host (server/hosts.js `analytics`), so no
    // analytics items in its menu (owner, 2026-12-27).
    if (!usageAnalytics) return undefined;
    let active = true;
    api('/api/analytics/access')
      .then((result) => {
        if (active) setOperator(/** @type {{operator:boolean}} */ (result).operator === true);
        return undefined;
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        className={accountLinkClass}
        onClick={() => {
          setError('');
          api('/api/account-logins')
            .then((result) => {
              location.assign(/** @type {{handoff:{url:string}}} */ (result).handoff.url);
              return undefined;
            })
            .catch((/** @type {unknown} */ reason) =>
              setError(
                reason instanceof Error ? reason.message : 'Connected logins could not open.',
              ),
            );
        }}
      >
        Connected logins
      </button>
      {usageAnalytics && (
        <button
          type="button"
          className={accountLinkClass}
          onClick={() => window.dispatchEvent(new Event('myself-analytics-preferences'))}
        >
          Analytics preferences
        </button>
      )}
      {operator && (
        <a href="/operator/analytics" className={accountLinkClass}>
          Product analytics
        </a>
      )}
      <a href="/delete-account" className={accountLinkClass}>
        Delete account
      </a>
      {error && (
        <p role="alert" className="cl-problem">
          {error}
        </p>
      )}
    </div>
  );
}

/** @param {{active:string|null,viewer:Viewer|null,features:ClaudeFeatures,open:boolean,onToggle:()=>void,onNavigate:()=>void,onSignOut:(()=>void)|null}} props */
function CloudNav({ active, viewer, features, open, onToggle, onNavigate, onSignOut }) {
  return (
    <nav
      aria-label={brand.name}
      className="cloud-nav flex flex-col gap-7 md:sticky md:top-0 md:max-h-svh md:w-[210px] md:shrink-0 md:self-start md:overflow-y-auto lg:w-[240px]"
    >
      <div className="flex min-h-11 items-center justify-between gap-3">
        <CloudLink href="/dashboard" className="flex min-w-0 flex-col text-foreground no-underline">
          <Wordmark />
          {viewer && (
            <span className="cl-small truncate">
              {viewer.name}
              <span className="sr-only">, {viewer.plan}</span>
            </span>
          )}
        </CloudLink>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="cloud-menu"
          onClick={onToggle}
          className="cl-btn min-h-11 px-4 md:hidden"
        >
          {open ? 'Close' : 'Menu'}
        </button>
      </div>
      <div id="cloud-menu" className={`${open ? 'flex' : 'hidden'} flex-col gap-7 md:flex`}>
        {groups.map((group) => (
          <div key={group[0]?.id} className="flex flex-col">
            {group.map((page) => (
              <CloudLink
                key={page.id}
                href={page.path}
                aria-current={page.id === active ? 'page' : undefined}
                onClick={onNavigate}
                className={`flex min-h-12 items-center text-[20px] no-underline underline-offset-3 hover:underline md:min-h-11 md:text-[18px] ${
                  page.id === active
                    ? 'font-bold text-foreground'
                    : 'text-foreground md:text-muted-foreground md:hover:text-foreground'
                }`}
              >
                {page.id === active ? (
                  <mark>{labelOf(page, features)}</mark>
                ) : (
                  labelOf(page, features)
                )}
              </CloudLink>
            ))}
          </div>
        ))}
        {onSignOut && (
          <div className="flex flex-col">
            <AccountLinks />
            <button type="button" className={accountLinkClass} onClick={onSignOut}>
              Sign out
            </button>
          </div>
        )}
      </div>
    </nav>
  );
}

/** While sign-in is checked (Health.md build, dashboard/build-flags.d.ts): the menu as it will be and the page's skeleton, so
 * a signed-in person sees the app's shape at once and nothing moves when it arrives.
 * @param {{pathname:string}} props */
function CheckingShell({ pathname }) {
  return (
    <div className="cloud-app flex min-h-svh flex-col bg-background text-foreground md:flex-row">
      <CloudNav
        active={pageFor(pathname)?.id ?? null}
        viewer={null}
        features={claudeOff}
        open={false}
        onToggle={() => {}}
        onNavigate={() => {}}
        onSignOut={null}
      />
      <main className="cloud-main flex min-w-0 flex-1 flex-col gap-6 px-[clamp(16px,3vw,48px)] pt-4 pb-14 md:pt-8">
        <Skeleton label="Signing in…" />
      </main>
    </div>
  );
}

/** sessionStorage key: this tab shows the synthetic preview instead of the signed-in account. */
const previewKey = 'myselfmd-cloud-preview';
/** sessionStorage key: the preview shows weekly insights, as when the server turns them on. */
const previewInsightsKey = 'myselfmd-cloud-preview-insights';
/** sessionStorage key: the preview family has only Health.md data, as in the family beta's first week. */
const previewHealthOnlyKey = 'myselfmd-cloud-preview-health-only';
/** sessionStorage key: on a one-app host, the preview family also holds other apps' data, as a real
 * account can (scripts/verify-cloud-web.js checks those pages stay Health.md-only). */
const previewAllAppsKey = 'myselfmd-cloud-preview-all-apps';
/** sessionStorage key: the Clinics preview (`?preview=synthetic&clinics=none|ending`). */
const previewClinicsKey = 'myselfmd-cloud-preview-clinics';

/** @param {string|null} value @returns {import('./synthetic-clinics.js').ClinicPreview} */
const clinicPreview = (value) => (value === 'none' || value === 'ending' ? value : 'connected');

/** @param {{error:string,onPreview:()=>void}} props */
function CloudSignIn({ error, onPreview }) {
  const [busy, setBusy] = useState(false);
  /** @param {'apple'|'github'|'google'|'reviewer'} provider */
  const start = (provider) => {
    setBusy(true);
    signIn(provider).catch(() => setBusy(false));
  };
  const problem = signInProviders()?.length === 0;
  return (
    <div className="cloud-app flex min-h-svh flex-col justify-between gap-10 px-[clamp(20px,5vw,72px)] py-10">
      <header className="cl-wordmark">{brand.cloud}</header>
      <main className="cloud-main flex flex-wrap items-end gap-x-[72px] gap-y-12">
        <div className="flex min-w-0 flex-[1.7_1_min(560px,100%)] flex-col gap-8">
          <h1 className="lg:text-[clamp(56px,6vw,82px)]">
            {onlyApp ? 'Your health notes, on any screen' : 'Your data, on any screen'}
          </h1>
          <ul className="cl-notes">
            <li>
              <span>
                <b>Read</b> the history your {onlyApp ? 'phone' : 'apps'} sent.
              </span>
            </li>
            <li>
              <span>
                <b>Share</b> a type of data with one person, until the day you choose.
              </span>
            </li>
            <li>
              <span>
                <b>Check</b> who looked, and when.
              </span>
            </li>
          </ul>
        </div>
        <section
          aria-labelledby="sign-in"
          className="flex max-w-[420px] min-w-0 flex-[1_1_min(320px,100%)] flex-col gap-3"
        >
          <h2 id="sign-in" className="m-0 text-[22px] font-bold">
            Sign in to {brand.cloud}
          </h2>
          {error && (
            <p role="alert" className="cl-problem">
              {error}
            </p>
          )}
          {
            /** @type {const} */ ([
              ['apple', 'Apple'],
              ['google', 'Google'],
              ['github', 'GitHub'],
            ])
              // A host lists the providers that work there (/dashboard/config); myself.md lists none: all.
              .filter(([provider]) => signInProviders()?.includes(provider) ?? true)
              .map(([provider, label]) => (
                <button
                  key={provider}
                  type="button"
                  className={`min-h-[52px] w-full ${provider === 'apple' ? 'cl-btn-primary' : 'cl-btn'}`}
                  disabled={busy}
                  onClick={() => start(provider)}
                >
                  Continue with {label}
                </button>
              ))
          }
          {problem ? (
            <p role="status" className="cl-notice">
              Signing in on this website isn’t available yet. Use the app in the meantime.
            </p>
          ) : (
            <p className="m-0 mt-1 text-muted-foreground">
              Use the same account as in {onlyApp ? `the ${brand.name} app` : 'your apps'}, so your
              data and purchases stay together.
            </p>
          )}
        </section>
      </main>
      <footer className="flex flex-wrap gap-x-7 gap-y-2">
        <button type="button" className="cl-link min-h-11" onClick={onPreview}>
          Look around with made-up data
        </button>
        <button
          type="button"
          className="cl-link min-h-11"
          disabled={busy}
          onClick={() => start('reviewer')}
        >
          Reviewer sign-in
        </button>
        <a className="cl-link min-h-11" href="/privacy">
          Privacy
        </a>
      </footer>
    </div>
  );
}

/**
 * The myself.md Cloud web app, mounted at /dashboard: the signed-in account through the live routes,
 * or the synthetic preview (`?preview=synthetic`, kept for the tab).
 * @param {{pathname:string}} props
 */
export function CloudApp({ pathname }) {
  const [mode, setMode] = useState(
    /** @returns {'checking'|'live'|'signed_out'|'preview'} */ () => {
      // The preview lives in the URL: a page loaded without `?preview=synthetic` (from /, /login,
      // a bookmark) is the sign-in, even after the preview in this tab (owner, 2026-12-26).
      const query = new URLSearchParams(location.search);
      if (query.get('preview') !== 'synthetic') {
        sessionStorage.removeItem(previewKey);
        // The Health.md build (dashboard/build-flags.d.ts): no sign-in cookie, the sign-in at once.
        return globalThis.HEALTHMD_WEB && signedOutByPage() ? 'signed_out' : 'checking';
      }
      sessionStorage.setItem(previewKey, '1');
      const clinics = query.get('clinics');
      if (clinics === 'none' || clinics === 'ending')
        sessionStorage.setItem(previewClinicsKey, clinics);
      else sessionStorage.removeItem(previewClinicsKey);
      return 'preview';
    },
  );
  // In-app links and navigation keep `?preview=synthetic` while previewing (ui.js).
  setPreviewing(mode === 'preview');
  const [error, setError] = useState(() => {
    // A provider sign-in that came back to /dashboard with an error (the server's callbackURL).
    const query = new URLSearchParams(location.search);
    if (location.pathname === '/dashboard/callback' || !query.has('error')) return '';
    query.delete('error');
    history.replaceState(null, '', `${location.pathname}${query.size ? `?${query}` : ''}`);
    return 'Sign-in didn’t finish. Please try again.';
  });
  useEffect(() => {
    if (mode !== 'checking') return undefined;
    let active = true;
    initializeSession()
      .then((signedIn) => {
        if (active) setMode(signedIn || hasSession() ? 'live' : 'signed_out');
        return undefined;
      })
      .catch((/** @type {unknown} */ reason) => {
        if (!active) return;
        // A silent restore (prompt=none) that needs the person answers login_required: that is
        // simply signed out, not an error to show.
        const code = /** @type {{code?:unknown}} */ (reason)?.code;
        setError(
          ['login_required', 'interaction_required', 'consent_required'].includes(String(code))
            ? ''
            : reason instanceof Error
              ? reason.message
              : 'Sign-in could not start.',
        );
        setMode('signed_out');
      });
    return () => {
      active = false;
    };
  }, [mode]);
  const source = useMemo(
    () =>
      mode === 'preview'
        ? createSyntheticSource({
            insights: sessionStorage.getItem(previewInsightsKey) === '1',
            // Another brand's host previews its own app's data only (Health.md), unless a check
            // asks for an account that also holds other apps' data (previewAllAppsKey).
            healthOnly:
              (brand.key !== 'myselfmd' && sessionStorage.getItem(previewAllAppsKey) !== '1') ||
              sessionStorage.getItem(previewHealthOnlyKey) === '1',
            clinics: clinicPreview(sessionStorage.getItem(previewClinicsKey)),
            service: brand.service,
            brand: brand.key,
          })
        : mode === 'live'
          ? createLiveSource()
          : null,
    [mode],
  );
  // This host's view of it: a one-app host lists only its own sharing categories (scope.js).
  const scoped = useMemo(() => (source ? scopedSource(source) : null), [source]);
  if (globalThis.HEALTHMD_WEB && mode === 'checking') return <CheckingShell pathname={pathname} />;
  if (mode === 'checking')
    return (
      <main className="cloud-app cloud-main flex min-h-svh items-center justify-center text-muted-foreground">
        <p role="status">Signing in…</p>
      </main>
    );
  if (!scoped)
    return (
      <CloudSignIn
        error={error}
        onPreview={() => {
          sessionStorage.setItem(previewKey, '1');
          const query = new URLSearchParams(location.search);
          query.set('preview', 'synthetic');
          history.replaceState(null, '', `${location.pathname}?${query}${location.hash}`);
          setMode('preview');
        }}
      />
    );
  return (
    <CloudShell
      key={mode}
      source={scoped}
      pathname={pathname}
      onSignOut={mode === 'live' ? signOut : null}
      onLeavePreview={
        mode === 'preview'
          ? () => {
              sessionStorage.removeItem(previewKey);
              sessionStorage.removeItem(previewClinicsKey);
              // Off the URL too, so a reload stays on the sign-in.
              const query = new URLSearchParams(location.search);
              query.delete('preview');
              query.delete('clinics');
              history.replaceState(
                null,
                '',
                `${location.pathname}${query.size ? `?${query}` : ''}${location.hash}`,
              );
              setMode('checking');
            }
          : null
      }
    />
  );
}

/** @param {{source:import('./source.js').CloudSource,pathname:string,onSignOut:(()=>void)|null,onLeavePreview:(()=>void)|null}} props */
function CloudShell({ source, pathname, onSignOut, onLeavePreview }) {
  const [viewer, setViewer] = useState(/** @type {Viewer|null} */ (null));
  const [features, setFeatures] = useState(/** @type {ClaudeFeatures|null} */ (null));
  const [menuOpen, setMenuOpen] = useState(false);
  const page = pageFor(pathname);
  useEffect(() => {
    // Health.md: Me's series starts with the first requests, not after viewer and permission.
    if (!Explorer && globalThis.HEALTHMD_WEB && pageFor(location.pathname)?.path === '/dashboard')
      warmMe(source);
  }, [source]);
  useEffect(() => {
    let active = true;
    source
      .agentPermission()
      .then((permission) => {
        if (active) setFeatures(featuresOf(permission));
        return undefined;
      })
      .catch(() => {
        if (active) setFeatures(claudeOff);
      });
    return () => {
      active = false;
    };
  }, [source]);
  const shown = features ?? claudeOff;
  useEffect(() => {
    let active = true;
    const read = () =>
      void source.viewer().then((result) => {
        if (active) setViewer(result);
        return undefined;
      });
    read();
    // The sharing name can change on the Sharing page; the menu shows it.
    window.addEventListener(viewerChanged, read);
    return () => {
      active = false;
      window.removeEventListener(viewerChanged, read);
    };
  }, [source]);
  useEffect(() => {
    // The explorer's pages name the metric, day or period they show.
    if (explores(page)) return;
    document.title = page
      ? `${page.title ?? labelOf(page, shown)} · ${brand.name}`
      : `Not found · ${brand.name}`;
  }, [page, shown]);
  return (
    <div className="cloud-app flex min-h-svh flex-col gap-x-[clamp(32px,5vw,64px)] gap-y-7 px-[clamp(20px,5vw,72px)] pt-5 pb-16 md:flex-row md:pt-10">
      <CloudNav
        active={page?.id ?? null}
        viewer={viewer}
        features={shown}
        open={menuOpen}
        onToggle={() => setMenuOpen((open) => !open)}
        onNavigate={() => setMenuOpen(false)}
        onSignOut={onSignOut}
      />
      <main
        className={`cloud-main ${menuOpen ? 'max-md:hidden' : ''} ${explores(page) ? 'hx-wide' : ''} flex max-w-[900px] min-w-0 flex-1 flex-col gap-12`}
      >
        {source.synthetic && (
          <p role="note" className="cl-small m-0 -mb-4">
            Preview with synthetic data. Nothing here belongs to a real person.
            {onLeavePreview && (
              <>
                {' '}
                <button type="button" className="cl-link min-h-0" onClick={onLeavePreview}>
                  Sign in instead
                </button>
              </>
            )}
          </p>
        )}
        {globalThis.HEALTHMD_WEB && (!viewer || !features) ? (
          <Skeleton label="Loading…" />
        ) : !viewer || !features ? (
          <p role="status" className="m-0 text-muted-foreground">
            Loading…
          </p>
        ) : Explorer && page && explores(page) ? (
          <Suspense fallback={<Skeleton label="Loading…" />}>
            <Explorer key={location.search} path={page.path} source={source} />
          </Suspense>
        ) : page?.path === '/dashboard' ? (
          <MePage source={source} viewer={viewer} insights={features.insights} />
        ) : page?.path === '/dashboard/apps' ? (
          <AppsPage source={source} insights={features.insights} />
        ) : page?.path === '/dashboard/sharing' ? (
          <SharingPage key={location.search} source={source} today={source.today} />
        ) : page?.path === '/dashboard/sharing/new' ? (
          <SharePage
            key={pathname + location.search}
            source={source}
            family={viewer.family}
            today={source.today}
            insights={features.insights}
          />
        ) : page?.path === '/dashboard/compare' ? (
          <ComparePage key={location.search} source={source} today={source.today} />
        ) : page?.path === '/dashboard/family' ? (
          <FamilyPage source={source} insights={features.insights} />
        ) : page?.path === '/dashboard/agents' ? (
          <AgentsPage source={source} viewer={viewer} features={features} />
        ) : page?.path === '/dashboard/across' ? (
          <AcrossPage source={source} today={source.today} />
        ) : page?.path === '/dashboard/access' ? (
          <AccessPage source={source} />
        ) : page?.path === '/dashboard/clinics' ? (
          <ClinicsPage source={source} />
        ) : page?.path === '/dashboard/invite' ? (
          <InvitePage source={source} />
        ) : page ? (
          <PageHeader title={page.label} description="This page is next." />
        ) : (
          <PageHeader
            title="Page not found"
            description={`This page doesn't exist in ${brand.name}.`}
            action={<CloudLink href="/dashboard">Go to Me</CloudLink>}
          />
        )}
      </main>
    </div>
  );
}
