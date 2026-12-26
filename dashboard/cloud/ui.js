import { brand } from './brand.js';
/** @typedef {import('./source.js').AppId} AppId */
/** @typedef {import('./source.js').DayValue} DayValue */

/** Strands colors, one per app. Pill colors are tuned for contrast on the dark card surface. */
export const apps = /** @type {const} */ ({
  health_md: { name: 'Health.md', color: '#FF7A45', pill: '#2a1810', pillText: '#FF9A70' },
  whereday: { name: 'Whereday', color: '#C8E36A', pill: '#1c2410', pillText: '#C8E36A' },
  screentime_md: { name: 'screentime.md', color: '#7B93FF', pill: '#161c33', pillText: '#A3B4FF' },
});

/** A page of this app (not /dashboard/app.js and the other files under it). @param {string} path */
const inApp = (path) =>
  path === '/dashboard' || (path.startsWith('/dashboard/') && !/\.[a-z0-9]+$/.test(path));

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
  history.pushState(null, '', path);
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
      href={href}
      className={className ?? 'underline underline-offset-3 hover:text-white'}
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
    <CloudLink
      href={href}
      className="inline-flex min-h-10 items-center self-start rounded-lg bg-[#ededed] px-3.5 font-medium text-[#111111] no-underline hover:bg-white"
    >
      {children}
    </CloudLink>
  );
}

/** @param {{id:string,title:string,action?:import('react').ReactNode,children:import('react').ReactNode,className?:string}} props */
export function Panel({ id, title, action, children, className = '' }) {
  return (
    <section
      aria-labelledby={id}
      className={`flex flex-col gap-3 rounded-xl border border-border bg-card p-5 ${className}`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id={id} className="m-0 text-[15px] font-semibold">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** @param {{app:AppId}} props */
export function AppPill({ app }) {
  const style = apps[app];
  return (
    <span
      className="rounded-full px-2 py-px text-xs"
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
        <h1 className="m-0 text-[28px] font-semibold tracking-[-0.02em]">{title}</h1>
        <p className="m-0 max-w-[620px] text-[#aaaaaa]">{description}</p>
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
        <span className="text-[#aaaaaa]">Storage</span>
        <span className="font-mono text-xs">
          {quota === null
            ? `${formatBytes(plan.used_bytes)} used`
            : `${formatBytes(plan.used_bytes)} of ${formatBytes(quota)}`}
        </span>
      </div>
      {quota === null ? null : (
        <div
          aria-hidden="true"
          className="flex h-1.5 gap-0.5 overflow-hidden rounded-sm bg-[#242424]"
        >
          {overview.apps.map((entry) =>
            entry.used_bytes > 0 ? (
              <span
                key={entry.app}
                className="h-1.5"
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
      className={`flex shrink-0 items-center justify-center rounded-full bg-[#242424] text-[#fafafa] ${size === 'sm' ? 'size-[22px] text-[11px]' : 'size-8 text-xs font-semibold'}`}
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
  return on.map((category) => category.label).join(', ');
}

/** Dec 21 (UTC). @param {string} instant */
export function shortDay(instant) {
  return new Date(instant).toLocaleDateString('en', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
