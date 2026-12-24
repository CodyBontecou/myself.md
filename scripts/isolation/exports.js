// Exports, EU accounts and account deletion. Runs last of the adults' cases: it deletes eve.
import assert from 'node:assert/strict';
import { assistantsOf } from './assistants.js';
import { healthDay, records } from './world.js';

const intent = { what: { type: 'some', categories: ['sleep'], metric_ids: [] } };

/** The files that name this person, other than the two that hold what the sharing and family pages
 * show (docs/cloud/data-inventory.md). @param {Map<string, string>} files
 * @param {import('./world.js').Person} person */
export const filesNaming = (files, person) =>
  [...files].flatMap(([name, content]) =>
    content.includes(person.subject) &&
    !['account/sharing.json', 'account/family.json'].includes(name)
      ? [name]
      : [],
  );

/** @param {any} job */
export const link = (job) => String(job.parts[0].url);

/** @param {import('./cast.js').Cast} cast */
export function exportCases({ test, world, people, connections }) {
  const { ana, ben, dan, eve } = people;
  test("exports: hold the person's own data, never what others share with them", async () => {
    await ben.send(await ben.connect('health_md'), healthDay(ben, '2026-03-15'));
    const share = await ana.share({
      audience: { type: 'person', person: await ana.handleOf(ben) },
      ...intent,
    });
    assert.equal(share.status, 200, share.text);
    // Nothing is allowed here: any of ana's data in ben's zip is a leak.
    world.allow(ben, ana, []);
    const { status, text, files } = await ben.download(link(await ben.export()));
    assert.equal(status, 200);
    assert.ok(world.canaries(text).some((found) => found.owner === 'ben' && found.tag === 'sleep'));
    assert.deepEqual(
      filesNaming(files, ana),
      [],
      'nor their name outside the sharing and family files',
    );
    await ana.stopAll();
  });

  test('exports: contain no credentials and nothing deleted', async () => {
    const { text } = await ana.download(link(await ana.export()));
    const found = world.canaries(text);
    assert.ok(found.some((item) => item.day === '20260315'));
    assert.ok(!found.some((item) => item.day === '20260410'), 'the deleted day is gone');
    for (const { credential } of Object.values(connections))
      assert.ok(!text.includes(credential) && !text.includes(credential.slice(4)));
  });

  test('exports: a changed download link opens nothing', async () => {
    const [mine, theirs] = (await Promise.all([eve.export(), ana.export()])).map(link);
    const own = new URL(String(mine));
    const other = new URL(String(theirs));
    assert.equal((await eve.download(own.href)).status, 200, 'unchanged, it works');
    /** @param {(url:URL) => void} change */
    const changed = (change) => {
      const url = new URL(own);
      change(url);
      return url.href;
    };
    const swapped = own.pathname.includes('/us/') ? ['/us/', '/eu/'] : ['/eu/', '/us/'];
    const attempts = [
      changed((url) => (url.pathname = other.pathname)),
      changed((url) => (url.pathname = url.pathname.replace('part-1', 'part-2'))),
      changed(
        (url) => (url.pathname = url.pathname.replace(String(swapped[0]), String(swapped[1]))),
      ),
      changed((url) => url.searchParams.set('expires', String(Date.now() + 86_400_000))),
      changed((url) => url.searchParams.delete('sig')),
      changed((url) => url.searchParams.set('sig', '')),
    ];
    for (const answer of await Promise.all(attempts.map((url) => eve.download(url))))
      assert.ok(answer.status >= 400, `a changed link answered ${answer.status}`);
  });

  // Which region an account gets depends on where Cloudflare sees the request, or on the tester.
  if (!world.target.local)
    test("EU: an EU account's data and export are in the EU", async () => {
      await dan.send(await dan.connect('health_md'), healthDay(dan, '2026-03-15'));
      assert.equal((await dan.ok('/api/cloud/apps')).account.region, 'eu');
      const url = link(await dan.export());
      assert.match(url, /\/exports\/eu\//);
      assert.equal((await dan.download(url)).status, 200);
      assert.equal((await ana.ok('/api/cloud/apps')).account.region, 'us');
    });

  test('account deletion: ends every way in, and a new sign-in starts empty', async () => {
    const { accepted } = await eve.invite(ana, intent);
    assert.equal(accepted.status, 200, accepted.text);
    world.allow(ana, eve, ['sleep']);
    const handle = String(await ana.handleOf(eve));
    assert.deepEqual(await ana.sees(handle), ['sleep@20260315']);
    const url = link(await eve.export());
    const oldWeb = await world.target.token(eve.subject, 'web');
    const oldAssistant = await world.target.token(eve.subject, 'assistant');

    await eve.erase();
    world.allow(ana, eve, []);

    const read = await ana.query(handle, records('common'));
    assert.ok(read.status === 404 || read.value.items.length === 0, 'their shares are gone');
    assert.equal(await ana.handleOf(eve), null);
    assert.ok((await eve.download(url)).status >= 400, 'the old export link is dead');
    const upload = await eve.upload(connections.eveHealth, healthDay(eve, '2026-05-05'));
    assert.equal(upload.status, 401, 'the old upload credential is dead');
    for (const token of [oldWeb, oldAssistant])
      for (const path of ['/api/cloud/apps', '/api/cloud/shares', '/api/cloud/access-log']) {
        // oxlint-disable-next-line no-await-in-loop
        const answer = await eve.call(path, { authorization: `Bearer ${token}` });
        assert.deepEqual(world.canaries(answer.text), [], `an old token at ${path}`);
      }
    const listed = await eve.call('/api/cloud/assistants', { authorization: `Bearer ${oldWeb}` });
    assert.ok(!listed.value?.assistants?.length, 'an old token lists no assistants');
    // On the web only, before her assistant signs in again.
    assert.deepEqual(await assistantsOf(eve), [], 'no assistant is connected any more');
    const own = await eve.query(null, records('common'));
    assert.ok(own.status === 404 || own.value.items.length === 0, 'signing in again finds nothing');
    assert.deepEqual((await eve.ok('/api/cloud/shares')).shares, []);
  });
}
