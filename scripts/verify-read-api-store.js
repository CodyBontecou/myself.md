// Isolation checks for the Read API against the real CloudStore: ingest's own migrations, upload
// route, indexer, encryption and owner index (worker/cloud/store.js, routes.js, owner-index.js),
// with sharing's readAs and manageShares on top. Node stands in for workerd: SQLite backs the
// Durable Object storage and D1, a Map backs R2, and `cloudflare:workers` is a minimal stub.
// The scripted workerd suite (verify-cloud-app-api.js) covers the HTTP edges; this one covers who
// sees what. Synthetic accounts and fictional values only.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { sorted } from '../core/collections.js';
import {
  connect,
  callerSide,
  env,
  healthDay,
  manifestOf,
  sha,
  storeOf,
  stores,
  upload,
  visits,
  visitsManifest,
  workerModule,
} from './cloud-world.js';

// ---------------------------------------------------------------- reading

/** @param {string} account @param {'person'|'agent'} principal @param {'web'|'mcp'} kind */
const viewer = (account, principal = 'person', kind = 'web') => ({
  account,
  principal,
  client: {
    kind,
    id: `${kind}-client`,
    name: kind === 'mcp' ? 'Synthetic assistant' : 'myself.md',
  },
});
const all = { type: 'all_available' };
/** @param {'common'|'lossless'} detail */
const records = (detail) => ({
  type: 'records',
  metrics: all,
  sources: all,
  dates: all,
  times: all,
  detail_level: detail,
});
/** Every item for one operation, following cursors. @param {string} owner @param {any} who @param {Record<string, unknown>} operation @param {number} pageSize */
async function read(owner, who, operation, pageSize = 1000) {
  /** @type {any[]} */
  const items = [];
  /** @type {string|null} */
  let cursor = null;
  for (let page = 0; page < 1000; page += 1) {
    const { response } = /** @type {any} */ (
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: one store, ordered reads
      await storeOf(owner).readAs(who, {
        owner,
        query: {
          schema: 'healthmd.agent_data_query',
          schema_version: 1,
          operation,
          page: { max_items: pageSize, max_bytes: 1_048_576, cursor },
        },
      })
    );
    items.push(...response.items);
    cursor = response.next_cursor;
    if (cursor === null) return items;
  }
  throw new Error('paging did not end');
}
/** Metric ids readable as `detail` level records. @param {string} owner @param {any} who */
async function metrics(owner, who, detail = /** @type {'common'|'lossless'} */ ('common')) {
  const items = await read(owner, who, records(detail), 2);
  return sorted([...new Set(items.flatMap((i) => i.metric_ids))]);
}
/** @param {string} owner @param {string} actor @param {Record<string, unknown>} action */
const manage = (owner, actor, action) =>
  storeOf(owner).manageShares({ account: actor, principal: 'person' }, { owner, ...action });
/** @param {Record<string, unknown>} change */
const intent = (change) => ({
  audience: { type: 'person', account: 'parent_b' },
  what: { type: 'some', categories: ['sleep'], metricIds: [] },
  sensitive: [],
  from: null,
  until: null,
  detail: 'summary',
  bulkDownload: false,
  ...change,
});

// ---------------------------------------------------------------- 1. a share made before the data

// parent_a shares sleep with parent_b before uploading anything: it shares nothing yet.
await manage('parent_a', 'parent_a', { type: 'save', intent: intent({}) });
let state = /** @type {any} */ (await manage('parent_a', 'parent_a', { type: 'list' }));
assert.equal(state.shares[0].pending, true);
assert.deepEqual(await metrics('parent_a', viewer('parent_b')), []);

const health = await connect('parent_a', 'health_md');
const day = healthDay('2026-03-15');
await upload(health, manifestOf(day, '2026-03-15'), day);
await upload(health, manifestOf(healthDay('2026-03-16'), '2026-03-16'), healthDay('2026-03-16'));
const wd = await connect('parent_a', 'whereday');
await upload(wd, visitsManifest(visits('2026-03-15'), '2026-03-15'), visits('2026-03-15'));

