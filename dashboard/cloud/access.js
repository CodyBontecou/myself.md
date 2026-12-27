import { useEffect, useState } from 'react';
import { categoryShown } from './scope.js';
import { shareCategories } from '../../core/metric-registry.js';
import { buttonClass } from './dialog.js';
import { Avatar, CloudLink, PageHeader, Panel, ago, shortDay } from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./synthetic-access.js').AccessEntry} AccessEntry */
/** @typedef {import('./synthetic-sharing.js').Person} Person */

const fieldClass = 'cl-field';
const pageSize = 50;

/** @param {number} count @param {string} one @param {string} many */
const counted = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/** Who read it: the person, or their assistant. @param {AccessEntry} entry */
function reader(entry) {
  const name = entry.viewer.name ?? 'Someone';
  return entry.principal === 'agent' ? `${name}’s assistant` : name;
}

/** How they read it. @param {AccessEntry} entry */
function through(entry) {
  switch (entry.client.kind) {
    case 'web':
      return 'On the web';
    case 'mcp':
      return `Through ${entry.client.name}`;
    case 'in_app_agent':
      return `In ${entry.client.name}`;
    case 'scheduled':
      return `Scheduled task in ${entry.client.name}`;
    default:
      return entry.client.name;
  }
}

/** What they did, in counts only. @param {AccessEntry} entry */
function action(entry) {
  switch (entry.operation) {
    case 'catalog':
      return 'Looked at what you share';
    case 'records':
      return `Read ${counted(entry.records, 'record', 'records')}`;
    case 'record_read':
      return `Opened ${counted(entry.records, 'record', 'records')}`;
    case 'artifacts':
      return `Listed ${counted(entry.artifacts, 'file', 'files')}`;
    case 'artifact_read':
      return `Downloaded ${counted(entry.artifacts, 'file', 'files')}`;
    default:
      return 'Read your data';
  }
}

/** @param {AccessEntry} entry */
function covered(entry) {
  // A category this host doesn't show (scope.js) is named as other data, once.
  const labels = [
    ...new Set(
      entry.categories.map((id) =>
        categoryShown(id)
          ? (shareCategories.find((category) => category.id === id)?.label ?? 'Other')
          : 'other data',
      ),
    ),
  ];
  const dates =
    entry.first_date && entry.last_date
      ? entry.first_date === entry.last_date
        ? shortDay(`${entry.first_date}T00:00:00Z`)
        : `${shortDay(`${entry.first_date}T00:00:00Z`)} – ${shortDay(`${entry.last_date}T00:00:00Z`)}`
      : '';
  return [labels.join(', '), dates].filter(Boolean).join(' · ');
}

