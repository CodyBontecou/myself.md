// The MCP tools for a person's family and for hiding someone from their own view, and the count of
// their questions (docs/cloud/sharing-api.md, agents.md). Each answers for the caller alone.
// Runs while ana's and cat's families are whole.
import assert from 'node:assert/strict';
import { refused } from './world.js';

/** @typedef {import('./world.js').Person} Person */

const familyPath = '/api/cloud/family';
const invented = 'A'.repeat(22);
const sleep = { type: 'some', categories: ['sleep'], metric_ids: [] };

/** What the person's assistant gets from a tool that must answer. @param {Person} person @param {string} name @param {Record<string, unknown>} [input] @param {import('./world.js').Outside} [on] */
export async function answered(person, name, input, on) {
  const result = await person.tool(name, input, on);
  assert.ok(!result.isError, `${name}: ${JSON.stringify(result).slice(0, 300)}`);
  return result.structuredContent;
}
/** A tool call that must fail, as an error result or a refused request. @param {Person} person @param {string} name @param {Record<string, unknown>} input @param {import('./world.js').Outside} [on] @returns {Promise<string>} */
export async function fails(person, name, input, on) {
  const result = await person
    .tool(name, input, on)
    .catch((/** @type {unknown} */ error) => ({ isError: true, thrown: String(error) }));
  const text = JSON.stringify(result);
  assert.equal(result.isError, true, `${person.name} ${name}: ${text.slice(0, 300)}`);
  return text;
}
/** @param {Person} viewer the owners in their "Shared with me", over MCP */
const sharedWith = async (viewer) => (await answered(viewer, 'myselfmd_shared_with_me')).owners;

/** What the person's assistant is told of a child's consent. @param {Person} person @param {Person} child */
const consentOf = async (person, child) =>
  (await answered(person, 'myselfmd_get_family')).family.members.find(
    (/** @type {any} */ member) => member.name === child.subject,
  ).guardian_consent;