// Ingest told sharing the catalog changed: the share now covers the uploaded sleep records.
state = await manage('parent_a', 'parent_a', { type: 'list' });
assert.equal(state.shares[0].pending, false);
const ownerMetrics = await metrics('parent_a', viewer('parent_a'));
assert.ok(ownerMetrics.includes('healthmd.health_data#/sleep/total_hours'), ownerMetrics.join());
assert.ok(ownerMetrics.includes('healthmd.health_data#/activity/steps'));
assert.ok(ownerMetrics.includes('whereday.visits#visit'));
assert.deepEqual(await metrics('parent_a', viewer('parent_b')), [
  'healthmd.health_data#/sleep/total_hours',
]);
// Values are decrypted from R2 for an allowed record, and nothing in R2 is plaintext.
{
  const items = await read('parent_a', viewer('parent_b'), records('common'));
  assert.equal(items.length, 2);
  assert.ok(items.every((i) => i.inline === true && i.value === 7));
  for (const sealed of env.CLOUD_US.objects.values())
    assert.ok(!Buffer.from(sealed).toString('latin1').includes('total_hours'));
}

// ---------------------------------------------------------------- 2. strangers learn nothing

const empty = callerSide(env.CLOUD_STORES.getByName('empty/parent_a'));
for (const operation of [{ type: 'catalog' }, records('common'), { type: 'artifacts' }]) {
  for (const who of [viewer('stranger_g'), viewer('friend_e'), viewer('not_an_account')]) {
    const query = {
      schema: 'healthmd.agent_data_query',
      schema_version: 1,
      operation,
      page: { max_items: 10, max_bytes: 65_536, cursor: null },
    };
    const seen = /** @type {any} */ (
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: one store, ordered reads
      await storeOf('parent_a').readAs(who, { owner: 'parent_a', query })
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: one store, ordered reads
    const nothing = /** @type {any} */ (await empty.readAs(who, { owner: 'parent_a', query }));
    assert.deepEqual(seen.response, nothing.response, `${who.account} ${operation.type}`);
  }
}
// A record id the viewer may not read reads as absent.
{
  const steps = (await read('parent_a', viewer('parent_a'), records('common'))).find((i) =>
    i.metric_ids.includes('healthmd.health_data#/activity/steps'),
  );
  assert.deepEqual(
    await read('parent_a', viewer('parent_b'), { type: 'record_read', record_id: steps.record_id }),
    [],
  );
  assert.deepEqual(
    await read('parent_a', viewer('stranger_g'), {
      type: 'record_read',
      record_id: steps.record_id,
    }),
    [],
  );
  // The owner can read it whole, in chunks.
  const chunks = await read('parent_a', viewer('parent_a'), {
    type: 'record_read',
    record_id: steps.record_id,
  });
  assert.equal(JSON.parse(Buffer.from(chunks[0].data, 'base64url').toString()), 1234);
}

// ---------------------------------------------------------------- 3. agents, children, credentials

assert.deepEqual(await metrics('parent_a', viewer('parent_b', 'agent', 'mcp')), [
  'healthmd.health_data#/sleep/total_hours',
]);
await manage('parent_a', 'parent_a', {
  type: 'save',
  intent: intent({ audience: { type: 'family', familyId: 'fam1' }, what: { type: 'all' } }),
});
assert.ok(
  (await metrics('parent_a', viewer('child_d'))).includes('healthmd.health_data#/activity/steps'),
);
assert.deepEqual(
  await metrics('parent_a', viewer('child_d', 'agent', 'mcp')),
  [],
  'no assistants for children',
);
assert.ok((await metrics('parent_a', viewer('teen_c', 'agent', 'mcp'))).length > 0);
assert.ok(
  !(await metrics('parent_a', viewer('child_d'))).includes('whereday.visits#visit'),
  'location needs its own switch',
);
await assert.rejects(
  storeOf('parent_a').readAs(
    { ...viewer('parent_a'), principal: 'upload_token' },
    {
      owner: 'parent_a',
      query: {
        schema: 'healthmd.agent_data_query',
        schema_version: 1,
        operation: { type: 'catalog' },
        page: { max_items: 1, max_bytes: 1, cursor: null },
      },
    },
  ),
  (/** @type {any} */ error) => error.status === 403,
);

// Summary location: visits yes; Full detail is still the only way to raw points.
// Choosing None for the family removes that share; only the person share below counts.
await manage('parent_a', 'parent_a', {
  type: 'save',
  intent: intent({
    audience: { type: 'family', familyId: 'fam1' },
    what: { type: 'some', categories: [], metricIds: [] },
  }),
});
await manage('parent_a', 'parent_a', {
  type: 'save',
  intent: intent({
    what: { type: 'some', categories: [], metricIds: [] },
    sensitive: ['location'],
  }),
});
assert.deepEqual(await metrics('parent_a', viewer('parent_b')), [
  'whereday.visits#place',
  'whereday.visits#visit',
]);

// ---------------------------------------------------------------- 4. bulk artifacts

assert.deepEqual(await read('parent_a', viewer('parent_b'), { type: 'artifacts' }), []);
await manage('parent_a', 'parent_a', {
  type: 'save',
  intent: intent({
    what: { type: 'all' },
    sensitive: ['location'],
    detail: 'full',
    bulkDownload: true,
  }),
});
{
  const artifacts = await read('parent_a', viewer('parent_b'), { type: 'artifacts' }, 1);
  assert.equal(artifacts.length, 3);
  const dayArtifact = artifacts.find((a) => a.artifact_id === sha(day));
  assert.ok(dayArtifact);
  const chunks = await read(
    'parent_a',
    viewer('parent_b'),
    { type: 'artifact_read', artifact_id: sha(day) },
    1,
  );
  assert.deepEqual(
    Buffer.concat(chunks.map((c) => Buffer.from(c.data, 'base64url'))),
    Buffer.from(day),
  );
}

// ---------------------------------------------------------------- 5. stop sharing, the log, regions

await manage('parent_a', 'parent_a', { type: 'stop_all' });
for (const who of ['parent_b', 'teen_c', 'child_d'])
  // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: one store, ordered reads
  assert.deepEqual(await read('parent_a', viewer(who), { type: 'catalog' }), [], who);
{
  const log = /** @type {any} */ (await manage('parent_a', 'parent_a', { type: 'access_log' }))
    .entries;
  assert.ok(log.length > 0);
  assert.ok(
    log.every((/** @type {any} */ e) => !['parent_a', 'stranger_g', 'friend_e'].includes(e.viewer)),
  );
  assert.ok(
    log.some(
      (/** @type {any} */ e) => e.principal === 'agent' && e.clientName === 'Synthetic assistant',
    ),
  );
  const ownerStore = storeOf('parent_a');
  // Every column but the time, row id and random share ids, which can contain "1234" by chance.
  const raw = JSON.stringify(
    ownerStore.sql
      .exec(
        'SELECT viewer, principal, client_kind, client_name, operation, categories, first_date, last_date, records, artifacts FROM sharing_access_log',
      )
      .toArray(),
  );
  assert.ok(
    !raw.includes('1234') && !raw.includes('total_hours'),
    'no values or metric ids in the log',
  );
}
// An EU owner's store lives under the EU name and its bytes in the EU bucket only.
{
  const usBefore = env.CLOUD_US.objects.size;
  const euCredential = await connect('friend_e', 'health_md');
  await upload(
    euCredential,
    manifestOf(healthDay('2026-03-17'), '2026-03-17'),
    healthDay('2026-03-17'),
  );
  assert.equal(env.CLOUD_US.objects.size, usBefore);
  assert.equal(env.CLOUD_EU.objects.size, 1);
  assert.ok(stores.has('eu/friend_e') && !stores.has('friend_e'));
  assert.ok((await metrics('friend_e', viewer('friend_e'))).length > 0);
  assert.deepEqual(await metrics('friend_e', viewer('parent_a')), []);
  // A share across regions works; the owner's store answers from the owner's region.
  await manage('friend_e', 'friend_e', {
    type: 'save',
    intent: intent({ audience: { type: 'person', account: 'parent_a' } }),
  });
  assert.deepEqual(await metrics('friend_e', viewer('parent_a')), [
    'healthmd.health_data#/sleep/total_hours',
  ]);
  // A child in another family can't be reached by a share from it.
  await manage('friend_e', 'friend_e', {
    type: 'save',
    intent: intent({ audience: { type: 'person', account: 'child_d' } }),
  });
  assert.deepEqual(await metrics('friend_e', viewer('child_d')), []);
}

// ---------------------------------------------------------------- 6. insights across owners

/** @param {Array<[string, string[]]>} cites */
const insight = (cites) => ({
  insight_id: 'synthetic-insight',
  inputs: cites.map(([owner, ids]) => ({ owner, record_ids: ids })),
});

{
  const { insightVisibleTo } = await workerModule('../worker/cloud/insights.js');
  /** Record ids of one owner's records carrying `metric`. @param {string} owner @param {string} metric */
  const idsOf = async (owner, metric) =>
    (await read(owner, viewer(owner), records('common')))
      .filter((/** @type {any} */ i) => i.metric_ids.includes(metric))
      .map((/** @type {any} */ i) => String(i.record_id));
  const sleepMetric = 'healthmd.health_data#/sleep/total_hours';
  const aSleep = await idsOf('parent_a', sleepMetric);
  const aSteps = await idsOf('parent_a', 'healthmd.health_data#/activity/steps');
  const eSleep = await idsOf('friend_e', sleepMetric);
  assert.ok(aSleep.length > 0 && aSteps.length > 0 && eSleep.length > 0);
  /** @param {ReturnType<typeof viewer>} who @param {Array<[string, string[]]>} cites */
  const sees = (who, cites) => insightVisibleTo(env, who, insight(cites));

  await manage('parent_a', 'parent_a', { type: 'save', intent: intent({}) });
  assert.equal(await sees(viewer('parent_b'), [['parent_a', aSleep]]), true);
  assert.equal(await sees(viewer('parent_b', 'agent', 'mcp'), [['parent_a', aSleep]]), true);
  assert.equal(
    await sees(viewer('parent_b'), [['parent_a', [...aSleep, ...aSteps]]]),
    false,
    'one uncovered citation hides the whole finding',
  );
  assert.equal(await sees(viewer('stranger_g'), [['parent_a', aSleep]]), false);
  assert.equal(
    await sees(viewer('parent_b'), [['parent_a', [...aSleep, 'r_no_such_record']]]),
    false,
    'a citation that no longer exists hides it',
  );
  // Two owners: parent_a sees it (own sleep, and friend_e shares sleep with them); parent_b
  // doesn't (friend_e shares nothing with them).
  const both = /** @type {Array<[string, string[]]>} */ ([
    ['parent_a', aSleep],
    ['friend_e', eSleep],
  ]);
  assert.equal(await sees(viewer('parent_a'), both), true);
  assert.equal(await sees(viewer('parent_b'), both), false);
  // Children: the child sees a family finding; the child's assistant doesn't.
  await manage('parent_a', 'parent_a', {
    type: 'save',
    intent: intent({ audience: { type: 'family', familyId: 'fam1' }, what: { type: 'all' } }),
  });
  assert.equal(await sees(viewer('child_d'), [['parent_a', aSteps]]), true);
  assert.equal(await sees(viewer('child_d', 'agent', 'mcp'), [['parent_a', aSteps]]), false);
  // Stopping sharing hides it at once; the owner still sees their own.
  await manage('parent_a', 'parent_a', { type: 'stop_all' });
  assert.equal(await sees(viewer('parent_b'), [['parent_a', aSleep]]), false);
  assert.equal(await sees(viewer('child_d'), [['parent_a', aSteps]]), false);
  assert.equal(await sees(viewer('parent_a'), [['parent_a', [...aSleep, ...aSteps]]]), true);
  await assert.rejects(
    sees({ ...viewer('parent_a'), principal: /** @type {any} */ ('upload_token') }, [
      ['parent_a', aSleep],
    ]),
    (/** @type {any} */ error) => error.status === 403,
  );
  await assert.rejects(sees(viewer('parent_a'), []), /at least one input/);
}

// ---------------------------------------------------------------- 7. deleting data

// A metric delete redacts the artifacts that also hold other metrics (ingest, storage-api.md).
// What sharing needs from it: survivors keep their ids and values, shares and cursors move on,
// findings citing a deleted record hide, and the same bytes sent again stay deleted.
{
  const { insightVisibleTo } = await workerModule('../worker/cloud/insights.js');
  const stepsMetric = 'healthmd.health_data#/activity/steps';
  const sleepMetric = 'healthmd.health_data#/sleep/total_hours';
  /** @param {string} metric */
  const ownIds = async (metric) =>
    sorted(
      (await read('parent_a', viewer('parent_a'), records('common')))
        .filter((/** @type {any} */ i) => i.metric_ids.includes(metric))
        .map((/** @type {any} */ i) => String(i.record_id)),
    );
  const sleepIds = await ownIds(sleepMetric);
  const stepsIds = await ownIds(stepsMetric);
  assert.ok(sleepIds.length >= 2 && stepsIds.length >= 2);
  await manage('parent_a', 'parent_a', {
    type: 'save',
    intent: intent({ what: { type: 'some', categories: ['sleep', 'activity'], metricIds: [] } }),
  });
  const before = /** @type {any} */ (await manage('parent_a', 'parent_a', { type: 'list' }))
    .shares[0];
  // An open cursor from before the delete.
  const page = /** @type {any} */ (
    await storeOf('parent_a').readAs(viewer('parent_b'), {
      owner: 'parent_a',
      query: {
        schema: 'healthmd.agent_data_query',
        schema_version: 1,
        operation: records('common'),
        page: { max_items: 1, max_bytes: 1_048_576, cursor: null },
      },
    })
  ).response;
  assert.ok(page.next_cursor);
  /** @param {string[]} ids */
  const finding = (ids) =>
    insightVisibleTo(env, viewer('parent_b'), {
      insight_id: 'synthetic-finding',
      inputs: [{ owner: 'parent_a', record_ids: ids }],
    });
  assert.equal(await finding(sleepIds), true);
  assert.equal(await finding(stepsIds), true);

  await storeOf('parent_a').deleteData(
    { type: 'metrics', metricIds: [stepsMetric] },
    'parent_a',
    Date.now(),
  );

  // Survivors keep their ids and values, for the owner and for the person they're shared with.
  assert.deepEqual(await ownIds(sleepMetric), sleepIds);
  assert.deepEqual(await ownIds(stepsMetric), []);
  {
    const shared = await read('parent_a', viewer('parent_b'), records('common'));
    const sleepItems = shared.filter((/** @type {any} */ i) => i.metric_ids.includes(sleepMetric));
    assert.deepEqual(
      sorted(sleepItems.map((/** @type {any} */ i) => String(i.record_id))),
      sleepIds,
    );
    assert.ok(sleepItems.every((/** @type {any} */ i) => i.value === 7));
    assert.ok(!shared.some((/** @type {any} */ i) => i.metric_ids.includes(stepsMetric)));
  }
  // The share was re-materialized without the deleted metric: a new revision, same share.
  const after = /** @type {any} */ (await manage('parent_a', 'parent_a', { type: 'list' }))
    .shares[0];
  assert.equal(after.shareId, before.shareId);
  assert.ok(after.revision > before.revision, `${before.revision} → ${after.revision}`);
  // The old cursor is refused rather than continuing over changed data.
  await assert.rejects(
    storeOf('parent_a').readAs(viewer('parent_b'), {
      owner: 'parent_a',
      query: {
        schema: 'healthmd.agent_data_query',
        schema_version: 1,
        operation: records('common'),
        page: { max_items: 1, max_bytes: 1_048_576, cursor: page.next_cursor },
      },
    }),
    (/** @type {any} */ error) => error.status === 400,
  );
  // Findings: citing survivors stays visible; citing a deleted record hides it, mixed or not.
  assert.equal(await finding(sleepIds), true);
  assert.equal(await finding(stepsIds), false);
  assert.equal(await finding([...sleepIds, String(stepsIds[0])]), false);
  // Sending the same day again is accepted but stays deleted.
  await upload(health, manifestOf(day, '2026-03-15'), day);
  assert.deepEqual(await ownIds(stepsMetric), []);
  assert.deepEqual(await ownIds(sleepMetric), sleepIds);
  await manage('parent_a', 'parent_a', { type: 'stop_all' });
}

console.log(
  'read api on the real CloudStore: uploads, shares, strangers, agents, children, bulk, log, regions, insights and deletes passed',
);
