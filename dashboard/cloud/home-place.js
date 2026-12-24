/* Whereday's home place, which "time away from home" counts from (owner, 2026-12-25: the
   most-visited overnight place, which the person can change). Server: GET/PUT/DELETE
   /api/cloud/whereday/home (ingest). */
import { useEffect, useState } from 'react';
import { Confirm, buttonClass } from './dialog.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').WheredayHome} WheredayHome */

/** How the home place was chosen, in words. */
const chosen = {
  picked: 'Picked automatically: the place where you spent the most nights.',
  labelled: 'Marked as Home in Whereday.',
  set: 'Chosen by you.',
};
const automatic = 'automatic';

/** @param {{source:CloudSource}} props */
export function HomePlace({ source }) {
  const [home, setHome] = useState(/** @type {WheredayHome|null} */ (null));
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    // Extra: without the route (or with no Whereday data) the card just has no home line.
    source
      .wheredayHome()
      .then((result) => {
        if (active) setHome(result);
        return undefined;
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [source]);
  if (!home || (!home.place && !home.candidates.length)) return null;
  const { place } = home;
  // The current place is always offered, even when it isn't one of the top nights.
  const options = [
    ...(place && !home.candidates.some((item) => item.id === place.id)
      ? [{ ...place, nights: null }]
      : []),
    ...home.candidates,
  ];
  const current = home.source === 'set' && place ? place.id : automatic;
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex min-w-0 flex-1 flex-col">
          <span>
            <span className="text-[#aaaaaa]">Home place </span>
            {place ? place.name : 'Not picked yet'}
          </span>
          <span className="text-xs text-[#9a9a9a]">
            {place && home.source
              ? chosen[home.source]
              : 'No nights from Whereday yet. Choose a place to count time away from.'}
          </span>
        </span>
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            setChoice(current);
            setOpen(true);
          }}
        >
          Change<span className="sr-only"> home place</span>
        </button>
      </div>
      {notice && (
        <p role="status" className="m-0 text-xs text-[#bcbcbc]">
          {notice}
        </p>
      )}
      {open && (
        <Confirm
          title="Home place"
          description="Time away from home counts every minute of a day you’re not at this place. Changing it counts every past day again from the new place."
          confirmLabel="Save"
          ready={choice !== current}
          onClose={() => setOpen(false)}
          onConfirm={async () => {
            const result =
              choice === automatic
                ? await source.resetWheredayHome()
                : await source.setWheredayHome(choice);
            setHome(result);
            setNotice(
              result.place
                ? `Home place is ${result.place.name}. Time away is counted from there for every day.`
                : 'Home place is automatic. It’s picked once Whereday sends nights.',
            );
          }}
        >
          <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
            <legend className="mb-1.5 p-0 text-[#aaaaaa]">Count time away from</legend>
            <label className="flex min-h-10 items-start gap-2.5 py-1">
              <input
                type="radio"
                name="home"
                className="mt-1 size-4 accent-[#ededed]"
                checked={choice === automatic}
                onChange={() => setChoice(automatic)}
              />
              <span className="flex flex-col">
                <span>Automatic</span>
                <span className="text-xs text-[#9a9a9a]">
                  The place marked Home in Whereday, otherwise the one with the most nights.
                </span>
              </span>
            </label>
            {options.map((item) => (
              <label key={item.id} className="flex min-h-10 items-start gap-2.5 py-1">
                <input
                  type="radio"
                  name="home"
                  className="mt-1 size-4 accent-[#ededed]"
                  checked={choice === item.id}
                  onChange={() => setChoice(item.id)}
                />
                <span className="flex flex-col">
                  <span>{item.name}</span>
                  {item.nights !== null && (
                    <span className="font-mono text-xs text-[#9a9a9a]">
                      {item.nights} {item.nights === 1 ? 'night' : 'nights'} in the last 90 days
                    </span>
                  )}
                </span>
              </label>
            ))}
          </fieldset>
        </Confirm>
      )}
    </div>
  );
}
