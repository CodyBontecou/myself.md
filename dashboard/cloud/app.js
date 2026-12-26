import { useEffect, useMemo, useState } from 'react';
import { brandStrands } from '../../core/brand-mark.js';
import { createSyntheticSource } from './source.js';
import { createLiveSource } from './live-source.js';
import { api, hasSession, initializeSession, signIn, signOut } from '../session.js';
import { primaryClass } from './dialog.js';
import { MePage } from './me.js';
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
import { CloudLink, PageHeader } from './ui.js';
import { claudeOff, featuresOf } from './features.js';

/** @typedef {import('./source.js').Viewer} Viewer */
/** @typedef {import('./features.js').ClaudeFeatures} ClaudeFeatures */
/** @typedef {{id:string,label:string,path:string,description:string}} CloudPage */

/** The side menu, grouped as in the web canvas. Paths stay under /dashboard. */
const groups = /** @type {{label:string,pages:CloudPage[]}[]} */ ([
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
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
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

const accountLinkClass =
  'flex min-h-[30px] items-center rounded-md px-2 text-left text-[13px] text-[#9a9a9a] no-underline hover:bg-[#1d1d1d] hover:text-[#fafafa]';

/** The account's own settings, signed in only: sign-in methods, the analytics choice, product
 * analytics for operators and account deletion (the old dashboard's account menu). */
function AccountLinks() {
  const [operator, setOperator] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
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
      <div className="px-2 pb-1.5 font-mono text-[11px] tracking-[0.06em] text-[#8a8a8a] uppercase">
        Settings
      </div>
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
      <button
        type="button"
        className={accountLinkClass}
        onClick={() => window.dispatchEvent(new Event('myself-analytics-preferences'))}
      >
        Analytics preferences
      </button>
      {operator && (
        <a href="/operator/analytics" className={accountLinkClass}>
          Product analytics
        </a>
      )}
      <a href="/delete-account" className={accountLinkClass}>
        Delete account
      </a>
      {error && (
        <p role="alert" className="px-2 text-xs text-destructive">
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
      aria-label="myself.md"
      className="cloud-nav flex flex-col gap-[22px] border-b border-[#262626] bg-[#080808] px-3.5 py-4 text-[#bcbcbc] md:sticky md:top-0 md:h-svh md:w-[232px] md:shrink-0 md:overflow-y-auto md:border-r md:border-b-0 md:py-5"
    >
      <div className="flex items-center justify-between gap-3">
        <CloudLink
          href="/dashboard"
          className="flex items-center gap-2.5 px-2 py-1 text-[#fafafa] no-underline"
        >
          <StrandsMark />
          <span className="text-[15px] font-semibold tracking-[-0.01em]">myself.md</span>
        </CloudLink>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="cloud-menu"
          onClick={onToggle}
          className="min-h-9 rounded-md border border-border px-3 text-[#ededed] md:hidden"
        >
          {open ? 'Close' : 'Menu'}
        </button>
      </div>
      <div
        id="cloud-menu"
        className={`${open ? 'flex' : 'hidden'} flex-1 flex-col gap-[22px] md:flex`}
      >
        {groups.map((group) => (
          <div key={group.label} className="flex flex-col gap-0.5">
            <div className="px-2 pb-1.5 font-mono text-[11px] tracking-[0.06em] text-[#8a8a8a] uppercase">
              {group.label}
            </div>
            {group.pages.map((page) => (
              <CloudLink
                key={page.id}
                href={page.path}
                aria-current={page.id === active ? 'page' : undefined}
                onClick={onNavigate}
                className={`flex min-h-[34px] items-center rounded-md px-2 no-underline ${
                  page.id === active
                    ? 'bg-[#242424] font-medium text-[#fafafa]'
                    : 'text-[#bcbcbc] hover:bg-[#1d1d1d] hover:text-[#fafafa]'
                }`}
              >
                {labelOf(page, features)}
              </CloudLink>
            ))}
          </div>
        ))}
        {onSignOut && <AccountLinks />}
        {viewer && (
          <div className="mt-auto flex items-center gap-2.5 border-t border-[#262626] px-2 pt-3">
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[#242424] text-xs font-semibold text-[#fafafa]"
            >
              {viewer.name.slice(0, 1)}
            </span>
            <div className="flex min-w-0 flex-col">
              <span className="truncate font-medium text-[#fafafa]">{viewer.name}</span>
              <span className="truncate text-xs text-[#9a9a9a]">{viewer.plan}</span>
            </div>
            {onSignOut && (
              <button
                type="button"
                className="ml-auto shrink-0 text-xs whitespace-nowrap text-[#9a9a9a] underline-offset-3 hover:text-white hover:underline"
                onClick={onSignOut}
              >
                Sign out
              </button>
            )}
          </div>
        )}
      </div>
    </nav>
  );
}

/** sessionStorage key: this tab shows the synthetic preview instead of the signed-in account. */
const previewKey = 'myselfmd-cloud-preview';
/** sessionStorage key: the preview shows weekly insights, as when the server turns them on. */
const previewInsightsKey = 'myselfmd-cloud-preview-insights';
/** sessionStorage key: the preview family has only Health.md data, as in the family beta's first week. */
const previewHealthOnlyKey = 'myselfmd-cloud-preview-health-only';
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
    <main className="cloud-app flex min-h-svh items-center justify-center px-4 text-[#ededed]">
      <section className="flex w-full max-w-sm flex-col gap-4 rounded-xl border border-border bg-card p-6">
        <div className="flex items-center gap-2.5">
          <StrandsMark />
          <span className="text-[15px] font-semibold">myself.md</span>
        </div>
        <h1 className="m-0 text-[22px] font-semibold">Sign in to myself.md Cloud</h1>
        <p className="m-0 text-[#bcbcbc]">
          See your data across apps, share it with the people you choose, and manage your family.
        </p>
        {error && (
          <p role="alert" className="m-0 text-[#f08484]">
            {error}
          </p>
        )}
        {
          /** @type {const} */ ([
            ['apple', 'Apple'],
            ['github', 'GitHub'],
            ['google', 'Google'],
          ]).map(([provider, label]) => (
            <button
              key={provider}
              type="button"
              className={primaryClass}
              disabled={busy}
              onClick={() => start(provider)}
            >
              Continue with {label}
            </button>
          ))
        }
        <div className="flex flex-wrap justify-between gap-3 text-xs">
          <button
            type="button"
            className="text-[#9a9a9a] underline underline-offset-3 hover:text-white"
            disabled={busy}
            onClick={() => start('reviewer')}
          >
            Reviewer sign-in
          </button>
          <button
            type="button"
            className="text-[#9a9a9a] underline underline-offset-3 hover:text-white"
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
      const query = new URLSearchParams(location.search);
      if (query.get('preview') === 'synthetic') {
        sessionStorage.setItem(previewKey, '1');
        const clinics = query.get('clinics');
        if (clinics === 'none' || clinics === 'ending')
          sessionStorage.setItem(previewClinicsKey, clinics);
        else sessionStorage.removeItem(previewClinicsKey);
      }
      return sessionStorage.getItem(previewKey) === '1' ? 'preview' : 'checking';
    },
  );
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
            healthOnly: sessionStorage.getItem(previewHealthOnlyKey) === '1',
            clinics: clinicPreview(sessionStorage.getItem(previewClinicsKey)),
          })
        : mode === 'live'
          ? createLiveSource()
          : null,
    [mode],
  );
  if (mode === 'checking')
    return (
      <main className="cloud-app flex min-h-svh items-center justify-center text-[#aaaaaa]">
        <p role="status">Signing in…</p>
      </main>
    );
  if (!source)
    return (
      <CloudSignIn
        error={error}
        onPreview={() => {
          sessionStorage.setItem(previewKey, '1');
          setMode('preview');
        }}
      />
    );
  return (
    <CloudShell
      key={mode}
      source={source}
      pathname={pathname}
      onSignOut={mode === 'live' ? signOut : null}
      onLeavePreview={
        mode === 'preview'
          ? () => {
              sessionStorage.removeItem(previewKey);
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
    document.title = page ? `${labelOf(page, shown)} · myself.md` : 'Not found · myself.md';
  }, [page, shown]);
  return (
    <div className="cloud-app flex min-h-svh flex-col text-[#ededed] md:flex-row">
      <CloudNav
        active={page?.id ?? null}
        viewer={viewer}
        features={shown}
        open={menuOpen}
        onToggle={() => setMenuOpen((open) => !open)}
        onNavigate={() => setMenuOpen(false)}
        onSignOut={onSignOut}
      />
      <main className="cloud-main flex min-w-0 flex-1 flex-col gap-6 px-[clamp(16px,3vw,40px)] pt-7 pb-12">
        {source.synthetic && (
          <p
            role="note"
            className="m-0 self-start rounded-md border border-[#3a3a3a] bg-[#111111] px-3 py-1.5 text-xs text-[#bcbcbc]"
          >
            Preview with synthetic data. Nothing here belongs to a real person.
            {onLeavePreview && (
              <>
                {' '}
                <button
                  type="button"
                  className="underline underline-offset-3 hover:text-white"
                  onClick={onLeavePreview}
                >
                  Sign in instead
                </button>
              </>
            )}
          </p>
        )}
        {!viewer || !features ? (
          <p role="status" className="m-0 text-[#aaaaaa]">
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
            description="This page doesn't exist in myself.md."
            action={<CloudLink href="/dashboard">Go to Me</CloudLink>}
          />
        )}
      </main>
    </div>
  );
}
