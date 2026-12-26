import { useEffect, useState } from 'react';
import { PageHeader, shortDay } from './ui.js';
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
  ]);
  const since = `Since ${shortDay(`${connection.joined_on}T00:00:00Z`)}`;
  const back = safeLink(connection.return_url);
  return (
    <div
      data-testid={`clinic-${connection.clinic_id}`}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex items-baseline gap-2">
          <span className="text-[17px] font-semibold">{connection.clinic_name}</span>
          <span
            className={`rounded-full px-2 py-px text-xs ${
              connection.sharing === 'on'
                ? 'bg-[#13281c] text-[#7fd6a1]'
                : 'border border-[#5a5a5a] text-[#bcbcbc]'
            }`}
          >
            {connection.sharing === 'on' ? 'On' : 'Paused'}
          </span>
        </div>
        <span className="text-[13px] text-[#aaaaaa]">
          {since} · paid by {connection.clinic_name}
        </span>
      </div>
      {connection.grace_ends_on && (
        <p
          data-testid="clinic-grace"
          className="m-0 rounded-md border border-[#5a4a1f] bg-[#221c0b] px-3 py-2 text-[13px] text-[#f0d48a]"
        >
          {connection.clinic_name} ended its access. Free access ends{' '}
          {shortDay(`${connection.grace_ends_on}T00:00:00Z`)}.
        </p>
      )}
      <dl className="m-0 flex flex-col">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 border-t border-[#262626] py-2.5">
            <dt className="text-[#aaaaaa]">{label}</dt>
            <dd className="m-0 text-right">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="m-0 text-[13px] text-[#aaaaaa]">
        Your phone sends this straight to {connection.endpoint_host}. It doesn’t pass through
        myself.md Cloud. Change or stop it in the Health.md app.
      </p>
      {back && (
        <a
          href={back}
          rel="noopener noreferrer"
          data-testid="clinic-return"
          className="self-start text-[13px] text-[#ededed] underline underline-offset-3 hover:text-white"
        >
          Back to {connection.clinic_name}
        </a>
      )}
    </div>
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
  return (
    <>
      <PageHeader title="Clinics" description="Clinics only see what you agree to." />
      {error ? (
        <p role="alert" className="m-0 text-[#f08484]">
          {error}
        </p>
      ) : !connections ? (
        <p role="status" className="m-0 text-[#aaaaaa]">
          Loading…
        </p>
      ) : connections.length ? (
        <section aria-labelledby="daily-connection" className="flex flex-col gap-2">
          <h2
            id="daily-connection"
            className="m-0 font-mono text-[11px] tracking-[0.06em] text-[#8a8a8a] uppercase"
          >
            Daily connection
          </h2>
          {connections.map((connection) => (
            <DailyConnection
              key={`${connection.connection_id}/${connection.clinic_id}`}
              connection={connection}
              now={source.now}
            />
          ))}
        </section>
      ) : (
        <section
          aria-labelledby="no-clinics"
          data-testid="clinics-empty"
          className="flex flex-col items-center gap-2 rounded-xl border border-border bg-card px-5 py-10 text-center"
        >
          <h2 id="no-clinics" className="m-0 text-[17px] font-semibold">
            No clinics yet
          </h2>
          <p className="m-0 max-w-[460px] text-[#aaaaaa]">
            Got a code from a clinic? Scan it in the Health.md app.
          </p>
        </section>
      )}
    </>
  );
}
