import { brand } from './brand.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Confirm, buttonClass, dangerClass } from './dialog.js';
import { comingSoon } from './destinations.js';
import {
  Dot,
  PageHeader,
  Panel,
  StorageMeter,
  ago,
  apps,
  failure,
  formatBytes,
  shortDay,
} from './ui.js';
import { accountDeletionNoticeFor } from '../../core/account-deletion.js';
import { appShown, onlyApp } from './scope.js';
import { deleteNotes } from './source.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').CloudApps} CloudApps */
/** @typedef {import('./source.js').CloudJob} CloudJob */
/** @typedef {import('./source.js').Connection} Connection */
/** @typedef {import('./source.js').AppId} AppId */
/** @typedef {{kind:'disconnect',connection:Connection}|{kind:'delete'}|{kind:'account'}} Pending */

export const appIds = /** @type {AppId[]} */ (['health_md', 'whereday', 'screentime_md']);
const what = {
  health_md: 'Health exports from Apple Health or Health Connect',
  whereday: 'Visits, saved places and outings',
  screentime_md: 'App and site usage, pickups',
};
/** @param {string} instant */
function shortDate(instant) {
  return new Date(instant).toLocaleDateString('en', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
/** The beta's last day, `2027-01-31`, as "31 January 2027". @param {string} day */
function betaDay(day) {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** @type {AppId[]} */
const noApps = [];

/** The delete warnings the owner approved, keyed like the delete job's `notes`. */
export const deleteNoteText = {
  may_resend: `Your apps may send this again. To stop it, change what the app sends in its ${brand.service} automation.`,
  undated_kept:
    'Records without a date (for example some place details) aren’t removed by a date range; delete by app or metric to remove them.',
};

/** What a delete job says after its first line: disconnected devices, then its notes. @param {CloudJob} job */
export function deleteDetails(job) {
  const count = job.disconnected_connections ?? 0;
  return [
    ...(count ? [`${count === 1 ? '1 device is' : `${count} devices are`} disconnected.`] : []),
    ...(job.notes ?? []).map((note) => deleteNoteText[note]),
  ];
}

/** A delete the page is following: big ones finish in the background (ingest).
 * `read`: how to read the job (a guardian reads a child's through the family route); default
 * `source.job`. `misses`: reads that failed in a row, which slow the polling down.
 * @typedef {{job:CloudJob,label:string,retry?:()=>Promise<CloudJob>,read?:()=>Promise<CloudJob>,misses?:number}} DeleteRun */

const deleteEnded = new Set(['completed', 'failed', 'expired']);
const deleteRunText = {
  accepted: 'Deleting… It’s already hidden everywhere. You can close this page.',
  running: 'Deleting… It’s already hidden everywhere. You can close this page.',
  queued:
    'Waiting for an earlier delete to finish. It’s already hidden everywhere. You can close this page.',
  retrying: 'Not deleted yet. It stays hidden and we keep trying.',
};

/**
 * Follows deletes that answered 202: polls each job (every 2 s; every 15 s while only retrying
 * or after a failed read)
 * and hands it to `onEnded` once it completes or fails.
 * @param {CloudSource} source @param {(run:DeleteRun)=>void} onEnded
 */
export function useDeleteRuns(source, onEnded) {
  const [runs, setRuns] = useState(/** @type {DeleteRun[]} */ ([]));
  const ended = useRef(onEnded);
  useEffect(() => {
    ended.current = onEnded;
  });
  useEffect(() => {
    const open = runs.filter((run) => !deleteEnded.has(run.job.status));
    if (!open.length) return;
    const delay = open.some((run) => run.job.status !== 'retrying' && !run.misses) ? 2000 : 15000;
    const timer = setTimeout(() => {
      Promise.all(
        open.map((run) =>
          (run.read ? run.read() : source.job(run.job.job_id)).then(
            (job) => ({ ...run, misses: 0, job: { ...run.job, ...job } }),
            // A failed read keeps the run; the next poll tries again, every 15 s.
            () => ({ ...run, misses: (run.misses ?? 0) + 1, job: { ...run.job } }),
          ),
        ),
      )
        .then((polled) => {
          polled.filter((run) => deleteEnded.has(run.job.status)).forEach(ended.current);
          setRuns((list) =>
            list.flatMap((run) => {
              const next = polled.find((item) => item.job.job_id === run.job.job_id) ?? run;
              return deleteEnded.has(next.job.status) ? [] : [next];
            }),
          );
          return undefined;
        })
        .catch(() => undefined);
    }, delay);
    return () => clearTimeout(timer);
  }, [source, runs]);
  // Follow a delete; the same job again (a repeated selection) replaces it.
  const follow = useCallback(
    (/** @type {DeleteRun} */ run) =>
      setRuns((list) => [...list.filter((item) => item.job.job_id !== run.job.job_id), run]),
    [],
  );
  return { runs, follow };
}

/**
 * The notice when a followed delete ends. `replaced_by_all`: a later "delete everything" covered it.
 * @param {DeleteRun} run @param {string} deleted the first line of a finished delete
 */
export function deleteEndedText(run, deleted) {
  if (run.job.status !== 'completed')
    return `${run.label}: this delete stopped because the account is being deleted.`;
  if (run.job.reason === 'replaced_by_all') return `${run.label}: covered by deleting everything.`;
  return [deleted, ...deleteDetails(run.job)].join(' ');
}

/** @param {{runs:DeleteRun[],onFollow:(run:DeleteRun)=>void}} props */
export function DeleteRuns({ runs, onFollow }) {
  const [busy, setBusy] = useState('');
  return runs.length ? (
    <ul
      aria-label="Deletes in progress"
      aria-live="polite"
      className="m-0 flex list-none flex-col gap-2 p-0"
    >
      {runs.map((run) => (
        <li
          key={run.job.job_id}
          className="flex flex-wrap items-center gap-x-3 gap-y-2 cl-card rounded-2xl px-3.5 py-2.5"
        >
          <span className="min-w-0 flex-1">
            {[
              `${run.label}: ${deleteRunText[/** @type {keyof typeof deleteRunText} */ (run.job.status)] ?? deleteRunText.running}`,
              ...(run.job.status === 'retrying' && run.job.next_try_at
                ? [
                    `Next try around ${new Date(run.job.next_try_at).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' })}.`,
                  ]
                : []),
              ...deleteDetails(run.job),
            ].join(' ')}
          </span>
          {run.job.status === 'retrying' && run.retry && (
            <button
              type="button"
              className={buttonClass}
              disabled={busy === run.job.job_id}
              onClick={() => {
                const { retry } = run;
                if (!retry) return;
                setBusy(run.job.job_id);
                retry()
                  .then((job) => onFollow({ ...run, job: { ...run.job, ...job } }))
                  .catch(() => undefined)
                  .finally(() => setBusy(''));
              }}
            >
              Try again now
            </button>
          )}
        </li>
      ))}
    </ul>
  ) : null;
}

/** Names a delete for its progress line; `whose` ("Ava’s") for a guardian's delete.
 * @param {import('./source.js').DeleteSelection|{type:string}} selection @param {string} [whose] */
export function deleteLabel(selection, whose) {
  if ('app' in selection)
    return `${whose ? `${whose} ` : ''}${apps[selection.app].name} data${'start_date' in selection && selection.start_date ? ' in a date range' : ''}`;
  if (selection.type === 'all') return whose ? `All of ${whose} data` : 'All your data';
  return `${whose ? `${whose} data` : 'Data'}${selection.type === 'dates' ? ' in a date range' : ''}`;
}

/** @param {{notes:import('./source.js').DeleteNote[]}} props */
function DeleteNotes({ notes }) {
  return notes.length ? (
    <ul
      role="note"
      className="m-0 flex list-none flex-col gap-1.5 rounded-2xl border border-cl-warning-border bg-cl-warning-bg p-3 text-cl-warning"
    >
      {notes.map((note) => (
        <li key={note}>{deleteNoteText[note]}</li>
      ))}
    </ul>
  ) : null;
}

/** Where a delete reaches. Insights are named only while they exist (owner, 2026-12-24).
 * @param {string} store "your store", "Ava’s store" @param {boolean} insights */
export function deleteReach(store, insights) {
  return insights
    ? `Removes it everywhere at once: from ${store}, from everyone it was shared with, and from any insight that cited it.`
    : `Removes it everywhere at once: from ${store} and from everyone it was shared with.`;
}

/**
 * Delete by app and dates: your own data, or (on Family) a guardian's delete of their child's.
 * `whose` ("Ava’s") names a guardian's delete in its progress line.
 * `connected` lists the apps with a connected device: picking one offers to disconnect it too.
 * @param {{choices:AppId[],connected?:AppId[],whose?:string,title?:string,description?:string,onDelete:(selection:import('./source.js').DeleteSelection,options:import('./source.js').DeleteOptions)=>Promise<CloudJob>,onDone:(job:CloudJob,run:{label:string,retry:()=>Promise<CloudJob>})=>void,onClose:()=>void}} props
 */
export function DeleteData({
  choices,
  connected = noApps,
  whose,
  title = 'Delete data',
  description = `${deleteReach('your store', false)} This can’t be undone.`,
  onDelete,
  onDone,
  onClose,
}) {
  const [app, setApp] = useState(/** @type {AppId|'all'} */ ('all'));
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [unplug, setUnplug] = useState(true);
  const offerDisconnect = app !== 'all' && connected.includes(app);
  const disconnect = offerDisconnect && unplug;
  const dated = Boolean(start || end);
  const ready = !dated || (Boolean(start) && Boolean(end) && start <= end);
  const fieldClass = 'cl-field';
  return (
    <Confirm
      title={title}
      description={description}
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
        const retry = () => onDelete(selection, { disconnect });
        onDone(await retry(), { label: deleteLabel(selection, whose), retry });
      }}
    >
      <label className="flex flex-col gap-1.5">
        <span className="text-muted-foreground">From</span>
        <select
          className={fieldClass}
          value={app}
          onChange={(event) => setApp(/** @type {AppId|'all'} */ (event.target.value))}
        >
          {/* On a one-app host, the other apps' data is still deleted with everything. */}
          <option value="all">{onlyApp ? 'All my data' : 'All apps'}</option>
          {choices.map((id) => (
            <option key={id} value={id}>
              {apps[id].name}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="m-0 flex flex-wrap gap-3 border-0 p-0">
        <legend className="mb-1.5 p-0 text-muted-foreground">
          Dates (leave empty for all dates)
        </legend>
        <label className="flex flex-1 flex-col gap-1.5">
          <span className="text-[13px] text-muted-foreground">First day</span>
          <input
            type="date"
            className={fieldClass}
            value={start}
            onChange={(event) => setStart(event.target.value)}
          />
        </label>
        <label className="flex flex-1 flex-col gap-1.5">
          <span className="text-[13px] text-muted-foreground">Last day</span>
          <input
            type="date"
            className={fieldClass}
            value={end}
            onChange={(event) => setEnd(event.target.value)}
          />
        </label>
      </fieldset>
      {!ready && (
        <p className="m-0 text-[13px] text-cl-warning">Pick a first and last day, in order.</p>
      )}
      {app === 'all' && !dated && (
        <p className="m-0 text-[13px] text-muted-foreground" data-testid="delete-clears-clinics">
          Everything also clears the clinic connections {whose ? `${whose}` : 'your'} phones
          reported here. A phone still connected reports them again when they change.
        </p>
      )}
      {offerDisconnect && (
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-0.5 size-5 accent-primary"
            checked={unplug}
            onChange={(event) => setUnplug(event.target.checked)}
          />
          <span>
            Also disconnect this app’s devices
            <span className="block text-[13px] text-muted-foreground">
              They stop sending {apps[app].name} data, so nothing comes back. To send again, connect
              them in {apps[app].name}.
            </span>
          </span>
        </label>
      )}
      <DeleteNotes
        notes={deleteNotes({ dates: dated }).filter(
          (note) => !(disconnect && note === 'may_resend'),
        )}
      />
    </Confirm>
  );
}

/** @param {{source:CloudSource,onDone:(result:import('./source.js').AccountDeletion)=>void,onClose:()=>void}} props */
function DeleteAccount({ source, onDone, onClose }) {
  const [typed, setTyped] = useState('');
  return (
    <Confirm
      title="Delete my account"
      description={accountDeletionNoticeFor(brand.key)}
      confirmLabel="Delete my account"
      ready={typed.trim().toLowerCase() === 'delete my account'}
      onClose={onClose}
      onConfirm={async () => onDone(await source.deleteAccount())}
    >
      <label className="flex flex-col gap-1.5">
        <span className="text-muted-foreground">Type “delete my account” to confirm</span>
        <input
          className="cl-field"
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
        <span className="text-[13px] text-muted-foreground">
          {[connection.profile_name, connection.schedule].filter(Boolean).join(' · ')}
        </span>
        <span className={`text-[13px] ${problem ? 'text-cl-warning' : 'text-muted-foreground'}`}>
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

/** @param {{source:CloudSource,insights:boolean}} props */
export function AppsPage({ source, insights }) {
  const [overview, setOverview] = useState(/** @type {CloudApps|null} */ (null));
  const [error, setError] = useState('');
  const [pending, setPending] = useState(/** @type {Pending|null} */ (null));
  const [exportJob, setExportJob] = useState(/** @type {CloudJob|null} */ (null));
  const [notice, setNotice] = useState('');
  const deletes = useDeleteRuns(source, (run) => {
    setNotice(
      deleteEndedText(
        run,
        'Deleted. It no longer shows anywhere; stored copies are erased within 24 hours.',
      ),
    );
    void source.apps().then(setOverview);
  });
  const { follow } = deletes;
  const [agentUse, setAgentUse] = useState(
    /** @type {import('./synthetic-agents.js').AgentUse|null} */ (null),
  );
  useEffect(() => {
    let active = true;
    // Extra: if it fails, the placeholder stays and the rest of the page still shows.
    source
      .agentUse()
      .then((result) => {
        if (active) setAgentUse(result);
        return undefined;
      })
      .catch(() => undefined);
    source
      .apps()
      .then((result) => {
        if (!active) return undefined;
        setOverview(result);
        // Deletes still running after a reload, from the overview (no dates or names in it).
        (result.delete_jobs ?? [])
          .filter((job) => !['completed', 'failed'].includes(job.status))
          .forEach((job) =>
            follow({
              job: { job_id: job.job_id, status: job.status },
              label: deleteLabel({ type: job.selection_type }),
            }),
          );
        return undefined;
      })
      .catch(() => {
        if (active) setError('Your apps could not be loaded. Reload the page to try again.');
      });
    return () => {
      active = false;
    };
  }, [source, follow]);
  // Poll a running export about every 2 seconds until it completes or fails.
  useEffect(() => {
    // An empty id is the placeholder while the export request is still on its way.
    if (!exportJob?.job_id || ['completed', 'failed', 'expired'].includes(exportJob.status)) return;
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
      description={`${brand.service} is an export destination in each app. What gets sent, and how often, is set by the app's own automations. Each device sends with its own key, which only uploads that app's data and can't read anything back.`}
    />
  );
  if (error)
    return (
      <>
        {header}
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      </>
    );
  if (!overview)
    return (
      <>
        {header}
        <p role="status" className="m-0 text-muted-foreground">
          Loading your apps…
        </p>
      </>
    );
  const { plan } = overview;
  // A purchase in an app this host doesn't show (scope.js) is named generally.
  const source_app = plan.source_app
    ? appShown(plan.source_app)
      ? apps[plan.source_app].name
      : 'app'
    : null;
  const otherBytes = overview.apps
    .filter((entry) => !appShown(entry.app))
    .reduce((sum, entry) => sum + entry.used_bytes, 0);
  return (
    <>
      {header}
      {notice && (
        <p role="status" className="m-0 cl-card rounded-2xl px-3.5 py-2.5">
          {notice}
        </p>
      )}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] items-start gap-4">
        <div className="flex min-w-0 flex-col gap-4">
          {appIds.filter(appShown).map((app) => {
            const entry = overview.apps.find((item) => item.app === app);
            const connections = [
              ...(entry?.connections ?? []),
              ...overview.pending_connections.filter((item) => item.app === app),
            ];
            return (
              <section
                key={app}
                aria-labelledby={`app-${app}`}
                className="flex flex-col gap-3 cl-card p-5"
              >
                <div className="flex flex-wrap items-center gap-2.5">
                  <Dot color={apps[app].color} />
                  <h2 id={`app-${app}`} className="m-0 flex-1 text-[15px] font-semibold">
                    {apps[app].name}
                  </h2>
                  <span className="font-mono text-[13px] text-secondary-foreground">
                    {formatBytes(entry?.used_bytes ?? 0)}
                  </span>
                </div>
                <span className="text-muted-foreground">{what[app]}</span>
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
                  <p className="m-0 border-t border-border pt-3 text-secondary-foreground">
                    {comingSoon(app)
                      ? `Not connected. ${apps[app].name} can send to ${brand.service} soon; there’s nothing to set up yet.`
                      : `Not connected. In ${apps[app].name}, add ${brand.service} as a destination in an automation.`}
                  </p>
                )}
                {connections.length > 0 && (
                  <span className="text-[13px] text-muted-foreground">
                    To change what’s sent, edit the automation in {apps[app].name}. Removing the
                    destination there stops new uploads and keeps what’s already here.
                  </span>
                )}
              </section>
            );
          })}
          {otherBytes > 0 && (
            <section aria-labelledby="app-other" className="flex flex-col gap-2 cl-card p-5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 id="app-other" className="m-0 flex-1 text-[15px] font-semibold">
                  Other data
                </h2>
                <span className="font-mono text-[13px] text-secondary-foreground">
                  {formatBytes(otherBytes)}
                </span>
              </div>
              <span className="text-muted-foreground">
                Sent to your account by other apps. It stays stored, counts toward your storage, and
                is in your export and in Delete data.
              </span>
            </section>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Panel id="plan" title="Your plan">
            <p className="m-0 text-secondary-foreground">
              {plan.tier === 'plus'
                ? `${brand.service} Plus.`
                : plan.beta_until
                  ? `Included in the family beta until ${betaDay(plan.beta_until)}.`
                  : plan.tier === 'included' && source_app
                    ? `Included with your ${source_app} purchase.`
                    : `No ${brand.service} plan right now. Uploads are paused; your data stays readable and exportable for 60 days.`}{' '}
              {onlyApp
                ? `A paid ${apps[onlyApp].name} purchase, on iPhone or Android, includes ${brand.service}.`
                : `A paid Health.md, Whereday or screentime.md purchase, on iPhone or Android, each includes ${brand.service}.`}
            </p>
            <StorageMeter overview={overview} />
            {/* Questions only exist while Ask your data is offered (owner, 2026-12-24). */}
            {agentUse?.ask_enabled === true && (
              <div className="flex justify-between gap-3">
                <span className="text-muted-foreground">Agent use this month</span>
                <span className="font-mono text-[13px]">
                  {agentUse
                    ? `${agentUse.questions_used} ${agentUse.questions_used === 1 ? 'question' : 'questions'}`
                    : '[AGENT ALLOWANCE]'}
                </span>
              </div>
            )}
            {overview.account && (
              <span className="text-[13px] text-muted-foreground">
                Stored in {overview.account.region === 'eu' ? 'the EU' : 'the US'}.
              </span>
            )}
            <a className={buttonClass} href="/pricing">
              See {brand.service} Plus
            </a>
          </Panel>
          <Panel id="export" title="Take it with you">
            <p className="m-0 text-secondary-foreground">
              Download everything you uploaded, exactly as the apps sent it, with your shares and
              access log.
            </p>
            {exportJob?.status === 'completed' ? (
              <div className="flex flex-col gap-2">
                <p role="status" className="m-0">
                  Your export is ready
                  {exportJob.files === undefined
                    ? '.'
                    : `: ${exportJob.files.toLocaleString('en')} files, ${formatBytes(exportJob.bytes ?? 0)}.`}
                  {exportJob.expires_at ? ` Kept until ${shortDay(exportJob.expires_at)}.` : ''}
                  {exportJob.withheld
                    ? ` ${exportJob.withheld === 1 ? '1 file' : `${exportJob.withheld.toLocaleString('en')} files`} still being deleted ${exportJob.withheld === 1 ? 'is' : 'are'} left out.`
                    : ''}
                </p>
                <ul aria-label="Export files" className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {(exportJob.parts ?? []).map((part) => (
                    <li key={part.part} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {part.url ? (
                        <a className={buttonClass} href={part.url} download>
                          Download part {part.part}
                        </a>
                      ) : (
                        <span>Part {part.part}</span>
                      )}
                      <span className="font-mono text-[13px] text-muted-foreground">
                        {formatBytes(part.bytes)} · {part.files.toLocaleString('en')} files
                      </span>
                    </li>
                  ))}
                </ul>
                {source.synthetic ? (
                  <span className="text-[13px] text-muted-foreground">
                    This synthetic preview has no file to download.
                  </span>
                ) : (
                  <span className="text-[13px] text-muted-foreground">
                    Download links work for 15 minutes.{' '}
                    <button
                      type="button"
                      className="cl-link min-h-0"
                      onClick={() =>
                        void source
                          .job(exportJob.job_id)
                          .then(setExportJob)
                          .catch(() => setExportJob({ ...exportJob, status: 'failed' }))
                      }
                    >
                      Get fresh links
                    </button>
                  </span>
                )}
              </div>
            ) : (
              <button
                type="button"
                className={buttonClass}
                disabled={
                  exportJob !== null &&
                  exportJob.status !== 'failed' &&
                  exportJob.status !== 'expired'
                }
                onClick={() => {
                  setExportJob({ job_id: '', status: 'accepted' });
                  source
                    .exportData()
                    .then(setExportJob)
                    .catch(() => setExportJob({ job_id: '', status: 'failed' }));
                }}
              >
                {exportJob && exportJob.status !== 'failed' && exportJob.status !== 'expired'
                  ? 'Preparing your export…'
                  : 'Export all my data'}
              </button>
            )}
            {exportJob?.status === 'expired' && (
              <p className="m-0 text-secondary-foreground">
                That export was kept 7 days and has expired.
              </p>
            )}
            {exportJob?.status === 'failed' && (
              <p role="alert" className="m-0 text-destructive">
                The export didn’t finish. Try again.
              </p>
            )}
          </Panel>
          <Panel id="delete" title="Delete data">
            <p className="m-0 text-secondary-foreground">{deleteReach('your store', insights)}</p>
            <DeleteRuns runs={deletes.runs} onFollow={follow} />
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
          description={`${pending.connection.device_name} stops sending ${apps[pending.connection.app].name} data at once. Everything it already sent stays in ${brand.service}. To send again, connect it in ${apps[pending.connection.app].name}.`}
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
          choices={overview.apps
            .filter((entry) => entry.used_bytes > 0 && appShown(entry.app))
            .map((entry) => entry.app)}
          connected={overview.apps
            .filter((entry) => entry.connections.some((item) => !item.disconnected_at))
            .map((entry) => entry.app)}
          description={`${deleteReach('your store', insights)} This can’t be undone.`}
          onDelete={(selection, options) => source.deleteData(selection, options)}
          onClose={() => setPending(null)}
          onDone={(job, run) => {
            if (job.status === 'completed')
              setNotice(
                [
                  'Deleted. It no longer shows anywhere; stored copies are erased within 24 hours.',
                  ...deleteDetails(job),
                ].join(' '),
              );
            else {
              // A big delete goes on in the background; it's hidden everywhere already.
              setNotice('');
              follow({ ...run, job });
            }
            void source.apps().then(setOverview);
          }}
        />
      )}
      {pending?.kind === 'account' && (
        <DeleteAccount
          source={source}
          onClose={() => setPending(null)}
          onDone={(result) =>
            setNotice(
              result.state === 'failed'
                ? `Your account couldn’t be deleted${result.error && !/^[a-z][a-z0-9_]*$/.test(result.error) ? `: ${result.error}` : '.'} Try again.`
                : result.state === 'completed'
                  ? 'Your account is deleted.'
                  : 'Your account is being deleted. Your data is unreadable now.',
            )
          }
        />
      )}
    </>
  );
}
