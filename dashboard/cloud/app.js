import { brand } from './brand.js';
import { useEffect, useMemo, useState } from 'react';
import { brandStrands, healthmdMarkPath } from '../../core/brand-mark.js';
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
import { SharedPage } from './shared.js';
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
/** @typedef {{id:string,label:string,path:string,description:string}} CloudPage */

/** The side menu, grouped as in the web canvas. Paths stay under /dashboard. */
const allGroups = /** @type {{label:string,pages:CloudPage[]}[]} */ ([
  {
    label: 'Your data',
    pages: [
      {
        id: 'me',
        label: 'Me',
        path: '/dashboard',
        description: 'Everything your apps uploaded, in one place.',
      },
      {
        id: 'across',
        label: 'Across apps',
        path: '/dashboard/across',
        description: 'Line up your health, places and screen time on one timeline.',
      },
      {
        id: 'agents',
        label: 'Agents and insights',
        path: '/dashboard/agents',
        description: 'Your agents read your own data, plus what people have shared with you.',
      },
    ],
  },
  {
    label: 'People',
    pages: [
      {
        id: 'shared',
        label: 'Shared with me',
        path: '/dashboard/shared',
        description: 'People who chose to share some of their data with you.',
      },
      {
        id: 'compare',
        label: 'Compare',
        path: '/dashboard/compare',
        description: 'One measure, up to six people, on one chart.',
      },
      {
        id: 'sharing',
        label: 'Sharing',
        path: '/dashboard/sharing',
        description: 'What each person can see of your data.',
      },
      {
        id: 'family',
        label: 'Family',
        path: '/dashboard/family',
        description: 'Who is in your family, guardians and the Family plan.',
      },
      {
        id: 'clinics',
        label: 'Clinics',
        path: '/dashboard/clinics',
        description: 'Clinics your phone sends data to every day.',
      },
    ],
  },
  {
    label: 'Account',
    pages: [
      {
        id: 'access',
        label: 'Who looked at my data',
        path: '/dashboard/access',
        description: 'Every read of something you share, by a person, their assistant or an agent.',
      },
      {
        id: 'apps',
        label: 'Apps and storage',
        path: '/dashboard/apps',
        description: 'Connected apps and devices, your plan, export and deletion.',
      },
    ],
  },
]);
/** A one-app host (scope.js) has no cross-app page: Across apps lines up several apps. */
const groups = allGroups.map((group) =>
  Object.assign({}, group, {
    pages: group.pages.filter((page) => !onlyApp || page.id !== 'across'),
  }),
);
const newShare = {
  id: 'sharing',
  label: 'New share',
  path: '/dashboard/sharing/new',
  description: 'Share your data with a person or your whole family.',
};

const invite = {
  id: 'shared',
  label: 'Share invite',
  path: '/dashboard/invite',
  description: 'Accept what someone wants to share with you.',
};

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
  return groups.flatMap((group) => group.pages).find((page) => page.path === path) ?? null;
}

function StrandsMark() {
  // Another brand's host shows its own mark (Health.md's heart, bundled; core/brand-mark.js).
  if (brand.key === 'healthmd')
    return <img src={healthmdMarkPath} width="26" height="26" alt="" className="shrink-0" />;
  return (
    <svg width="26" height="26" viewBox="0 0 22 22" aria-hidden="true">
      {brandStrands.map(({ path, color }) => (
        <path
          key={color}
          d={path}
          fill="none"
          stroke={color}
          strokeWidth="2"
          strokeLinecap="round"
        />
      ))}
    </svg>
  );
}

/** The wordmark in Geist, as in the canvas. */
function Wordmark() {
  return (
    <>
      <StrandsMark />
      <span className="cl-wordmark">{brand.name}</span>
    </>
  );
}

/** Menu icons (24 px grid, stroked) and the tile colour of each group, after the iPhone app's
 * settings list: one quiet colour per group. */
const icons = /** @type {Record<string, string>} */ ({
  me: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  across: 'M3 12h4l3-7 4 14 3-7h4',
  agents:
    'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
  shared: 'M4 13h4l2 3h4l2-3h4M4 13l2-8h12l2 8v6H4z',
  compare: 'M5 20V11M12 20V4M19 20v-6',
  sharing: 'M12 15V3M7 8l5-5 5 5M5 13v7h14v-7',
  family:
    'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M17 11a3 3 0 1 0 0-6M22 21v-1a5 5 0 0 0-4-4.9',
  clinics: 'M12 5v14M5 12h14',
  access: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  apps: 'M7 2h10v20H7zM11 18h2',
});
const tileColors = /** @type {Record<string, string>} */ ({
  'Your data': '#6A3FE0',
  People: '#2F6BD6',
  Account: '#6E6A7C',
});

