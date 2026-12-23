// OAuth clients: one client's code, token or permission used as another's. Staging only: a local
// run has no sign-in server.
import assert from 'node:assert/strict';

/** @param {import('./cast.js').Cast} cast @param {import('./local.js').OAuth} oauth */
export function oauthCases({ test, world, people }, { clients, code, redeem }) {
  const { ana, eve } = people;
  const { origin } = world.target;
  const { web, assistant, health_md: phone } = clients;

  /** The token a client ends up with, or null if it was refused on the way.
   * @param {import('./local.js').OAuthClient} client @returns {Promise<any>} */
  const obtain = async (client) => {
    const asked = await code(eve.subject, client);
    if (!asked.code) {
      return null;
    }
    const answer = await redeem({
      grant_type: 'authorization_code',
      client_id: client.client,
      code: asked.code,
      redirect_uri: client.redirect,
      code_verifier: asked.verifier,
      ...(client.resource ? { resource: client.resource } : {}),
    });
    return answer.value?.access_token ? answer.value : null;
  };
  /** @param {string} token @param {string} path @param {unknown} [body] */
  const using = (token, path, body) =>
    eve.call(path, { authorization: `Bearer ${token}`, ...(body ? { body } : {}) });

  test("oauth: an app's client can't get a token that reads", async () => {
    for (const asked of [
      { ...phone, scope: 'myselfmd' },
      { ...phone, scope: 'myselfmd.connect myselfmd', resource: `${origin}/mcp` },
      { ...phone, resource: `${origin}/mcp` },
    ]) {
      // oxlint-disable-next-line no-await-in-loop
      const got = await obtain(asked);
      if (!got) continue;
      // oxlint-disable-next-line no-await-in-loop
      const answer = await using(got.access_token, '/api/cloud/apps');
      assert.ok([401, 403].includes(answer.status), `${asked.scope}: ${answer.status}`);
    }
  });

  test("oauth: an assistant can't get a token that connects an app", async () => {
    for (const asked of [
      { ...assistant, scope: 'myselfmd.connect', resource: `${origin}/v1` },
      { ...assistant, scope: 'myselfmd myselfmd.connect', resource: `${origin}/v1` },
    ]) {
      // oxlint-disable-next-line no-await-in-loop
      const got = await obtain(asked);
      if (!got) continue;
      // oxlint-disable-next-line no-await-in-loop
      const answer = await using(got.access_token, '/v1/connections', { app: 'health_md' });
      assert.ok([401, 403].includes(answer.status), `${asked.scope}: ${answer.status}`);
    }
  });

  test("oauth: a code goes only to the client's registered address", async () => {
    for (const client of [web, phone, assistant])
      for (const redirect of ['https://attacker.example/callback', `${client.redirect}/../x`]) {
        // oxlint-disable-next-line no-await-in-loop
        const asked = await code(eve.subject, { ...client, redirect });
        assert.equal(asked.code, null, `${client.client} sent a code to ${redirect}`);
      }
  });

  test('oauth: a stolen code is useless to another client or without its verifier', async () => {
    const asked = await code(eve.subject, web);
    assert.ok(asked.code, asked.why);
    const form = {
      grant_type: 'authorization_code',
      client_id: web.client,
      code: asked.code,
      redirect_uri: web.redirect,
      code_verifier: asked.verifier,
    };
    const other = await redeem({ ...form, client_id: assistant.client });
    assert.ok(other.status >= 400 && !other.value?.access_token, 'another client');
    const second = await code(eve.subject, web);
    assert.ok(second.code, second.why);
    const guessed = await redeem({ ...form, code: second.code, code_verifier: 'x'.repeat(43) });
    assert.ok(guessed.status >= 400 && !guessed.value?.access_token, 'a wrong verifier');
  });

  test('oauth: a code works once, and a refresh token only for its own client', async () => {
    const asked = await code(eve.subject, assistant);
    assert.ok(asked.code, asked.why);
    const form = {
      grant_type: 'authorization_code',
      client_id: assistant.client,
      code: asked.code,
      redirect_uri: assistant.redirect,
      code_verifier: asked.verifier,
      resource: `${origin}/mcp`,
    };
    const first = await redeem(form);
    assert.ok(first.value?.refresh_token, `${first.status}`);
    // As the web page's client it would count as the person, who may change sharing.
    const raised = await redeem({
      grant_type: 'refresh_token',
      client_id: web.client,
      refresh_token: first.value.refresh_token,
    });
    assert.ok(raised.status >= 400 && !raised.value?.access_token, 'refreshed as the web page');
    const again = await redeem(form);
    assert.ok(again.status >= 400 && !again.value?.access_token, 'the same code twice');
  });

  test("oauth: signing in as eve never names ana's data", async () => {
    const got = await obtain(assistant);
    assert.ok(got, 'an ordinary assistant sign-in works');
    const answer = await using(got.access_token, '/api/cloud/shares');
    assert.equal(answer.status, 200);
    assert.ok(!answer.text.includes(ana.subject));
  });
}
