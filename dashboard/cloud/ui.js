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
      className={
        className ??
        'font-medium text-primary no-underline underline-offset-3 hover:text-cl-primary-strong hover:underline'
      }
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
    <CloudLink href={href} className="cl-btn-primary self-start">
      {children}
    </CloudLink>
  );
}

/** A card with its small label above it, as in the iPhone app's grouped lists. `className` styles
 * the card. @param {{id:string,title:string,action?:import('react').ReactNode,children:import('react').ReactNode,className?:string}} props */
export function Panel({ id, title, action, children, className = '' }) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3">
        <h2 id={id} className="m-0 text-[15px] font-semibold text-muted-foreground">
          {title}
        </h2>
        {action}
      </div>
      <div className={`cl-card flex flex-col gap-3 p-5 ${className}`}>{children}</div>
    </section>
  );
}

/** @param {{app:AppId}} props */
export function AppPill({ app }) {
  const style = apps[app];
  return (
    <span
      className="rounded-full px-2.5 py-0.5 text-[13px] font-medium"
      style={{ background: style.pill, color: style.pillText }}
    >
      {style.name}
    </span>
  );
}

/** @param {{color:string}} props */
export function Dot({ color }) {
  return (
    <span
      aria-hidden="true"
      className="size-2.5 shrink-0 rounded-full"
      style={{ background: color }}
    />
  );
}

/** @param {{title:string,description:string,action?:import('react').ReactNode}} props */
export function PageHeader({ title, description, action }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-[34px] leading-tight">{title}</h1>
        <p className="m-0 max-w-[640px] text-muted-foreground">{description}</p>
      </div>
      {action}
    </header>
  );
}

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
 * Bars for a daily series. Missing days stay empty gaps, never zero.
 * @param {{values:{key:string,value:number|null}[],color:string,label:string}} props
 */
export function Bars({ values, color, label }) {
  const known = values.flatMap((bar) => (bar.value === null ? [] : [bar.value]));
  const top = known.length ? Math.max(...known) : 1;
  return (
    <div
      role="img"
      aria-label={label}
      className="flex h-[72px] min-w-0 flex-[1_1_320px] items-end gap-[3px] border-b border-border"
    >
      {values.map(({ key, value }, index) => (
        <span
          key={key}
          className="min-w-[2px] flex-[1_1_0] rounded-t-[2px]"
          style={
            value === null
              ? { height: 0 }
              : {
                  background: color,
                  opacity: index === values.length - 1 ? 1 : 0.72,
                  height: `${Math.max(6, (value / top) * 100)}%`,
                }
          }
        />
      ))}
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
        <span className="font-mono text-[13px]">
          {quota === null
            ? `${formatBytes(plan.used_bytes)} used`
            : `${formatBytes(plan.used_bytes)} of ${formatBytes(quota)}`}
        </span>
      </div>
      {quota === null ? null : (
        <div
          aria-hidden="true"
          className="flex h-2 gap-0.5 overflow-hidden rounded bg-[rgb(20_16_29/0.08)]"
        >
          {overview.apps.map((entry) =>
            entry.used_bytes > 0 ? (
              <span
                key={entry.app}
                className="h-2"
                style={{
                  width: `${Math.min(100, (entry.used_bytes / Math.max(quota, 1)) * 100)}%`,
                  background: apps[entry.app].color,
                }}
              />
            ) : null,
          )}
        </div>
      )}
    </div>
  );
}

/** @param {{initial:string|null,size?:'sm'|'md'}} props */
export function Avatar({ initial, size = 'sm' }) {
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-full bg-secondary text-foreground ${size === 'sm' ? 'size-7 text-[13px] font-semibold' : 'size-11 text-[15px] font-semibold'}`}
    >
      {initial ?? '·'}
    </span>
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
