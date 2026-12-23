// The one-time permission before myself.md's own agent works for someone (docs/cloud/agents.md):
// given by the person on the web, for their account only.

/** @typedef {import('./world.js').Person} Person */

const path = '/api/cloud/agent/permission';

/** Agree to what the page shows now. A build from before the permission has no such page, and asks
 * nobody. @param {Person} person */
export async function agree(person) {
  const shown = await person.call(path);
  if (shown.status === 404) return;
  const { provider, version } = await person.ok(path);
  await person.ok(path, { body: { allow: true, provider, version } });
}