/** @param {{id:string,color:string}} props */
function IconTile({ id, color }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-7 shrink-0 items-center justify-center rounded-[7px]"
      style={{ background: color }}
    >
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={icons[id]} />
      </svg>
    </span>
  );
}

const accountLinkClass =
  'flex min-h-11 items-center rounded-xl px-2.5 text-left text-[15px] text-foreground no-underline hover:bg-[rgb(20_16_29/0.05)]';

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
    <div className="flex flex-col gap-0.5">
      <div className="px-2.5 pb-1.5 text-sm font-semibold text-muted-foreground">Settings</div>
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
        <p role="alert" className="px-2 text-[13px] text-destructive">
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
      className="cloud-nav bg-background text-foreground md:w-[260px] md:shrink-0 md:border-r md:border-sidebar-border md:bg-sidebar"
    >
      <div className="flex flex-col gap-3 px-4 pt-3 pb-2 md:sticky md:top-0 md:h-svh md:gap-[22px] md:overflow-y-auto md:px-3.5 md:py-6">
        <div className="flex min-h-11 items-center justify-between gap-3">
          <CloudLink href="/dashboard" className="flex items-center gap-2.5 px-2 no-underline">
            <Wordmark />
          </CloudLink>
          <button
            type="button"
            aria-expanded={open}
            aria-controls="cloud-menu"
            onClick={onToggle}
            className="flex min-h-11 items-center gap-2 rounded-full border border-[rgb(20_16_29/0.12)] bg-card px-4 font-medium text-foreground shadow-[0_1px_2px_rgb(20_16_29/0.05)] md:hidden"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d={open ? 'M6 6l12 12M18 6L6 18' : 'M4 7h16M4 12h16M4 17h16'} />
            </svg>
            {open ? 'Close' : 'Menu'}
          </button>
        </div>
        <div
          id="cloud-menu"
          className={`${open ? 'flex' : 'hidden'} flex-1 flex-col gap-[22px] max-md:rounded-[26px] max-md:border max-md:border-border max-md:bg-card max-md:p-3 max-md:shadow-[0_18px_50px_rgb(20_16_29/0.16)] md:flex`}
        >
          {groups.map((group) => (
            <div key={group.label} className="flex flex-col gap-0.5">
              <div className="px-2.5 pb-1.5 text-sm font-semibold text-muted-foreground">
                {group.label}
              </div>
              {group.pages.map((page) => (
                <CloudLink
                  key={page.id}
                  href={page.path}
                  aria-current={page.id === active ? 'page' : undefined}
                  onClick={onNavigate}
                  className={`flex min-h-11 items-center gap-3 rounded-xl px-2 text-[15px] no-underline ${
                    page.id === active
                      ? 'bg-[rgb(106_63_224/0.12)] font-semibold text-cl-primary-strong'
                      : 'font-medium text-foreground hover:bg-[rgb(20_16_29/0.05)]'
                  }`}
                >
                  <IconTile id={page.id} color={tileColors[group.label] ?? '#6E6A7C'} />
                  {labelOf(page, features)}
                </CloudLink>
              ))}
            </div>
          ))}
          {onSignOut && <AccountLinks />}
          {viewer && (
            <div className="mt-auto flex items-center gap-2.5 border-t border-border px-2 pt-3">
              <span
                aria-hidden="true"
                className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-[#E6E4EC] text-[15px] font-semibold text-foreground"
              >
                {viewer.name.slice(0, 1)}
              </span>
              <div className="flex min-w-0 flex-col">
                <span className="truncate font-semibold">{viewer.name}</span>
                <span className="truncate text-sm text-muted-foreground">{viewer.plan}</span>
              </div>
              {onSignOut && (
                <button
                  type="button"
                  className="ml-auto shrink-0 text-sm whitespace-nowrap text-muted-foreground underline-offset-3 hover:text-cl-primary-strong hover:underline"
                  onClick={onSignOut}
                >
                  Sign out
                </button>
              )}
            </div>
          )}
        </div>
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
  return (
    <main className="cloud-app flex min-h-svh items-center justify-center px-4 text-foreground">
      <section className="cl-card flex w-full max-w-[420px] flex-col gap-4 p-7">
        <div className="flex items-center gap-2.5">
          <Wordmark />
        </div>
        <h1 className="m-0 text-[28px] leading-tight">Sign in to {brand.cloud}</h1>
        <p className="m-0 text-muted-foreground">
          {onlyApp
            ? `See your ${brand.name} data, share it with the people you choose, and manage your family.`
            : 'See your data across apps, share it with the people you choose, and manage your family.'}
        </p>
        {error && (
          <p role="alert" className="m-0 text-destructive">
            {error}
          </p>
        )}
        {
          /** @type {const} */ ([
            ['apple', 'Apple'],
            ['github', 'GitHub'],
            ['google', 'Google'],
          ])
            // A host lists the providers that work there (/dashboard/config); myself.md lists none: all.
            .filter(([provider]) => signInProviders()?.includes(provider) ?? true)
            .map(([provider, label]) => (
              <button
                key={provider}
                type="button"
                className={`min-h-[52px] w-full ${
                  provider === 'apple' ? 'cl-btn-primary bg-black hover:bg-[#2b2b2b]' : 'cl-btn'
                }`}
                disabled={busy}
                onClick={() => start(provider)}
              >
                Continue with {label}
              </button>
            ))
        }
        {signInProviders()?.length === 0 && (
          <p role="status" className="m-0 text-muted-foreground">
            Signing in on this website isn’t available yet. Use the app in the meantime.
          </p>
        )}
        <div className="flex flex-wrap justify-between gap-3 text-sm">
          <button
            type="button"
            className="min-h-11 text-muted-foreground underline underline-offset-3 hover:text-cl-primary-strong"
            disabled={busy}
            onClick={() => start('reviewer')}
          >
            Reviewer sign-in
          </button>
          <button
            type="button"
            className="min-h-11 font-medium text-primary underline decoration-primary/35 underline-offset-3 hover:text-cl-primary-strong"
            onClick={onPreview}
          >
            Preview with synthetic data
          </button>
        </div>
      </section>
    </main>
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
      <main className="cloud-app flex min-h-svh items-center justify-center text-muted-foreground">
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
    if (globalThis.HEALTHMD_WEB && pageFor(location.pathname)?.path === '/dashboard')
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
    document.title = page ? `${labelOf(page, shown)} · ${brand.name}` : `Not found · ${brand.name}`;
  }, [page, shown]);
  return (
    <div className="cloud-app flex min-h-svh flex-col bg-background text-foreground md:flex-row">
      <CloudNav
        active={page?.id ?? null}
        viewer={viewer}
        features={shown}
        open={menuOpen}
        onToggle={() => setMenuOpen((open) => !open)}
        onNavigate={() => setMenuOpen(false)}
        onSignOut={onSignOut}
      />
      <main className="cloud-main flex min-w-0 flex-1 flex-col gap-6 px-[clamp(16px,3vw,48px)] pt-4 pb-14 md:pt-8">
        {source.synthetic && (
          <p
            role="note"
            className="m-0 self-start rounded-full bg-[rgb(118_118_128/0.12)] px-3.5 py-1.5 text-[13px] text-secondary-foreground"
          >
            Preview with synthetic data. Nothing here belongs to a real person.
            {onLeavePreview && (
              <>
                {' '}
                <button
                  type="button"
                  className="font-medium text-cl-primary-strong underline underline-offset-3"
                  onClick={onLeavePreview}
                >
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
        ) : page?.path === '/dashboard' ? (
          <MePage source={source} viewer={viewer} insights={features.insights} />
        ) : page?.path === '/dashboard/apps' ? (
          <AppsPage source={source} insights={features.insights} />
        ) : page?.path === '/dashboard/sharing' ? (
          <SharingPage key={location.search} source={source} />
        ) : page?.path === '/dashboard/sharing/new' ? (
          <SharePage
            key={pathname + location.search}
            source={source}
            family={viewer.family}
            today={source.today}
            insights={features.insights}
          />
        ) : page?.path === '/dashboard/shared' ? (
          <SharedPage key={location.search} source={source} today={source.today} />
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
          <PageHeader title={page.label} description={`${page.description} This page is next.`} />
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
