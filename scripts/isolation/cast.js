// The synthetic people the isolation suite acts as, and how they relate:
//   family A: ana (organizer, the main data owner), ben, kid (14, Japan: managed by ana, no legal
//             consent needed), tot (8, US: uploads and sharing need verified guardian consent);
//             the children only when asked for
//   family B: cat (organizer), dan (EU)
//   alone:    eve (the attacker, with her own data)
import assert from 'node:assert/strict';
import { healthDay, sortedSet } from './world.js';
import { seedAna } from './shares.js';

/** @typedef {import('./world.js').Person} Person */
/** @typedef {import('./world.js').Connection} Connection */
/** @typedef {Record<'anaHealth'|'anaWhereday'|'anaScreen'|'eveHealth', Connection>} Connections */

/** Birth month of someone `age` years old, half a year from their birthday. @param {number} age */
export function bornYearsAgo(age) {
  const now = new Date();
  const born = new Date(Date.UTC(now.getUTCFullYear() - age, now.getUTCMonth() - 6, 1));
  return born.toISOString().slice(0, 7);
}
/** @param {Person} organizer @param {Person} joiner @param {Record<string, unknown>} invite */
export async function joinFamily(organizer, joiner, invite) {
  const made = await organizer.ok('/api/cloud/family/invites', { body: invite });
  const token = String(made.invite.link).split('#')[1];
  return joiner.ok(`/api/cloud/invites/${token}/accept`, {
    body: invite.role === 'child' ? { confirm_role: 'child' } : {},
  });
}
export const japaneseTeen = { role: 'child', birth_month: bornYearsAgo(14), country: 'JP' };
const americanChild = { role: 'child', birth_month: bornYearsAgo(8), country: 'US' };

/** An earlier run that was cut short may have left this account's data. @param {Person} person */
async function startEmpty(person) {
  if (person.local) return;
  const { name } = await person.ok('/api/cloud/profile');
  const { apps } = (await person.ok('/api/cloud/apps')).plan;
  if (name || apps.some((/** @type {any} */ app) => app.connected_at)) await person.erase();
}
/** @param {Person} person */
const nameThem = (person) =>
  person.ok('/api/cloud/profile', { method: 'PUT', body: { name: person.subject } });

/** @param {import('./world.js').World} world @param {(name:string, run:() => Promise<void>) => void} test */
export async function createCast(world, test) {
  const people = {
    ana: world.person('ana'),
    ben: world.person('ben'),
    cat: world.person('cat'),
    dan: world.person('dan', 'DE'),
    eve: world.person('eve'),
  };
  const { ana, ben, cat, dan, eve } = people;
  await Promise.all(Object.values(people).map(startEmpty));
  await Promise.all(Object.values(people).map(nameThem));
  const [anaHealth, anaWhereday, anaScreen, eveHealth] = await Promise.all([
    ana.connect('health_md'),
    ana.connect('whereday'),
    ana.connect('screentime_md'),
    eve.connect('health_md'),
  ]);
  /** @type {Connections} */
  const connections = { anaHealth, anaWhereday, anaScreen, eveHealth };
  await Promise.all([
    seedAna(ana, connections),
    eve.send(eveHealth, healthDay(eve, '2026-03-15')),
    ana.ok('/api/cloud/family', { body: { name: 'Isolation A' } }),
    cat.ok('/api/cloud/family', { body: { name: 'Isolation B' } }),
  ]);
  await Promise.all([
    joinFamily(ana, ben, { role: 'member' }),
    joinFamily(cat, dan, { role: 'member' }),
  ]);

  // A build from before the switch has no such field, and answers questions.
  const { ask_enabled: asks = true } = await ben.ok('/api/cloud/agent/use');

  return {
    world,
    test,
    people,
    connections,
    /** Whether this build has the in-app agent, "Ask your data" and weekly insights; it is off until
     * a later release. */
    asks: Boolean(asks),
    /** `viewer` receives exactly `expected` (`tag@day`) of `owner`, whichever way they read.
     * @param {Person} viewer @param {Person} owner @param {readonly string[]} expected */
    async expectSees(viewer, owner, expected) {
      world.allow(
        viewer,
        owner,
        expected.map((item) => String(item.split('@')[0])),
      );
      const handle = await viewer.handleOf(owner);
      assert.ok(handle, `${viewer.name} knows ${owner.name}`);
      const readers = /** @type {const} */ (['web', 'assistant', 'mcp', 'chatgpt']);
      const seen = await Promise.all(readers.map((via) => viewer.sees(handle, via)));
      for (const [index, via] of readers.entries())
        assert.deepEqual(seen[index], sortedSet(expected), `${viewer.name} over ${via}`);
    },
  };
}
/** @typedef {Awaited<ReturnType<typeof createCast>>} Cast */

/** Ana's children join her family. @param {Cast} cast */
export async function addChildren({ world, people }) {
  const kid = world.person('kid');
  const tot = world.person('tot');
  await Promise.all([kid, tot].map(startEmpty));
  await Promise.all([kid, tot].map(nameThem));
  // Before joining, so the server doesn't know an age yet.
  const [kidHealth, totHealth] = await Promise.all([
    kid.connect('health_md'),
    tot.connect('health_md'),
  ]);
  await kid.send(kidHealth, healthDay(kid, '2026-03-15'));
  await joinFamily(people.ana, kid, japaneseTeen);
  await joinFamily(people.ana, tot, americanChild);
  return { kid, tot, totHealth };
}
/** @typedef {Awaited<ReturnType<typeof addChildren>>} Children */
