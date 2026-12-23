// The one-time permission before myself.md's own agent works for someone (docs/cloud/agents.md):
// given by the person on the web, for their account only.

/** @typedef {import('./world.js').Person} Person */

const path = '/api/cloud/agent/permission';

/** Agree to what the page shows now. A build from before the permission refuses the path, and
 * asks nobody: if a newer one did, the questions that follow would fail. @param {Person} person */
export async function agree(person) {
  const shown = await person.call(path);
  if (shown.value?.version === undefined) return;
  const { provider, version } = shown.value;
  await person.ok(path, { body: { allow: true, provider, version } });
}
