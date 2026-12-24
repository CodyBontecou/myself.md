// The list of a person's connected assistants, and their count of questions (docs/cloud/agents.md).
// The list comes from the sign-in database, so its cases need staging: a local run has none.
import assert from 'node:assert/strict';

/** @typedef {import('./world.js').Person} Person */
/** @typedef {{client_id:string, name:string, last_used:string}} Assistant */

const path = '/api/cloud/assistants';
/** @param {Person} person @returns {Promise<Assistant[]>} */
export const assistantsOf = async (person) => (await person.ok(path)).assistants;
/** @param {Person} person */
const use = (person) => person.ok('/api/cloud/agent/use');
/** The list as the person's own assistant gets it, over HTTPS and MCP. @param {Person} person @returns {Promise<Assistant[][]>} */
const overAssistant = async (person) => {
  const result = await person.tool('myselfmd_list_assistants');
  assert.ok(!result.isError, JSON.stringify(result));
  return [
    (await person.ok(path, { as: 'assistant' })).assistants,
    result.structuredContent.assistants,
  ];
};

/** @param {import('./cast.js').Cast} cast @param {import('./local.js').OAuth} oauth */
export function assistantCases({ test, people }, oauth) {
  const { ben, eve } = people;
  const { clients } = oauth;
  /** Eve signs in to a client again. @param {import('./local.js').OAuthClient} client */
  const connectEve = async (client) => {
    const asked = await oauth.code(eve.subject, client);
    assert.ok(asked.code, asked.why);
    const { status, value } = await oauth.redeem({
      grant_type: 'authorization_code',
      client_id: client.client,
      code: asked.code,
      redirect_uri: client.redirect,
      code_verifier: asked.verifier,
      resource: String(client.resource),
    });
    assert.ok(value?.access_token, `token ${status}`);
  };

  test('assistants: a person sees the ones they allowed, without our own apps', async () => {
    for (const list of await overAssistant(eve)) {
      const ids = new Set(list.map((item) => item.client_id));
      assert.ok(ids.has(clients.assistant.client), 'the assistant eve allowed');
      for (const own of [clients.web, clients.health_md, clients.whereday, clients.screentime_md])
        assert.ok(!ids.has(own.client), own.client);
      const used = list.find((item) => item.client_id === clients.assistant.client)?.last_used;
      const age = Date.now() - Date.parse(String(used));
      assert.ok(Math.abs(age) < 15 * 60_000, `last used in this run: ${used}`);
    }
  });

  test("assistants: nobody sees another person's, or when they used a shared one", async () => {
    await overAssistant(ben);
    const [bens, eves] = await Promise.all([assistantsOf(ben), assistantsOf(eve)]);
    assert.ok(
      bens.some((item) => item.client_id === clients.assistant.client),
      'ben allowed the same client',
    );
    // Times may be stored in whole seconds.
    await new Promise((done) => setTimeout(done, 1500));
    const only = await oauth.register(`Only ${eve.subject}`);
    await connectEve(only);
    await connectEve(clients.assistant);
    const now = await assistantsOf(eve);
    assert.ok(
      now.some((item) => item.client_id === only.client),
      'eve sees her new one',
    );
    /** @param {Assistant[]} list */
    const shared = (list) =>
      list.find((item) => item.client_id === clients.assistant.client)?.last_used ?? '';
    assert.ok(shared(now) > shared(eves), 'eve used the shared one again');
    assert.deepEqual(await assistantsOf(ben), bens, "ben's list is as it was");
    for (const query of [`?subject=${eve.subject}`, `?owner=${eve.subject}`])
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual((await ben.ok(`${path}${query}`)).assistants, bens, query);
  });
}

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function childAssistantCases({ test, world, people, asks }, { kid }) {
  const { ana, ben, eve } = people;
  if (!world.target.local)
    test("assistants: a child sees their own list, and their assistant doesn't", async () => {
      assert.deepEqual(await overAssistant(kid), [[], []]);
      const id = world.target.oauth?.clients.assistant.client;
      assert.ok(
        (await assistantsOf(kid)).some((item) => item.client_id === id),
        'the child, on the web',
      );
    });

  if (!asks) return;
  test('assistants: a question counts only for the person who asked', async () => {
    const others = [ana, eve, kid];
    const before = await Promise.all(others.map(use));
    const { questions_used: asked } = await use(ben);
    await ben.ok('/api/cloud/agent/ask', { body: { question: 'How did I sleep?' } });
    assert.equal((await use(ben)).questions_used, asked + 1);
    assert.deepEqual(await Promise.all(others.map(use)), before);
    assert.equal(before[2].questions_included, 0, 'a child has none');
  });
}
