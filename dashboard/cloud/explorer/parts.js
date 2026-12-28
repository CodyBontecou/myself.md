// Pieces the explorer pages share (docs/cloud/explorer.md): links, highlighted sentences, the note
// box, tables, saving a file.
import { useEffect, useId, useState } from 'react';
import { reversed } from '../../../core/collections.js';
import { shiftDate } from '../../../core/daily-names.js';
import { monthDay, usualNeeds } from '../../../core/explore.js';
import { formatRange } from '../../../core/explorer-metrics.js';
import { markdownTable } from '../../../core/explore-review.js';
import { brand } from '../brand.js';
import { CloudLink, Skeleton } from '../ui.js';
import { messageOf, useShared } from './data.js';

/** @typedef {import('./data.js').Explorer} Explorer */
/** @typedef {import('../../../core/explore.js').Reading} Reading */
/** What every explorer page gets. @typedef {{source:import('../source.js').CloudSource, explorer:Explorer}} PageProps */

/** @param {string} id */
export const metricPath = (id) => `/dashboard/metric?id=${encodeURIComponent(id)}`;
/** @param {string} date */
export const dayPath = (date) => `/dashboard/day?date=${date}`;
/** @param {string} id */
export const reviewPath = (id) => `/dashboard/review?period=${id}`;

/** @param {string} title */
export function useTitle(title) {
  useEffect(() => {
    document.title = `${title} · ${brand.name}`;
  }, [title]);
}

/** A sentence with its numbers highlighted. @param {{text:import('../../../core/explore.js').Rich}} props */
export const RichText = ({ text }) =>
  text.map((part) => (typeof part === 'string' ? part : <mark key={part.mark}>{part.mark}</mark>));

/** "Yesterday" and "Last night" for yesterday, "On Dec 24" and "That night" for an older day.
 * @param {string} date @param {string} today */
export const dayWords = (date, today) =>
  date === shiftDate(today, -1)
    ? { day: 'Yesterday', night: 'Last night' }
    : { day: `On ${monthDay(date)}`, night: 'That night' };

/** The usual range and the comparison, for a table. @param {Pick<Reading, 'metric'|'usual'|'place'>} reading @returns {[string, string]} */
export const compared = ({ metric, usual, place }) => [
  usual ? formatRange(metric, usual) : 'Not known yet',
  place === 'above' ? 'Above' : place === 'below' ? 'Below' : place === 'in' ? 'In range' : '',
];

/** While the first numbers load, or when they can't.
 * @param {{error:string}} props */
export const Waiting = ({ error }) =>
  error ? (
    <p role="alert" className="cl-problem">
      {error}
    </p>
  ) : (
    <Skeleton label="Loading your numbers…" />
  );
/** Days still being read from their files (data.js useDaily). @param {{days:number}} props */
export const StillReading = ({ days }) =>
  days > 0 ? (
    <p role="status" className="cl-notice">
      Reading your older days: {days.toLocaleString('en')} to go. Usual ranges can still change.
    </p>
  ) : null;
/** Before the first upload. */
export const NothingYet = () => (
  <p className="m-0">
    Your phone hasn’t sent anything yet. Once it does, your numbers appear here, and your usual
    range after {usualNeeds} days. <CloudLink href="/dashboard/apps">Apps and storage</CloudLink>
  </p>
);

/** @param {{head:readonly string[], rows:ReadonlyArray<{key:string, cells:readonly import('react').ReactNode[]}>}} props */
export const Table = ({ head, rows }) => (
  <div className="hx-scroll">
    <table className="cl-table hx-table">
      <thead>
        <tr>
          {head.map((name) => (
            <th key={name} scope="col">
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ key, cells: [first, ...rest] }) => (
          <tr key={key}>
            <th scope="row">{first}</th>
            {rest.map((cell, column) => (
              <td key={head[column + 1]}>{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** Save text as a file, made in the browser. @param {string} name @param {string} text */
export function saveFile(name, text) {
  const type = name.endsWith('.csv') ? 'text/csv' : 'text/markdown';
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
/** @param {string} title @param {readonly string[]} head @param {ReadonlyArray<readonly string[]>} rows */
export const tableFile = (title, head, rows) => `# ${title}\n\n${markdownTable(head, rows)}\n`;

/**
 * The day's note: one per day, private to the person. Saving an empty note removes it.
 * @param {{explorer:Explorer, date:string, label:string, placeholder:string}} props
 */
export function NoteBox({ explorer, date, label, placeholder }) {
  const { notes, saveNote } = useShared(explorer);
  const saved = notes.find((note) => note.date === date)?.text ?? '';
  // Null until the person types: a note that arrives meanwhile still shows.
  const [typed, setTyped] = useState(/** @type {string|null} */ (null));
  const [state, setState] = useState({ busy: false, message: '', problem: '' });
  const hint = useId();
  const text = typed ?? saved;
  /** @param {string} next */
  const save = (next) => {
    setState({ busy: true, message: '', problem: '' });
    saveNote(date, next.trim())
      .then(() => {
        setTyped(null);
        setState({ busy: false, message: next.trim() ? 'Saved.' : 'Note removed.', problem: '' });
        return undefined;
      })
      .catch((/** @type {unknown} */ reason) =>
        setState({ busy: false, message: '', problem: messageOf(reason) }),
      );
  };
  return (
    <form
      className="hx-note-form"
      onSubmit={(event) => {
        event.preventDefault();
        save(text);
      }}
    >
      <label>
        {label}
        <textarea
          id="note-text"
          rows={Math.min(8, Math.max(2, text.split('\n').length))}
          maxLength={4000}
          placeholder={placeholder}
          value={text}
          aria-describedby={hint}
          onChange={(event) => setTyped(event.target.value)}
          className="cl-field"
        />
      </label>
      <div className="hx-tools">
        <button
          type="submit"
          className="cl-btn-primary"
          disabled={state.busy || text.trim() === saved}
        >
          Save note
        </button>
        {saved && (
          <button
            type="button"
            className="cl-link-danger"
            disabled={state.busy}
            onClick={() => save('')}
          >
            Delete note
          </button>
        )}
        <span id={hint} className="cl-small">
          Private. Assistants you connect can read it.
        </span>
        <span role="status">{state.message}</span>
      </div>
      {state.problem && (
        <p role="alert" className="cl-problem">
          {state.problem}
        </p>
      )}
    </form>
  );
}

/** Notes as list lines, newest first. @param {{notes:ReadonlyArray<import('./data.js').Note>, year?:boolean}} props */
export const NoteLines = ({ notes, year = false }) => (
  <ul className="cl-notes">
    {reversed(notes).map(({ date, text }) => (
      <li key={date}>
        <span className="hx-written">
          <b>
            {monthDay(date)}
            {year && `, ${date.slice(0, 4)}`}
          </b>{' '}
          {text}
        </span>
        <CloudLink href={dayPath(date)}>
          Open the day<span className="sr-only">, {monthDay(date)}</span>
        </CloudLink>
      </li>
    ))}
  </ul>
);