/** @param {{source:CloudSource}} props */
export function AccessPage({ source }) {
  const [viewer, setViewer] = useState('');
  const [assistantsOnly, setAssistantsOnly] = useState(false);
  const [entries, setEntries] = useState(/** @type {AccessEntry[]|null} */ (null));
  const [nextBefore, setNextBefore] = useState(/** @type {number|null} */ (null));
  const [people, setPeople] = useState(/** @type {Person[]} */ ([]));
  const [error, setError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => {
    let active = true;
    source
      .shares()
      .then((shares) => {
        if (active) setPeople(shares.effective.map((entry) => entry.person));
        return undefined;
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [source]);
  useEffect(() => {
    let active = true;
    source
      .accessLog({ viewer: viewer || undefined, assistantsOnly, limit: pageSize })
      .then((log) => {
        if (!active) return undefined;
        setEntries(log.entries);
        setNextBefore(log.next_before);
        setError('');
        return undefined;
      })
      .catch(() => {
        if (active) setError('The log could not be loaded. Reload the page to try again.');
      });
    return () => {
      active = false;
    };
  }, [source, viewer, assistantsOnly]);
  const more = async () => {
    if (nextBefore === null) return;
    setLoadingMore(true);
    try {
      const log = await source.accessLog({
        viewer: viewer || undefined,
        assistantsOnly,
        before: nextBefore,
        limit: pageSize,
      });
      setEntries((current) => [...(current ?? []), ...log.entries]);
      setNextBefore(log.next_before);
    } catch {
      setError('More of the log could not be loaded. Try again.');
    } finally {
      setLoadingMore(false);
    }
  };
  // Filter by anyone who can see your data now, or who appears in the log.
  const choices = [
    ...people,
    ...(entries ?? [])
      .map((entry) => entry.viewer)
      .filter((person) => !people.some((known) => known.id === person.id)),
  ].filter((person, index, list) => list.findIndex((other) => other.id === person.id) === index);
  /** Entries grouped by UTC day, newest first. */
  const days = (entries ?? []).reduce((groups, entry) => {
    const key = entry.at.slice(0, 10);
    const last = groups.at(-1);
    if (last?.key === key) last.entries.push(entry);
    else groups.push({ key, entries: [entry] });
    return groups;
  }, /** @type {{key:string,entries:AccessEntry[]}[]} */ ([]));
  return (
    <>
      <PageHeader
        title="Who looked at my data"
        description="Every read of something you share, by a person, their assistant or an agent. It shows what and when, never the values themselves."
      />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <section aria-label="Reads" className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-[180px] flex-col gap-1.5">
              <span className="text-muted-foreground">Person</span>
              <select
                className={fieldClass}
                value={viewer}
                onChange={(event) => setViewer(event.target.value)}
              >
                <option value="">Everyone</option>
                {choices.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name ?? 'Someone'}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-h-11 items-center gap-3">
              <input
                type="checkbox"
                className="cl-switch"
                checked={assistantsOnly}
                onChange={(event) => setAssistantsOnly(event.target.checked)}
              />
              Assistants and agents only
            </label>
          </div>
          {error && (
            <p role="alert" className="m-0 text-destructive">
              {error}
            </p>
          )}
          {!entries && !error && (
            <p role="status" className="m-0 text-muted-foreground">
              Loading the log…
            </p>
          )}
          {entries?.length === 0 && (
            <Panel id="empty" title="Nobody has read anything">
              <p className="m-0 text-secondary-foreground">
                {viewer || assistantsOnly
                  ? 'No reads match these filters in the last year.'
                  : 'Nobody has read anything you share in the last year.'}
              </p>
            </Panel>
          )}
          {days.map((group) => (
            <section
              key={group.key}
              aria-labelledby={`day-${group.key}`}
              className="flex flex-col cl-card"
            >
              <h2
                id={`day-${group.key}`}
                className="m-0 border-b border-border px-4 py-2.5 text-[13px] font-medium text-muted-foreground"
              >
                {shortDay(`${group.key}T00:00:00Z`)}
              </h2>
              <ul className="m-0 flex list-none flex-col p-0">
                {group.entries.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex items-start gap-3 border-b border-border px-4 py-3 last:border-0"
                  >
                    <Avatar initial={entry.viewer.initial} size="md" />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span>
                        <span className="font-medium">{reader(entry)}</span>
                        <span className="text-muted-foreground"> · {through(entry)}</span>
                      </span>
                      <span className="text-secondary-foreground">
                        {action(entry)}
                        {covered(entry) && ` · ${covered(entry)}`}
                      </span>
                    </div>
                    <time
                      dateTime={entry.at}
                      title={new Date(entry.at).toUTCString()}
                      className="shrink-0 text-[13px] text-muted-foreground"
                    >
                      {ago(entry.at, source.now)}
                    </time>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {nextBefore !== null && (
            <button
              type="button"
              className={`${buttonClass} self-start`}
              disabled={loadingMore}
              onClick={() => void more()}
            >
              {loadingMore ? 'Loading…' : 'Show older reads'}
            </button>
          )}
        </section>
        <aside className="flex flex-col gap-4">
          <Panel id="kept" title="What the log keeps">
            <p className="m-0 text-secondary-foreground">
              Who read, how, which categories and dates, and how many records or files. Never the
              values. Reads are kept for a year. Your own reads aren’t listed.
            </p>
          </Panel>
          <Panel id="stop" title="Don’t want someone reading?">
            <p className="m-0 text-secondary-foreground">
              Stop or narrow what you share with them. Their assistants lose access at the same
              time. What they already read can’t be called back.
            </p>
            <CloudLink href="/dashboard/sharing">Go to Sharing</CloudLink>
          </Panel>
        </aside>
      </div>
    </>
  );
}
