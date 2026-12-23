// The synthetic people the isolation suite acts as, and how they relate:
//   family A: ana (organizer, the main data owner), ben, kid (14, Japan: managed by ana, no legal
//             consent needed), tot (8, US: uploads and sharing need verified guardian consent)
//   family B: cat (organizer), dan
//   alone:    eve (the attacker, with her own data), fay (EU)
import assert from 'node:assert/strict';
import { healthDay, sortedSet } from './world.js';
import { seedAna } from './shares.js';

/** @typedef {import('./world.js').Person} Person */
/** @typedef {import('./world.js').Connection} Connection */
/** @typedef {Record<'anaHealth'|'anaWhereday'|'anaScreen'|'kidHealth'|'totHealth'|'eveHealth'|'fayHealth', Connection>} Connections */

/** Birth month of someone `age` years old, half a year from their birthday. @param {number} age */
function bornYearsAgo(age) {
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
const japaneseTeen = { role: 'child', birth_month: bornYearsAgo(14), country: 'JP' };
const americanChild = { role: 'child', birth_month: bornYearsAgo(8), country: 'US' };

/** @param {import('./world.js').World} world @param {(name:string, run:() => Promise<void>) => void} test */
export async function createCast(world, test) {
  const people = {
    ana: world.person('ana'),
    ben: world.person('ben'),
    kid: world.person('kid'),
    tot: world.person('tot'),
    cat: world.person('cat'),
    dan: world.person('dan'),
    eve: world.person('eve'),
    fay: world.person('fay', 'DE'),
  };
  const { ana, ben, kid, tot, cat, dan, eve, fay } = people;
  /** @type {Connections} */
  const connections = {
    anaHealth: await ana.connect('health_md'),
    anaWhereday: await ana.connect('whereday'),
    anaScreen: await ana.connect('screentime_md'),
    kidHealth: await kid.connect('health_md'),
    // Before joining, so the server doesn't know an age yet.
    totHealth: await tot.connect('health_md'),
    eveHealth: await eve.connect('health_md'),
    fayHealth: await fay.connect('health_md'),
  };
  for (const person of Object.values(people))
    // oxlint-disable-next-line no-await-in-loop
    await person.ok('/api/cloud/profile', { method: 'PUT', body: { name: person.subject } });
  await seedAna(ana, connections);
  await kid.send(connections.kidHealth, healthDay(kid, '2026-03-15'));
  await eve.send(connections.eveHealth, healthDay(eve, '2026-03-15'));
  await fay.send(connections.fayHealth, healthDay(fay, '2026-03-15'));
  await ana.ok('/api/cloud/family', { body: { name: 'Isolation A' } });
  await cat.ok('/api/cloud/family', { body: { name: 'Isolation B' } });
  await joinFamily(ana, ben, { role: 'member' });
  await joinFamily(ana, kid, japaneseTeen);
  await joinFamily(ana, tot, americanChild);
  await joinFamily(cat, dan, { role: 'member' });

  return {
    world,
    test,
    people,
    connections,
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
      for (const via of /** @type {const} */ (['web', 'assistant', 'mcp']))
        assert.deepEqual(
          // oxlint-disable-next-line no-await-in-loop
          await viewer.sees(handle, via),
          sortedSet(expected),
          `${viewer.name} over ${via}`,
        );
    },
  };
}
/** @typedef {Awaited<ReturnType<typeof createCast>>} Cast */
