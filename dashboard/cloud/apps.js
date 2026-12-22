import { useEffect, useState } from 'react';
import { Dialog } from 'radix-ui';
import { Dot, PageHeader, Panel, StorageMeter, ago, apps, failure, formatBytes } from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').CloudApps} CloudApps */
/** @typedef {import('./source.js').CloudJob} CloudJob */
/** @typedef {import('./source.js').Connection} Connection */
/** @typedef {import('./source.js').AppId} AppId */
/** @typedef {{kind:'disconnect',connection:Connection}|{kind:'delete'}|{kind:'account'}} Pending */

const appIds = /** @type {AppId[]} */ (['health_md', 'whereday', 'screentime_md']);
const what = {
  health_md: 'Health exports from Apple Health or Health Connect',
  whereday: 'Visits, saved places and outings',
  screentime_md: 'App and site usage, pickups',
};
const buttonClass =
  'inline-flex min-h-10 items-center justify-center self-start rounded-lg border border-border px-3.5 font-medium text-[#ededed] hover:bg-[#1c1c1c] disabled:opacity-50';
const dangerClass =
  'inline-flex min-h-10 items-center justify-center self-start rounded-lg border border-[#5a2626] px-3.5 font-medium text-[#f08484] hover:bg-[#2a1414] disabled:opacity-50';

