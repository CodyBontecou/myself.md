import { useEffect, useState } from 'react';
import { brand } from './brand.js';
import { PageHeader, listed, shortDay } from './ui.js';
import { clinicDataLabels } from './synthetic-clinics.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./synthetic-clinics.js').ClinicConnection} ClinicConnection */

/** "07:00" → "7:00 AM", in the person's local time as the phone keeps it. @param {string} sendAt */
function clockTime(sendAt) {
  const [hours = 0, minutes = 0] = sendAt.split(':').map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** @param {Date} date */
const dayOf = (date) => date.toDateString();

/** The hour of the last send in the viewer's time: "Today, 7 AM", "Yesterday, 11 PM", "Dec 19, 7 AM".
 * @param {string} hour @param {number} now */
function lastSent(hour, now) {
  const at = new Date(hour);
  const time = at.toLocaleTimeString('en', { hour: 'numeric' });
  if (dayOf(at) === dayOf(new Date(now))) return `Today, ${time}`;
  if (dayOf(at) === dayOf(new Date(now - 86400000))) return `Yesterday, ${time}`;
  return `${at.toLocaleDateString('en', { month: 'short', day: 'numeric' })}, ${time}`;
}

/** Only an https link is shown (the server accepts no other). @param {string|null} url */
const safeLink = (url) => (url?.startsWith('https://') ? url : null);

/** @param {{connection:ClinicConnection,now:number}} props */
function DailyConnection({ connection, now }) {
  const rows = /** @type {[string, string][]} */ ([
    ['Sends', connection.data.map((item) => clinicDataLabels[item]).join(', ')],
    ['When', `Every day at ${clockTime(connection.send_at)}`],
    ['Last sent', connection.last_sent_hour ? lastSent(connection.last_sent_hour, now) : 'Not yet'],
    ['Fresh data on request', connection.fresh_data_on_request ? 'On' : 'Off'],
    ['Connected since', shortDay(`${connection.joined_on}T00:00:00Z`)],
    ['Paid by', connection.clinic_name],
  ]);
  const back = safeLink(connection.return_url);
  const title = `clinic-name-${connection.connection_id}-${connection.clinic_id}`;
  return (
    <section
      aria-labelledby={title}
      data-testid={`clinic-${connection.clinic_id}`}
      className="flex min-w-0 flex-col gap-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1">
        <h2 id={title} className="cl-h2">
          {connection.clinic_name}
        </h2>
        <span>{connection.sharing === 'on' ? 'On' : 'Paused'}</span>
      </div>
      {connection.grace_ends_on && (
        <p data-testid="clinic-grace" className="cl-warn">
          {connection.clinic_name} ended its access. Free access ends{' '}
          {shortDay(`${connection.grace_ends_on}T00:00:00Z`)}.
        </p>
      )}
      <table aria-label={`${connection.clinic_name} connection`} className="cl-table">
        <thead className="sr-only">
          <tr>
            <th scope="col">Detail</th>
            <th scope="col">Setting</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, value]) => (
            <tr key={label}>
              <th scope="row" className="w-[38%]">
                {label}
              </th>
              <td>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="m-0 text-muted-foreground">
        Your phone sends this straight to {connection.endpoint_host}. It doesn’t pass through{' '}
        {brand.cloud}. Change or stop it in the Health.md app.
      </p>
      {back && (
        <a
          href={back}
          rel="noopener noreferrer"
          data-testid="clinic-return"
          className="cl-link w-fit"
        >
          Back to {connection.clinic_name}
        </a>
      )}
    </section>
  );
}

/** Clinics the person's phone sends to every day. Read-only: changes happen in the Health.md app.
 * @param {{source:CloudSource}} props */
export function ClinicsPage({ source }) {
  const [connections, setConnections] = useState(/** @type {ClinicConnection[]|null} */ (null));
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    source
      .clinics()
      .then((result) => {
        if (active) setConnections(result.clinics);
        return undefined;
      })
      .catch((/** @type {unknown} */ reason) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Clinics could not load.');
      });
    return () => {
      active = false;
    };
  }, [source]);
  const sending = (connections ?? []).filter((item) => item.sharing === 'on');
  return (
    <>
      <PageHeader
        title="Clinics"
        description={
          <>
            {sending.length > 0 && (
              <>
                Your phone sends to <mark>{listed(sending.map((item) => item.clinic_name))}</mark>{' '}
                every day.{' '}
              </>
            )}
            Clinics only see what you agree to.
          </>
        }
      />
      {error ? (
        <p role="alert" className="cl-problem">
          {error}
        </p>
      ) : !connections ? (
        <p role="status" className="m-0 text-muted-foreground">
          Loading…
        </p>
      ) : connections.length ? (
        connections.map((connection) => (
          <DailyConnection
            key={`${connection.connection_id}/${connection.clinic_id}`}
            connection={connection}
            now={source.now}
          />
        ))
      ) : (
        <section
          aria-labelledby="no-clinics"
          data-testid="clinics-empty"
          className="flex flex-col gap-4"
        >
          <h2 id="no-clinics" className="cl-h2">
            No clinics yet
          </h2>
          <p className="m-0">Got a code from a clinic? Scan it in the Health.md app.</p>
        </section>
      )}
    </>
  );
}
