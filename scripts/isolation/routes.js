// Every route in docs/cloud/api-routes.md, called by everyone it isn't for. CI keeps that table equal
// to the code (verify:api-routes), so a new route is covered here as soon as it exists.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const table = new URL('../../docs/cloud/api-routes.md', import.meta.url);
const row = /^\|\s*(GET|POST|PUT|DELETE)\s*\|\s*(\/\S+)\s*\|\s*([^|]+?)\s*\|/gm;

/** @returns {{method:string, path:string, caller:string}[]} */
export function routes() {
  return [...readFileSync(table, 'utf8').matchAll(row)].map((match) => ({
    method: String(match[1]),
    // Ids that belong to nobody: a refusal must not depend on finding something.
    path: String(match[2]).replaceAll(/:[a-z_]+/g, 'zzzzzzzz'),
    caller: String(match[3]),
  }));
}

/** How a route may refuse. One with no sign-in of its own may also hide (404), or say that the
 * signature is wrong (400). Any other answer means the caller got past the door.
 * @param {string} caller */
function refusals(caller) {
  if (caller === 'stripe') return [400];
  return ['ops', 'test', 'link'].includes(caller) ? [401, 403, 404] : [401, 403];
}

/** @param {import('./cast.js').Cast} cast */
export function routeCases({ test, world, people, connections }) {
  const { eve } = people;
  const { target } = world;

  test('routes: each one refuses every kind of caller it is not for', async () => {
    const all = routes();
    assert.ok(all.length > 60, `the table has ${all.length} routes`);
    const [web, assistant, signIn] = await Promise.all([
      target.token(eve.subject, 'web'),
      target.token(eve.subject, 'assistant'),
      target.token(eve.subject, 'health_md'),
    ]);
    const nobody = /** @type {const} */ (['no credential', null]);
    const upload = /** @type {const} */ ([
      'an upload credential',
      `Bearer ${connections.eveHealth.credential}`,
    ]);
    const app = /** @type {const} */ (['an app sign-in', `Bearer ${signIn}`]);
    const agent = /** @type {const} */ (['an assistant', `Bearer ${assistant}`]);
    const person = /** @type {const} */ (['the person', `Bearer ${web}`]);
    /** @param {string} caller @param {string} path */
    const strangers = (caller, path) => {
      // Test accounts queue their own insight run here (docs/cloud/agents.md); never in production.
      if (path === '/api/cloud/insights/run') return [nobody, upload, app];
      if (caller === 'app') return [nobody, agent, person];
      if (caller === 'person') return [nobody, upload, app, agent];
      if (['ops', 'stripe', 'link'].includes(caller)) return [nobody, upload, app, agent, person];
      // The local Worker opens these to its own tests.
      if (caller === 'test') return target.local ? [] : [nobody, upload, app, agent, person];
      return [nobody, upload, app];
    };
    /** @type {string[]} */
    const wrong = [];
    for (const { method, path, caller } of all) {
      const keys = strangers(caller, path);
      // oxlint-disable-next-line no-await-in-loop -- one route at a time, all its keys at once
      const answers = await Promise.all(
        keys.map(([, authorization]) =>
          eve.call(path, {
            method,
            authorization,
            ...(method === 'GET' ? {} : { body: {} }),
            // An upload in any other format is refused before anyone looks at the credential.
            ...(path === '/v1/ingest' ? { type: 'application/x-healthmd-agent-data-ingest' } : {}),
          }),
        ),
      );
      for (const [index, answer] of answers.entries())
        if (!refusals(caller).includes(answer.status))
          wrong.push(
            `${method} ${path} (${caller}) to ${keys[index]?.[0]}: ${answer.status} ${answer.text.slice(0, 100)}`,
          );
    }
    assert.deepEqual(wrong, []);
  });
}