/** @param {string} instant */
function shortDate(instant) {
  return new Date(instant).toLocaleDateString('en', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * A confirmation with optional fields. The action runs only from the confirm button.
 * @param {{title:string,description:string,confirmLabel:string,ready?:boolean,onConfirm:()=>Promise<void>,onClose:()=>void,children?:import('react').ReactNode}} props
 */
function Confirm({ title, description, confirmLabel, ready = true, onConfirm, onClose, children }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content className="cloud-app fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-auto rounded-xl border border-border bg-[#111111] p-5 text-[13px] text-[#ededed] outline-none">
          <Dialog.Title className="m-0 text-[17px] font-semibold">{title}</Dialog.Title>
          <Dialog.Description className="m-0 leading-relaxed text-[#bcbcbc]">
            {description}
          </Dialog.Description>
          {children}
          {error && (
            <p role="alert" className="m-0 text-[#f08484]">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Dialog.Close asChild>
              <button type="button" className={buttonClass} disabled={busy}>
                Cancel
              </button>
            </Dialog.Close>
            <button
              type="button"
              className={dangerClass}
              disabled={busy || !ready}
              onClick={() => {
                setBusy(true);
                setError('');
                onConfirm()
                  .then(onClose)
                  .catch((/** @type {unknown} */ reason) => {
                    setBusy(false);
                    setError(
                      reason instanceof Error ? reason.message : 'That did not work. Try again.',
                    );
                  });
              }}
            >
              {busy ? 'Working…' : confirmLabel}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** @param {{source:CloudSource,overview:CloudApps,onDone:(job:CloudJob)=>void,onClose:()=>void}} props */
function DeleteData({ source, overview, onDone, onClose }) {
  const [app, setApp] = useState(/** @type {AppId|'all'} */ ('all'));
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const dated = Boolean(start || end);
  const ready = !dated || (Boolean(start) && Boolean(end) && start <= end);
  const stored = overview.apps.filter((entry) => entry.used_bytes > 0);
  const fieldClass =
    'min-h-10 rounded-lg border border-[#454545] bg-[#080808] px-2.5 text-[#ededed] [color-scheme:dark]';
  return (
    <Confirm
      title="Delete data"
      description="Removes it everywhere at once: from your store, from everyone you shared with, and from any insight that cited it. Apps that send the same days again won't bring them back. This can't be undone."
      confirmLabel="Delete"
      ready={ready}
      onClose={onClose}
      onConfirm={async () => {
        const selection =
          app === 'all'
            ? dated
              ? /** @type {const} */ ({ type: 'dates', start_date: start, end_date: end })
              : /** @type {const} */ ({ type: 'all' })
            : dated
              ? /** @type {const} */ ({ type: 'app', app, start_date: start, end_date: end })
              : /** @type {const} */ ({ type: 'app', app });
        onDone(await source.deleteData(selection));
      }}
    >
      <label className="flex flex-col gap-1.5">
        <span className="text-[#aaaaaa]">From</span>
        <select
          className={fieldClass}
          value={app}
          onChange={(event) => setApp(/** @type {AppId|'all'} */ (event.target.value))}
        >
          <option value="all">All apps</option>
          {stored.map((entry) => (
            <option key={entry.app} value={entry.app}>
              {apps[entry.app].name}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="m-0 flex flex-wrap gap-3 border-0 p-0">
        <legend className="mb-1.5 p-0 text-[#aaaaaa]">Dates (leave empty for all dates)</legend>
        <label className="flex flex-1 flex-col gap-1.5">
          <span className="text-xs text-[#9a9a9a]">First day</span>
          <input
            type="date"
            className={fieldClass}
            value={start}
            onChange={(event) => setStart(event.target.value)}
          />
        </label>
        <label className="flex flex-1 flex-col gap-1.5">
          <span className="text-xs text-[#9a9a9a]">Last day</span>
          <input
            type="date"
            className={fieldClass}
            value={end}
            onChange={(event) => setEnd(event.target.value)}
          />
        </label>
      </fieldset>
      {!ready && <p className="m-0 text-xs text-[#f0b36a]">Pick a first and last day, in order.</p>}
    </Confirm>
  );
}

/** @param {{source:CloudSource,onDone:(job:CloudJob)=>void,onClose:()=>void}} props */
function DeleteAccount({ source, onDone, onClose }) {
  const [typed, setTyped] = useState('');
  return (
    <Confirm
      title="Delete my account"
      description="Your data becomes unreadable at once and is erased within 30 days: every app's uploads, your shares, your family membership and your access log. Your app purchases stay yours. This can't be undone."
      confirmLabel="Delete my account"
      ready={typed.trim().toLowerCase() === 'delete my account'}
      onClose={onClose}
      onConfirm={async () => onDone(await source.deleteAccount())}
    >
      <label className="flex flex-col gap-1.5">
        <span className="text-[#aaaaaa]">Type “delete my account” to confirm</span>
        <input
          className="min-h-10 rounded-lg border border-[#454545] bg-[#080808] px-2.5 text-[#ededed]"
          value={typed}
          autoComplete="off"
          onChange={(event) => setTyped(event.target.value)}
        />
      </label>
    </Confirm>
  );
}

/** @param {{connection:Connection,now:number,onDisconnect:()=>void}} props */
function ConnectionRow({ connection, now, onDisconnect }) {
  const problem = connection.last_failure
    ? failure(connection.last_failure.reason, connection.app).long
    : null;
  return (
    <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
      <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-0.5">
        <span className="font-medium">{connection.device_name}</span>
        <span className="text-xs text-[#9a9a9a]">
          {[connection.profile_name, connection.schedule].filter(Boolean).join(' · ')}
        </span>
        <span className={`text-xs ${problem ? 'text-[#f0b36a]' : 'text-[#9a9a9a]'}`}>
          {connection.disconnected_at
            ? `Disconnected ${shortDate(connection.disconnected_at)}. What it sent stays here.`
            : (problem ??
              (connection.last_upload_at
                ? `Last sent ${ago(connection.last_upload_at, now)}`
                : 'Connected. Nothing sent yet.'))}
        </span>
      </div>
      {!connection.disconnected_at && (
        <button
          type="button"
          className={buttonClass}
          aria-label={`Disconnect ${connection.device_name} from ${apps[connection.app].name}`}
          onClick={onDisconnect}
        >
          Disconnect
        </button>
      )}
    </div>
  );
}

/** @param {{source:CloudSource}} props */
export function AppsPage({ source }) {
  const [overview, setOverview] = useState(/** @type {CloudApps|null} */ (null));
  const [error, setError] = useState('');
  const [pending, setPending] = useState(/** @type {Pending|null} */ (null));
  const [exportJob, setExportJob] = useState(/** @type {CloudJob|null} */ (null));
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    source
      .apps()
      .then((result) => {
        if (active) setOverview(result);
        return undefined;
      })
      .catch(() => {
        if (active) setError('Your apps could not be loaded. Reload the page to try again.');
      });
    return () => {
      active = false;
    };
  }, [source]);
  // Poll a running export about every 2 seconds until it completes or fails.
  useEffect(() => {
    if (!exportJob || exportJob.status === 'completed' || exportJob.status === 'failed') return;
    const timer = setTimeout(() => {
      source
        .job(exportJob.job_id)
        .then(setExportJob)
        .catch(() => setExportJob({ ...exportJob, status: 'failed' }));
    }, 2000);
    return () => clearTimeout(timer);
  }, [source, exportJob]);
  const header = (
    <PageHeader
      title="Apps and storage"
      description="myself.md is an export destination in each app. What gets sent, and how often, is set by the app's own automations. Each device sends with its own key, which only uploads that app's data and can't read anything back."
    />
  );
  if (error)
    return (
      <>
        {header}
        <p role="alert" className="m-0 text-[#f08484]">
          {error}
        </p>
      </>
    );
  if (!overview)
    return (
      <>
        {header}
        <p role="status" className="m-0 text-[#aaaaaa]">
          Loading your apps…
        </p>
      </>
    );
  const { plan } = overview;
  const source_app = plan.source_app ? apps[plan.source_app].name : null;
  return (
    <>
      {header}
      {notice && (
        <p role="status" className="m-0 rounded-lg border border-border bg-card px-3.5 py-2.5">
          {notice}
        </p>
      )}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] items-start gap-4">
        <div className="flex min-w-0 flex-col gap-4">
          {appIds.map((app) => {
            const entry = overview.apps.find((item) => item.app === app);
            const connections = [
              ...(entry?.connections ?? []),
              ...overview.pending_connections.filter((item) => item.app === app),
            ];
            return (
              <section
                key={app}
                aria-labelledby={`app-${app}`}
                className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5"
              >
                <div className="flex flex-wrap items-center gap-2.5">
                  <Dot color={apps[app].color} />
                  <h2 id={`app-${app}`} className="m-0 flex-1 text-[15px] font-semibold">
                    {apps[app].name}
                  </h2>
                  <span className="font-mono text-xs text-[#bcbcbc]">
                    {formatBytes(entry?.used_bytes ?? 0)}
                  </span>
                </div>
                <span className="text-[#9a9a9a]">{what[app]}</span>
                {connections.length ? (
                  connections.map((connection) => (
                    <ConnectionRow
                      key={connection.connection_id}
                      connection={connection}
                      now={source.now}
                      onDisconnect={() => setPending({ kind: 'disconnect', connection })}
                    />
                  ))
                ) : (
                  <p className="m-0 border-t border-border pt-3 text-[#bcbcbc]">
                    Not connected. In {apps[app].name}, add myself.md as a destination in an
                    automation.
                  </p>
                )}
                {connections.length > 0 && (
                  <span className="text-xs text-[#9a9a9a]">
                    To change what’s sent, edit the automation in {apps[app].name}. Removing the
                    destination there stops new uploads and keeps what’s already here.
                  </span>
                )}
              </section>
            );
          })}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Panel id="plan" title="Your plan">
            <p className="m-0 text-[#bcbcbc]">
              {plan.tier === 'plus'
                ? 'myself.md Plus.'
                : plan.tier === 'included' && source_app
                  ? `Included with your ${source_app} purchase.`
                  : 'No myself.md plan right now. Uploads are paused; your data stays readable and exportable for 60 days.'}{' '}
              A paid Health.md, Whereday or screentime.md purchase, on iPhone or Android, each
              includes myself.md.
            </p>
            <StorageMeter overview={overview} />
            <div className="flex justify-between gap-3">
              <span className="text-[#aaaaaa]">Agent use this month</span>
              <span className="font-mono text-xs">[AGENT ALLOWANCE]</span>
            </div>
            {overview.account && (
              <span className="text-xs text-[#9a9a9a]">
                Stored in {overview.account.region === 'eu' ? 'the EU' : 'the US'}.
              </span>
            )}
            <a className={buttonClass} href="/pricing">
              See myself.md Plus
            </a>
          </Panel>
          <Panel id="export" title="Take it with you">
            <p className="m-0 text-[#bcbcbc]">
              Download everything you uploaded, exactly as the apps sent it, with your shares and
              access log.
            </p>
            {exportJob?.status === 'completed' ? (
              exportJob.download_url ? (
                <a className={buttonClass} href={exportJob.download_url}>
                  Download your export
                </a>
              ) : (
                <p role="status" className="m-0">
                  Your export is ready. This synthetic preview has no file to download.
                </p>
              )
            ) : (
              <button
                type="button"
                className={buttonClass}
                disabled={exportJob !== null && exportJob.status !== 'failed'}
                onClick={() => {
                  setExportJob({ job_id: '', status: 'accepted' });
                  source
                    .exportData()
                    .then(setExportJob)
                    .catch(() => setExportJob({ job_id: '', status: 'failed' }));
                }}
              >
                {exportJob && exportJob.status !== 'failed'
                  ? 'Preparing your export…'
                  : 'Export all my data'}
              </button>
            )}
            {exportJob?.status === 'failed' && (
              <p role="alert" className="m-0 text-[#f08484]">
                The export didn’t finish. Try again.
              </p>
            )}
          </Panel>
          <Panel id="delete" title="Delete data">
            <p className="m-0 text-[#bcbcbc]">
              Removes it everywhere at once: from your store, from everyone you shared with, and
              from any insight that cited it.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={buttonClass}
                disabled={plan.used_bytes === 0}
                onClick={() => setPending({ kind: 'delete' })}
              >
                By app or dates
              </button>
              <button
                type="button"
                className={dangerClass}
                onClick={() => setPending({ kind: 'account' })}
              >
                Delete my account
              </button>
            </div>
          </Panel>
        </div>
      </div>
      {pending?.kind === 'disconnect' && (
        <Confirm
          title={`Disconnect ${pending.connection.device_name}?`}
          description={`${pending.connection.device_name} stops sending ${apps[pending.connection.app].name} data at once. Everything it already sent stays in myself.md. To send again, connect it in ${apps[pending.connection.app].name}.`}
          confirmLabel="Disconnect"
          onClose={() => setPending(null)}
          onConfirm={async () => {
            setOverview(await source.disconnect(pending.connection.connection_id));
            setNotice(`${pending.connection.device_name} is disconnected. Its data stays here.`);
          }}
        />
      )}
      {pending?.kind === 'delete' && (
        <DeleteData
          source={source}
          overview={overview}
          onClose={() => setPending(null)}
          onDone={() => {
            setNotice(
              'Deleted. It no longer shows anywhere; stored copies are erased within 24 hours.',
            );
            void source.apps().then(setOverview);
          }}
        />
      )}
      {pending?.kind === 'account' && (
        <DeleteAccount
          source={source}
          onClose={() => setPending(null)}
          onDone={() =>
            setNotice(
              'Your account is being deleted. Your data is unreadable now and erased within 30 days.',
            )
          }
        />
      )}
    </>
  );
}
