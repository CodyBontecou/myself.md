/** @typedef {import('./source.js').AppId} AppId */
/** @typedef {import('./source.js').DayValue} DayValue */

/** Strands colors, one per app. Pill colors are tuned for contrast on the dark card surface. */
export const apps = /** @type {const} */ ({
  health_md: { name: 'Health.md', color: '#FF7A45', pill: '#2a1810', pillText: '#FF9A70' },
  whereday: { name: 'Whereday', color: '#C8E36A', pill: '#1c2410', pillText: '#C8E36A' },
  screentime_md: { name: 'screentime.md', color: '#7B93FF', pill: '#161c33', pillText: '#A3B4FF' },
});

/** Keep in-app links client-side; modified clicks keep browser behavior.
 * @param {import('react').MouseEvent<HTMLAnchorElement>} event */
function followCloudLink(event) {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const destination = new URL(event.currentTarget.href);
  if (destination.origin !== location.origin || !destination.pathname.startsWith('/cloud')) return;
  event.preventDefault();
  history.pushState(null, '', destination.pathname + destination.search);
  window.dispatchEvent(new Event('popstate'));
  window.scrollTo(0, 0);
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

/** @param {number} bytes */
export function formatBytes(bytes) {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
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
