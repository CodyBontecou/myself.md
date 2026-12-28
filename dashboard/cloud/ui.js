import { otherDataOn } from './scope.js';
import { brand } from './brand.js';
/** @typedef {import('./source.js').AppId} AppId */
/** @typedef {import('./source.js').DayValue} DayValue */

/** One color per app, at least 3:1 on the white cards (charts) and pill text at 4.5:1 on its tint. */
export const apps = /** @type {const} */ ({
  health_md: { name: 'Health.md', color: '#6A3FE0', pill: '#EFEAFD', pillText: '#4F2FA8' },
  whereday: { name: 'Whereday', color: '#3F7F1F', pill: '#E6F2DC', pillText: '#2F5F17' },
  screentime_md: { name: 'screentime.md', color: '#2F6BD6', pill: '#E3ECFB', pillText: '#1F4FA8' },
});

/** A page of this app (not /dashboard/app.js and the other files under it). @param {string} path */
const inApp = (path) =>
  path === '/dashboard' || (path.startsWith('/dashboard/') && !/\.[a-z0-9]+$/.test(path));

/** Whether this tab shows the synthetic preview. Its pages carry `?preview=synthetic`, so reload,
 * back and a copied link stay in the preview, and a page without it is the sign-in. */
let previewing = false;
/** @param {boolean} on */
export function setPreviewing(on) {
  previewing = on;
}
/** An in-app path, with `preview=synthetic` while previewing. @param {string} path */
export function withPreview(path) {
  if (!previewing) return path;
  const url = new URL(path, location.origin);
  if (url.origin !== location.origin || !inApp(url.pathname) || url.searchParams.has('preview'))
    return path;
  url.searchParams.set('preview', 'synthetic');
  return url.pathname + url.search + url.hash;
}

/** Keep in-app links client-side; modified clicks keep browser behavior.
 * @param {import('react').MouseEvent<HTMLAnchorElement>} event */
function followCloudLink(event) {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const destination = new URL(event.currentTarget.href);
  if (destination.origin !== location.origin || !inApp(destination.pathname)) return;
  event.preventDefault();
  navigate(destination.pathname + destination.search);
}

/** Go to another /cloud page without a reload. @param {string} path */
export function navigate(path) {
  history.pushState(null, '', withPreview(path));
  window.dispatchEvent(new Event('popstate'));
  window.scrollTo(0, 0);
}

let flash = '';
/** A one-time notice for the next page, e.g. after saving a share. @param {string} message */
export function setFlash(message) {
  flash = message;
}
export function takeFlash() {
  const message = flash;
  flash = '';
  return message;
}

/** @param {{href:string,className?:string,children:import('react').ReactNode,'aria-current'?:'page'|undefined,onClick?:()=>void}} props */
export function CloudLink({ href, className, children, onClick, ...rest }) {
  return (
    <a
      href={withPreview(href)}
      className={className ?? 'cl-link w-fit'}
      onClick={(event) => {
        followCloudLink(event);
        onClick?.();
      }}
      {...rest}
    >
      {children}
    </a>
  );
}

/** @param {{href:string,children:import('react').ReactNode}} props */
export function PrimaryLink({ href, children }) {
  return (
    <CloudLink href={href} className="cl-btn-primary w-fit">
      {children}
    </CloudLink>
  );
}

/** A section of the note: its ## heading, an optional link or value beside it, then the content.
 * `className` styles the content. @param {{id:string,title:string,action?:import('react').ReactNode,children:import('react').ReactNode,className?:string}} props */
export function Panel({ id, title, action, children, className = '' }) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1">
        <h2 id={id} className="cl-h2">
          {title}
        </h2>
        {action}
      </div>
      <div className={`flex min-w-0 flex-col gap-4 ${className}`}>{children}</div>
    </section>
  );
}

/** @param {{app:AppId}} props */
export function AppPill({ app }) {
  const style = apps[app];
  return (
    <span
      className="rounded-[4px] px-2 py-0.5"
      style={{ background: style.pill, color: style.pillText }}
    >
      {style.name}
    </span>
  );
}

/** The page's # title, the sentence that sums it up (with the words that matter in <mark>), and
 * what can be done from here.
 * @param {{title:string,description:import('react').ReactNode,action?:import('react').ReactNode}} props */
export function PageHeader({ title, description, action }) {
  return (
    <header className="flex flex-col gap-6">
      <h1>{title}</h1>
      <p className="cl-lead">{description}</p>
      {action}
    </header>
  );
}

/** "Riley", "Riley and Sam", "Riley, Sam and Casey". @param {string[]} words */
export const listed = (words) =>
  words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? '');

/** "Monday, December 21" for a calendar date. @param {string} date `YYYY-MM-DD` */
export const longDay = (date) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });

/** 425 → "7 h 05 min". @param {number} minutes */
export function formatMinutes(minutes) {
  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  const rest = String(rounded % 60).padStart(2, '0');
  return hours ? `${hours} h ${rest} min` : `${rounded % 60} min`;
}