/** @param {import('./cast.js').Cast} cast @param {import('./cast.js').Children} children */
export function familyToolCases({ test, world, people }, { kid, tot }) {
  const { ana, ben, cat, dan, eve } = people;
  const familyA = [ana, ben, kid, tot];
  const familyB = [cat, dan];

  test("family tools: an adult's assistant sees their own family only, as the page does", async () => {
    const invite = await ana.ok(`${familyPath}/invites`, { body: { role: 'member' } });
    const token = String(invite.invite.link).split('#')[1];
    const id = invite.invite.invite_id;
    for (const { members, strangers } of [
      { members: familyA, strangers: [...familyB, eve] },
      { members: familyB, strangers: [...familyA, eve] },
    ])
      for (const person of members.filter((one) => one !== kid && one !== tot)) {
        // oxlint-disable-next-line no-await-in-loop
        const seen = await answered(person, 'myselfmd_get_family');
        // oxlint-disable-next-line no-await-in-loop
        const page = await person.ok(familyPath);
        assert.deepEqual({ family: seen.family, you: seen.you }, page, person.name);
        const text = JSON.stringify(seen);
        for (const other of members) assert.ok(text.includes(other.subject), other.name);
        for (const other of strangers)
          assert.ok(!text.includes(other.subject), `${person.name} sees ${other.name}`);
        assert.ok(!text.includes(String(token)), 'an open invite is listed without its link');
        assert.equal(text.includes(id), person === ana, `${person.name}: the organizer's invites`);
      }
    assert.equal((await answered(eve, 'myselfmd_get_family')).family, null);
    await ana.ok(`${familyPath}/invites/${id}`, { method: 'DELETE' });
  });

  test("family tools: a child's consent is shown to the guardian's assistant, not a relative's", async () => {
    assert.equal((await consentOf(ana, tot)).required, true);
    for (const child of [kid, tot])
      // oxlint-disable-next-line no-await-in-loop
      assert.equal(await consentOf(ben, child), null, child.name);
  });

  test('family tools: storage used is shown for yourself and your wards, never another adult', async () => {
    for (const { viewer, shown } of [
      { viewer: ana, shown: [ana, kid, tot] },
      { viewer: ben, shown: [ben] },
      { viewer: kid, shown: [kid] },
      { viewer: cat, shown: [cat] },
      { viewer: dan, shown: [dan] },
    ]) {
      // oxlint-disable-next-line no-await-in-loop
      const { members } = (await viewer.ok(familyPath)).family;
      for (const { name, storage_bytes: bytes } of members) {
        const may = shown.some((person) => person.subject === name);
        const why = `${viewer.name} sees ${name}: ${bytes}`;
        if (may) assert.equal(typeof bytes, 'number', why);
        else assert.equal(bytes, null, why);
      }
      const own = members.find((/** @type {any} */ member) => member.you).storage_bytes;
      if (viewer === ana || viewer === kid) assert.ok(own > 0, `${viewer.name} has data`);
    }
  });

  test("family tools: nobody can ask for another person's family", async () => {
    const handle = await ana.handleOf(ben);
    for (const input of [{ owner: handle }, { person: handle }, { family: 'x' }])
      // oxlint-disable-next-line no-await-in-loop
      await fails(cat, 'myselfmd_get_family', input);
    const own = await cat.ok(familyPath);
    for (const query of [`?owner=${handle}`, `?person=${handle}`])
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await cat.ok(`${familyPath}${query}`), own, query);
  });

  for (const child of [kid, tot])
    test(`family tools: a child's assistant learns nothing of the family (${child.name})`, async () => {
      const tool = await child.tool('myselfmd_get_family');
      const chatgpt = await child.tool('myselfmd_get_family', {}, 'chatgpt');
      const route = await child.call(familyPath, { as: 'assistant' });
      for (const [from, text] of [
        ['the tool', JSON.stringify(tool)],
        ['the tool, for ChatGPT', JSON.stringify(chatgpt)],
        ['the route', route.text],
      ])
        for (const member of familyA)
          assert.ok(!String(text).includes(member.subject), `${from} names ${member.name}`);
      assert.equal((await child.ok(familyPath)).family.members.length, 4, 'the child still can');
    });

  test("children: a child's assistant is refused by every sharing and family route", async () => {
    await ana.stopAll();
    const share = await ana.share({ audience: { type: 'family' }, what: sleep });
    assert.equal(share.status, 200, share.text);
    world.allow(kid, ana, ['sleep']);
    const handle = String(await kid.handleOf(ana));
    const invite = await ben.ok('/api/cloud/shares/invites', {
      body: {
        intent: {
          audience: { type: 'invite' },
          what: sleep,
          sensitive: [],
          from: null,
          until: null,
          detail: 'summary',
          bulk_download: false,
        },
      },
    });
    const token = String(invite.invite.link).split('#')[1];
    const view = () => kid.ok('/api/cloud/shared-with-me');
    const before = await view();
    assert.equal(before.owners.length, 1, 'ana shares with the child');
    for (const [method, path, body] of /** @type {Array<[string, string, unknown]>} */ ([
      ['GET', '/profile', undefined],
      ['PUT', '/profile', { name: 'Someone else' }],
      ['GET', '/family', undefined],
      ['POST', '/family/leave', { confirm: 'leave' }],
      ['GET', '/shared-with-me', undefined],
      ['PUT', `/shared-with-me/${handle}/hidden`, { hidden: true }],
      ['GET', '/shares', undefined],
      ['POST', '/shares/stop-all', { confirm: 'stop' }],
      ['GET', '/access-log', undefined],
      ['GET', `/invites/${token}`, undefined],
      ['POST', `/invites/${token}/accept`, {}],
    ])) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = await kid.call(`/api/cloud${path}`, { as: 'assistant', method, body });
      assert.equal(answer.status, 403, `${method} ${path}: ${answer.text.slice(0, 200)}`);
      assert.equal(answer.value.error, 'not_allowed', path);
    }
    await fails(kid, 'myselfmd_set_shared_hidden', { person: handle, hidden: true });
    assert.deepEqual(await view(), before, "the child's own view");
    assert.equal((await kid.ok('/api/cloud/profile')).name, kid.subject);
    await Promise.all([ana.stopAll(), ben.stopAll()]);
    world.allow(kid, ana, []);
  });

  // Nothing else gives ana's assistant a birth month, an IP address or a purchase, so an export
  // can't either. These are read as the assistant, over HTTPS and MCP.
  /** @param {string} id @returns {Promise<string[]>} the download links it gets */
  const linksOf = async (id) => {
    for (let tries = 0; tries < 60; tries += 1) {
      // oxlint-disable-next-line no-await-in-loop -- polling
      const { status } = await ana.ok(`/api/cloud/jobs/${id}`);
      if (status !== 'running') break;
      // oxlint-disable-next-line no-await-in-loop
      await new Promise((done) => setTimeout(done, 500));
    }
    const route = await ana.call(`/api/cloud/jobs/${id}`, { as: 'assistant' });
    const tool = await ana.tool('get_cloud_job', { job_id: id });
    return [route.value, tool.structuredContent].flatMap((job) =>
      (job?.parts ?? []).map((/** @type {{url:string}} */ part) => part.url),
    );
  };
  /** @param {string[]} links */
  const holdNoDetails = async (links) => {
    for (const { status, text } of await Promise.all(links.map((url) => ana.download(url)))) {
      assert.equal(status, 200);
      const found = ['birth_month', 'ip_address', 'provider_account_id'].filter((key) =>
        text.includes(key),
      );
      if (text.includes(ana.purchase('health_md'))) found.push('a purchase reference');
      assert.deepEqual(found, [], "in an assistant's export");
    }
  };
  const start = { method: 'POST' };
  const noDetails = 'exports: an assistant gets no sign-in, purchase or child details';

  test(`${noDetails} (its own)`, async () => {
    for (const begin of [
      () => answered(ana, 'export_cloud_data'),
      () => ana.ok('/api/cloud/export', { ...start, as: 'assistant' }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one export runs at a time
      const links = await linksOf((await begin()).job_id);
      assert.ok(links.length >= 2, 'both ways to read the job give its links');
      // oxlint-disable-next-line no-await-in-loop
      await holdNoDetails(links);
    }
  });

  test(`${noDetails} (one the person started)`, async () => {
    await holdNoDetails(await linksOf((await ana.ok('/api/cloud/export', start)).job_id));
  });

  test(`${noDetails} (asking while the person's runs)`, async () => {
    // The person's may finish first, so a few tries; each answer is checked either way.
    for (let tries = 0; tries < 3; tries += 1) {
      // oxlint-disable-next-line no-await-in-loop -- in this order
      const { job_id: persons } = await ana.ok('/api/cloud/export', start);
      // oxlint-disable-next-line no-await-in-loop
      const asked = await ana.tool('export_cloud_data');
      const given = asked.structuredContent?.job_id;
      assert.notEqual(given, persons, "the assistant is handed the person's running export");
      // oxlint-disable-next-line no-await-in-loop
      for (const id of [persons, ...(given ? [given] : [])]) await holdNoDetails(await linksOf(id));
    }
  });

  test('family tools: an assistant changes nothing about a family', async () => {
    const before = await ana.ok(familyPath);
    const benHandle = await ana.handleOf(ben);
    const child = await ana.handleOf(tot);
    const { version } = await ana.ok(`${familyPath}/consent-notice`);
    for (const [method, path, body] of /** @type {Array<[string, string, unknown]>} */ ([
      ['POST', '/invites', { role: 'member' }],
      ['POST', '/leave', { confirm: 'leave' }],
      ['DELETE', `/members/${benHandle}`, undefined],
      ['POST', '/consents', { child, purpose: 'collection', notice_version: version }],
      ['POST', '/consents/card-check', { child }],
      ['POST', '/consents/withdraw', { child, purpose: 'collection' }],
      ['POST', `/children/${child}/delete`, { selection: { type: 'all' }, confirm: 'delete' }],
    ])) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = await ana.call(`${familyPath}${path}`, { as: 'assistant', method, body });
      assert.equal(answer.status, 403, `${method} ${path}: ${answer.text.slice(0, 200)}`);
      assert.equal(answer.value.error, 'handoff_required', path);
    }
    const started = await eve.call(familyPath, { as: 'assistant', body: { name: 'Started' } });
    assert.equal(started.status, 403, started.text);
    assert.deepEqual(await ana.ok(familyPath), before);
    assert.equal((await eve.ok(familyPath)).family, null);
  });

  test("hiding: it changes the caller's own view, and nothing for anyone else", async () => {
    await ana.stopAll();
    const share = await ana.share({ audience: { type: 'family' }, what: sleep });
    assert.equal(share.status, 200, share.text);
    world.allow(ben, ana, ['sleep']);
    const handle = String(await ben.handleOf(ana));
    const [shares, log, own] = await Promise.all([
      ana.ok('/api/cloud/shares'),
      ana.ok('/api/cloud/access-log'),
      kid.ok('/api/cloud/shared-with-me'),
    ]);
    assert.equal((await sharedWith(ben))[0].hidden, false);
    await answered(ben, 'myselfmd_set_shared_hidden', { person: handle, hidden: true });
    assert.equal((await sharedWith(ben))[0].hidden, true);
    assert.deepEqual(await kid.ok('/api/cloud/shared-with-me'), own, "kid's view of ana");
    assert.deepEqual(await ana.ok('/api/cloud/shares'), shares, "ana's shares");
    assert.deepEqual(await ana.ok('/api/cloud/access-log'), log, 'ana is not told');
    await answered(ben, 'myselfmd_set_shared_hidden', { person: handle, hidden: false });
    assert.equal((await sharedWith(ben))[0].hidden, false);

    // Showing someone again brings nothing back once they stop sharing.
    await ana.stopAll();
    world.allow(ben, ana, []);
    await answered(ben, 'myselfmd_set_shared_hidden', { person: handle, hidden: false });
    assert.deepEqual(await sharedWith(ben), []);
    assert.deepEqual(await ben.sees(handle, 'mcp'), []);
  });

  test("hiding: another viewer's handle answers like an invented one", async () => {
    const tool = 'myselfmd_set_shared_hidden';
    const real = await fails(eve, tool, { person: await ana.handleOf(ben), hidden: true });
    assert.equal(real, await fails(eve, tool, { person: invented, hidden: true }));
    await fails(cat, tool, { person: await ana.handleOf(ben), hidden: true });
    await fails(ben, tool, {
      person: await ben.handleOf(ana),
      hidden: true,
      viewer: await ben.handleOf(kid),
    });
    const other = await ben.call(`/api/cloud/shared-with-me/${await ana.handleOf(kid)}/hidden`, {
      method: 'PUT',
      body: { hidden: true },
    });
    refused(other, "ana's handle for kid, used by ben");
  });

  test("questions used: an assistant sees its own person's count only", async () => {
    const path = '/api/cloud/agent/use';
    for (const person of [ana, ben, kid])
      // oxlint-disable-next-line no-await-in-loop
      assert.deepEqual(await person.ok(path, { as: 'assistant' }), await person.ok(path));
    const query = `?owner=${await ana.handleOf(ben)}`;
    assert.deepEqual(await ana.ok(`${path}${query}`), await ana.ok(path));
  });
}
