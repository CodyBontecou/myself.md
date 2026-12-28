import { useEffect, useState } from 'react';
import { categoryShown } from './scope.js';
import { shareCategories } from '../../core/metric-registry.js';
import { buttonClass } from './dialog.js';
import { CloudLink, PageHeader, Panel, ago, listed, longDay, dateDay } from './ui.js';
import { addDays } from './source.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./synthetic-access.js').AccessEntry} AccessEntry */
/** @typedef {import('./synthetic-sharing.js').Person} Person */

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
      return 'on the web';
    case 'mcp':
      return `through ${entry.client.name}`;
    case 'in_app_agent':
      return `in ${entry.client.name}`;
    case 'scheduled':
      return `through a scheduled task in ${entry.client.name}`;
    default:
      return `through ${entry.client.name}`;
  }
}

/** What they did, in counts only: "read 14 records". @param {AccessEntry} entry */
function action(entry) {
  switch (entry.operation) {
    case 'catalog':
      return 'looked at what you share';
    case 'records':
      return `read ${counted(entry.records, 'record', 'records')}`;
    case 'record_read':
      return `opened ${counted(entry.records, 'record', 'records')}`;
    case 'artifacts':
      return `listed ${counted(entry.artifacts, 'file', 'files')}`;
    case 'artifact_read':
      return `downloaded ${counted(entry.artifacts, 'file', 'files')}`;
    default:
      return 'read your data';
  }
}

/** " of Sleep, Dec 13 to Dec 26". @param {AccessEntry} entry */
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
        ? dateDay(entry.first_date)
        : `${dateDay(entry.first_date)} to ${dateDay(entry.last_date)}`
      : '';
  return [labels.length && entry.operation !== 'catalog' ? ` of ${listed(labels)}` : '', dates]
    .filter(Boolean)
    .join(', ');
}

/** "Today", "Yesterday" or "Wednesday, December 23", in UTC like the log's days.
 * @param {string} date @param {string} today */
const dayName = (date, today) =>
  date === today ? 'Today' : date === addDays(today, -1) ? 'Yesterday' : longDay(date);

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
  const newest = !viewer && !assistantsOnly ? entries?.[0] : undefined;
  return (
    <>
      <PageHeader
        title="Who looked at my data"
        description={
          <>
            {newest && (
              <>
                <mark>{reader(newest)}</mark> was the last to look, {ago(newest.at, source.now)}
                .{' '}
              </>
            )}
            You see who read what and when, never the values.
          </>
        }
        action={
          <div className="flex flex-wrap items-center gap-x-7 gap-y-3">
            <label className="flex flex-wrap items-center gap-2.5">
              Show
              <select
                className="cl-field font-medium"
                value={viewer}
                onChange={(event) => setViewer(event.target.value)}
              >
                <option value="">everyone</option>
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
                checked={assistantsOnly}
                onChange={(event) => setAssistantsOnly(event.target.checked)}
              />
              Assistants and agents only
            </label>
          </div>
        }
      />
      {error && (
        <p role="alert" className="cl-problem">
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
          <p className="m-0">
            {viewer || assistantsOnly
              ? 'No reads match these filters in the last year.'
              : 'Nobody has read anything you share in the last year.'}
          </p>
        </Panel>
      )}
      {days.length > 0 && (
        <section aria-label="Reads" className="flex min-w-0 flex-col gap-12">
          {days.map((group) => (
            <Panel key={group.key} id={`day-${group.key}`} title={dayName(group.key, source.today)}>
              <ul className="cl-notes">
                {group.entries.map((entry) => (
                  <li key={entry.id}>
                    <span>
                      <b>{reader(entry)}</b> {action(entry)}
                      {covered(entry)}, {through(entry)}.
                    </span>
                    <time
                      dateTime={entry.at}
                      title={new Date(entry.at).toUTCString()}
                      className="cl-small"
                    >
                      {ago(entry.at, source.now)}
                    </time>
                  </li>
                ))}
              </ul>
            </Panel>
          ))}
          {nextBefore !== null && (
            <button
              type="button"
              className={buttonClass}
              disabled={loadingMore}
              onClick={() => void more()}
            >
              {loadingMore ? 'Loading…' : 'Show earlier'}
            </button>
          )}
        </section>
      )}
      <Panel id="stop" title="Don’t want someone reading?">
        <p className="m-0">
          Stop or narrow what you share with them. Their assistants lose access at the same time.
          What they already read can’t be called back.
        </p>
        <CloudLink href="/dashboard/sharing">Go to Sharing</CloudLink>
        <p className="cl-small m-0">Reads are kept for a year. Your own reads aren’t listed.</p>
      </Panel>
    </>
  );
}