/** A daily value in its unit: minutes as "7 h 05 min", counts as "8,940". @param {number} value @param {'minutes'|'count'} unit */
export function formatValue(value, unit) {
  return unit === 'minutes' ? formatMinutes(value) : Math.round(value).toLocaleString('en');
}

/** @param {number} bytes */
export function formatBytes(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6 || bytes === 0) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

/** "12 min ago", "2 days ago". @param {string} instant @param {number} now */
export function ago(instant, now) {
  const minutes = Math.max(0, Math.round((now - Date.parse(instant)) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  const days = Math.round(minutes / (24 * 60));
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

/**
 * Bars for a daily series, the newest one darker. A missing day is a dashed line, never a zero.
 * The line below names the first and last day, and what the dashes are.
 * @param {{values:{key:string,value:number|null}[],label:string,dates?:boolean}} props
 */
export function Bars({ values, label, dates = false }) {
  const known = values.flatMap((bar) => (bar.value === null ? [] : [bar.value]));
  const top = known.length ? Math.max(...known) : 1;
  const missing = values.filter((bar) => bar.value === null);
  const first = values[0]?.key;
  const last = values.at(-1)?.key;
  // A long range is named by month and year; a short one by its days.
  const long = first && last && Date.parse(last) - Date.parse(first) > 200 * 86400000;
  const day = (/** @type {string} */ date) =>
    long
      ? new Date(`${date}T00:00:00Z`).toLocaleDateString('en', {
          month: 'short',
          year: 'numeric',
          timeZone: 'UTC',
        })
      : shortDay(`${date}T00:00:00Z`);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        role="img"
        aria-label={label}
        className={`flex min-w-0 items-end border-b-[1.5px] border-foreground ${dates ? 'h-[130px]' : 'h-20'} ${values.length > 40 ? 'gap-px' : 'gap-[clamp(2px,0.45vw,6px)]'}`}
      >
        {values.map(({ key, value }, index) => (
          <span
            key={key}
            className="min-w-px flex-[1_1_0]"
            style={
              value === null
                ? { height: '100%', borderLeft: '1.5px dashed var(--cl-gap)' }
                : {
                    background:
                      index === values.length - 1 ? 'var(--cl-bar-last)' : 'var(--cl-bar)',
                    height: `${Math.max(3, (value / top) * 100)}%`,
                  }
            }
          />
        ))}
      </div>
      {dates && first && last && (
        <div className="cl-small flex justify-between gap-3">
          <span>{day(first)}</span>
          {missing.length > 0 && missing.length < values.length && (
            <span>
              dashed: no data
              {missing.length === 1 && missing[0] && !long ? ` ${day(missing[0].key)}` : ''}
            </span>
          )}
          <span>{day(last)}</span>
        </div>
      )}
    </div>
  );
}

/** What a failed run means and how to fix it, per transport reason (storage-api.md).
 * @param {import('./source.js').FailureReason} reason @param {AppId} app */
export function failure(reason, app) {
  const name = apps[app].name;
  return {
    signed_out: {
      short: 'Signed out',
      long: `Last run failed: signed out. Open ${name} to sign in.`,
    },
    disconnected: {
      short: 'Disconnected',
      long: `Last run failed: this device was disconnected. Connect to ${brand.service} again in ${name}.`,
    },
    wrong_app: {
      short: 'Connect again',
      long: `Last run failed: the device's key belongs to another app. Connect to ${brand.service} again in ${name}.`,
    },
    storage_full: {
      short: 'Storage full',
      long: `Last run failed: storage is full. Delete some data below, or see ${brand.service} Plus.`,
    },
    plan_inactive: {
      short: 'Plan ended',
      long: `Last run failed: your ${brand.service} access has ended. Your data stays readable and exportable for 60 days.`,
    },
    app_plan_inactive: {
      short: `${name} plan needed`,
      long: `Last run failed: sending from ${name} needs its paid plan. Open ${name} to restore it.`,
    },
  }[reason];
}

/** Storage used of the plan's quota, with one bar segment per app. While the quota is null
 * (no limit announced), or 0 because no plan is active yet (an account before its first upload),
 * it shows the amount used alone, with no bar.
 * @param {{overview:import('./source.js').CloudApps,className?:string}} props */
export function StorageMeter({ overview, className = '' }) {
  const { plan } = overview;
  const quota = plan.quota_bytes ? plan.quota_bytes : null;
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <div className="flex justify-between gap-3">
        <span className="text-muted-foreground">Storage</span>
        <span>
          {quota === null
            ? `${formatBytes(plan.used_bytes)} used`
            : `${formatBytes(plan.used_bytes)} of ${formatBytes(quota)}`}
        </span>
      </div>
      {quota === null ? null : (
        <div aria-hidden="true" className="flex h-3 gap-0.5 overflow-hidden bg-muted">
          {overview.apps.map((entry) =>
            entry.used_bytes > 0 ? (
              <span
                key={entry.app}
                className="h-2"
                style={{
                  width: `${Math.min(100, (entry.used_bytes / Math.max(quota, 1)) * 100)}%`,
                  background: 'var(--cl-bar)',
                }}
              />
            ) : null,
          )}
        </div>
      )}
    </div>
  );
}

/** A person's sharing name; "Someone" until they choose one.
 * @param {import('./synthetic-sharing.js').Audience} audience */
export function audienceName(audience) {
  return audience.type === 'family' ? 'Family' : (audience.person.name ?? 'Someone');
}

/** "Activity, Sleep", "Everything" or "Nothing yet", from a share's grid.
 * @param {{grid:import('./synthetic-sharing.js').Grid,intent:import('./synthetic-sharing.js').WireIntent,pending:boolean}} share
 * @param {import('./synthetic-sharing.js').Shares['categories']} categories */
export function sharedLabel(share, categories) {
  if (share.pending) return 'Nothing yet';
  const on = categories.filter((category) => share.grid[category.id] !== 'off');
  const sensitive = on.filter((category) => category.sensitive);
  if (share.intent.what.type === 'all')
    return sensitive.length
      ? `Everything, with ${sensitive.map((c) => c.label.toLowerCase()).join(', ')}`
      : 'Everything';
  // A category this host doesn't show still flows (scope.js): named as other data.
  return [
    ...on.map((category) => category.label),
    ...(otherDataOn(share.grid) ? ['other data'] : []),
  ].join(', ');
}

/** Dec 21, for a calendar date. @param {string} date `YYYY-MM-DD` */
export const dateDay = (date) => shortDay(`${date}T00:00:00Z`);

/** Dec 21 (UTC). @param {string} instant */
export function shortDay(instant) {
  return new Date(instant).toLocaleDateString('en', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/* Skeleton loaders: the shape of a page while its data loads, in place of a "Loading…" line.
   Health.md build only for now (globalThis.HEALTHMD_WEB, dashboard/build-flags.d.ts); styles in
   dashboard/cloud-skeleton.css. Kept here, in a module every page already loads: a module of its
   own would change the shared bundle's minified names even unused (myself.md keeps its bytes).
   Each one is a single busy region with its words for screen readers; the blocks are hidden
   from them. */

/** @param {{width:string,height:number,radius?:number}} props */
function SkeletonBlock({ width, height, radius }) {
  return (
    <span
      aria-hidden="true"
      className="sk-block"
      style={{ width, height, ...(radius === undefined ? {} : { borderRadius: radius }) }}
    />
  );
}

/** A page's title and description (ui.js PageHeader). */
function HeaderSkeleton() {
  return (
    <div className="sk-header">
      <SkeletonBlock width="180px" height={34} />
      <SkeletonBlock width="min(520px, 80%)" height={16} />
    </div>
  );
}

/** A labelled card (ui.js Panel) with `lines` rows of text. @param {{lines:number}} props */
function PanelSkeleton({ lines }) {
  return (
    <div className="sk-section">
      <SkeletonBlock width="140px" height={14} />
      <div className="cl-card sk-card">
        {Array.from({ length: lines }, (_, index) => (
          <SkeletonBlock key={index} width={index % 2 ? '62%' : '88%'} height={14} />
        ))}
      </div>
    </div>
  );
}

/** One of Me's strands (me.js): the app's label and number, then its bars. */
function StrandSkeleton() {
  return (
    <div className="sk-strand">
      <div className="sk-strand-label">
        <SkeletonBlock width="110px" height={14} />
        <SkeletonBlock width="70px" height={12} />
        <SkeletonBlock width="150px" height={30} />
        <SkeletonBlock width="120px" height={12} />
      </div>
      <span className="sk-bars">
        <SkeletonBlock width="100%" height={72} radius={10} />
      </span>
    </div>
  );
}

/** Me's data (me.js): one strand per app this host shows, its bars, then the cards below. */
function MeSkeleton() {
  return (
    <>
      <div className="sk-section">
        <SkeletonBlock width="120px" height={14} />
        <div className="cl-card sk-card">
          <StrandSkeleton />
        </div>
      </div>
      <div className="sk-grid">
        <PanelSkeleton lines={3} />
        <PanelSkeleton lines={3} />
      </div>
    </>
  );
}

/**
 * A busy region shaped like what is loading. `page` is a whole page (header and a card), `me` is
 * the Me page's data under its header, `strands` is Me's strands inside their card while series
 * loads. Its id (`skeleton-page`, `skeleton-me`, `skeleton-strands`) is for tests.
 * @param {{label:string,variant?:'page'|'me'|'strands'}} props
 */
export function Skeleton({ label, variant = 'page' }) {
  return (
    <div
      id={`skeleton-${variant}`}
      role="status"
      aria-busy="true"
      aria-live="polite"
      className="sk-page"
    >
      <span className="sk-label">{label}</span>
      {variant === 'me' ? (
        <MeSkeleton />
      ) : variant === 'strands' ? (
        <StrandSkeleton />
      ) : (
        <>
          <HeaderSkeleton />
          <PanelSkeleton lines={4} />
        </>
      )}
    </div>
  );
}
