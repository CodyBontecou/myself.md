// No record of an EU account reaches a model of ours (owner decision, 23 December 2026: Claude
// can't be kept in the EU). Someone in the EU gets no answers and no insights, and an EU relative's
// data is left out of everyone else's, while reads that use no model keep working. What is read
// shows in the owner's access log; the text sent to the model can't be seen from here. Runs while
// ben is in ana's family and both have eight weeks of sleep (`insightPeople`).
import assert from 'node:assert/strict';
import { agentReads, ask, labelsOf, wordsOf } from './ask.js';
import { assistantsOf } from './assistants.js';
import { joinFamily } from './cast.js';
import { about, eightWeeks, list, runFor, scheduledReads } from './insights.js';
import { healthDay } from './world.js';

const sleep = {
  audience: { type: 'family' },
  what: { type: 'some', categories: ['sleep'], metric_ids: [] },
};
/** Dan's nights are the only ones of 11 h or more. */
const dansNight = /\b1[12] ?h(?:ours?)?\b/;

/** @param {import('./cast.js').Cast} cast */
export function euModelCases({ test, world, people, asks, expectSees }) {
  const { ana, ben, dan } = people;

  test('eu model: an EU adult shares with a US family, and reads without a model work', async () => {
    // An earlier case made dan a child.
    await dan.erase();
    // Connecting first: a local Worker takes the test country only there.
    const health = await dan.connect('health_md');
    await dan.ok('/api/cloud/profile', { method: 'PUT', body: { name: dan.subject } });
    assert.equal((await dan.ok('/api/cloud/apps')).account.region, 'eu', 'dan is in the EU');
    await joinFamily(ana, dan, { role: 'member' });
    await Promise.all([eightWeeks(dan, health), dan.send(health, healthDay(dan, '2026-03-15'))]);
    for (const person of [ana, dan]) {
      // oxlint-disable-next-line no-await-in-loop
      const shared = await person.share(sleep);
      assert.equal(shared.status, 200, shared.text);
    }
    // On the web, for an assistant and over MCP.
    await expectSees(ben, dan, ['sleep@20260315']);
    for (const via of /** @type {const} */ (['web', 'assistant', 'mcp']))
      // oxlint-disable-next-line no-await-in-loop
      assert.ok((await dan.sees(null, via)).length > 0, `dan's own data over ${via}`);
    if (!world.target.local) {
      const id = world.target.oauth?.clients.assistant.client;
      const listed = (await dan.tool('myselfmd_list_assistants')).structuredContent.assistants;
      for (const items of [await assistantsOf(dan), listed])
        assert.ok(
          items.some((/** @type {any} */ item) => item.client_id === id),
          'dan still sees the assistant they connected',
        );
    }
  });

  // With the in-app agent off, no-model.js covers everyone, dan included.
  if (asks) agentCases();
  // Whatever happened above, the insight cases after this start without dan.
  test('eu model: the EU relative leaves', async () => {
    await dan.erase();
    world.allow(ben, dan, []);
    await ana.stopAll();
  });

  function agentCases() {
    test('eu model: someone in the EU gets no answer, and nothing is read for one', async () => {
      const use = await dan.ok('/api/cloud/agent/use');
      assert.equal(use.provider ?? null, null, 'no company is named');
      const path = '/api/cloud/agent/permission';
      const { provider, version } = await dan.ok(path);
      const agreed = await dan.call(path, { body: { allow: true, provider, version } });
      assert.equal(agreed.status, 403, `agreeing opens nothing: ${agreed.text}`);
      const answer = await dan.call('/api/cloud/agent/ask', {
        body: {
          question: `Compare my sleep with ${ana.subject}'s sleep, over the last 28 nights.`,
        },
      });
      assert.equal(answer.status, 403, answer.text.slice(0, 200));
      assert.deepEqual(await agentReads(dan, dan), [], "dan's own data");
      assert.deepEqual(await agentReads(ana, dan), [], "ana's data");
    });

    test('eu model: weekly runs leave EU people and their data out', async () => {
      const before = (await scheduledReads(ana, ben)).length;
      await dan.call('/api/cloud/insights/run', { method: 'POST' });
      // Ben's run starts later and finishes, so dan's had its chance.
      const insights = await runFor(ben, { quiet: true });
      await new Promise((done) => setTimeout(done, world.target.local ? 1000 : 10_000));
      assert.ok((await scheduledReads(ana, ben)).length > before, "ana's data was read for ben");
      assert.deepEqual(
        await scheduledReads(dan, ben),
        [],
        "dan's data was read for ben's insights",
      );
      assert.deepEqual(about(insights, dan), [], 'a finding about dan');
      assert.ok(!dansNight.test(JSON.stringify(insights)), "dan's numbers");
      assert.deepEqual(await list(dan), [], "dan's own insights");
      for (const owner of [ana, dan])
        // oxlint-disable-next-line no-await-in-loop
        assert.deepEqual(await scheduledReads(owner, dan), [], `${owner.name}'s data, for dan`);
    });

    test("eu model: an EU relative's data is in no answer, a US relative's is", async () => {
      const before = (await agentReads(ana, ben)).length;
      const answer = await ask(
        ben,
        `Compare my sleep with ${ana.subject}'s sleep and ${dan.subject}'s sleep, over the last 28 nights.`,
      );
      const labels = labelsOf(answer);
      assert.ok(
        labels.some((label) => label.startsWith(ana.subject)),
        `ana's nights are in it: ${JSON.stringify(labels)}`,
      );
      assert.ok((await agentReads(ana, ben)).length > before, 'and were read for it');
      assert.ok(!labels.some((label) => label.includes(dan.subject)), "dan's are cited");
      assert.ok(!dansNight.test(wordsOf(answer)), "dan's numbers are in the answer");
      assert.deepEqual(await agentReads(dan, ben), [], "dan's data was read for the answer");
    });

    test("eu model: asking only about an EU relative doesn't open their data", async () => {
      const answer = await ask(ben, `How was ${dan.subject}'s sleep in the last 28 nights?`);
      assert.ok(!labelsOf(answer).some((label) => label.includes(dan.subject)), 'no citation');
      assert.ok(!dansNight.test(wordsOf(answer)), 'no numbers');
      assert.deepEqual(await agentReads(dan, ben), [], "dan's data was read for the answer");
    });
  }
}
