// The sharing routes (worker/cloud/sharing-routes.js, docs/cloud/sharing-api.md) on the real
// CloudStore: names and handles, contacts, shares, invites, shared with me, reads, daily series
// and the access log, for people and agents. No response may carry an account id, and nothing
// may tell a caller whether an account they don't know exists. Synthetic data only.
import assert from 'node:assert/strict';
import { sorted } from '../core/collections.js';
import {
  connect,
  env,
  healthDay,
  manifestOf,
  people,
  storeOf,
  upload,
  directoryDb,
  workerModule,
} from './cloud-world.js';

const { cloudSharingRequest } = await workerModule('../worker/cloud/sharing-routes.js');
const accountIds = Object.keys(people);
/** @type {string[]} */
const leaks = [];

/**
 * Call a route as an account. `client` is the OAuth client: the dashboard acts for the person,
 * anything else is an agent.
 * @param {string} account @param {string} method @param {string} path @param {unknown} [body]
 * @param {string} [client]
 */
async function call(account, method, path, body, client = 'myselfmd-dashboard') {
  const response = await cloudSharingRequest(
    new Request(`https://cloud.test${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
    }),
    env,
    { subject: `subject-${account}`, client, country: 'US' },
  );
  assert.ok(response, `${method} ${path} is routed`);
  const text = await response.text();
  for (const id of accountIds)
    if (text.includes(`"${id}"`)) leaks.push(`${method} ${path} as ${account}: ${id}`);
  return { status: response.status, body: /** @type {any} */ (text ? JSON.parse(text) : null) };
}
const agent = 'claude-ai';
const sleep = 'healthmd.health_data#/sleep/total_hours';
const steps = 'healthmd.health_data#/activity/steps';
/** @param {Record<string, unknown>} change */
const intent = (change) => ({
  what: { type: 'some', categories: ['sleep'], metric_ids: [] },
  sensitive: [],
  from: null,
  until: null,
  detail: 'summary',
  bulk_download: false,
  ...change,
});

// ---------------------------------------------------------------- names

assert.deepEqual((await call('parent_a', 'GET', '/api/cloud/profile')).body, { name: null });
for (const [account, name] of /** @type {Array<[string, string]>} */ ([
  ['parent_a', 'Jordan'],
  ['parent_b', 'Riley'],
  ['teen_c', 'Sam'],
  ['friend_e', 'Casey'],
  ['stranger_g', 'Morgan'],
]))
  // oxlint-disable-next-line eslint/no-await-in-loop -- shared D1, ordered setup
  assert.equal((await call(account, 'PUT', '/api/cloud/profile', { name })).status, 200);
assert.equal((await call('parent_a', 'PUT', '/api/cloud/profile', { name: '' })).status, 400);
assert.equal(
  (await call('parent_a', 'PUT', '/api/cloud/profile', { name: 'Bot' }, agent)).body.error,
  'handoff_required',
);
assert.equal((await call('parent_a', 'GET', '/api/cloud/profile')).body.name, 'Jordan');

// Data to share: two fictional days.
const credential = await connect('parent_a', 'health_md');
for (const date of ['2026-03-15', '2026-03-16'])
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered uploads to one store
  await upload(credential, manifestOf(healthDay(date), date), healthDay(date));

// ---------------------------------------------------------------- contacts and handles

const contacts = (await call('parent_a', 'GET', '/api/cloud/contacts')).body.people;
assert.deepEqual(
  contacts.map((/** @type {any} */ p) => [p.name, p.initial, p.family, p.sharing]),
  [
    ['Riley', 'R', true, 'none'],
    ['Sam', 'S', true, 'none'],
    [null, null, true, 'none'],
  ],
  'family only: the stranger and the other family are not contacts',
);
/** @param {string} viewer @param {string|null} name */
const handleOf = async (viewer, name) =>
  (await call(viewer, 'GET', '/api/cloud/contacts')).body.people.find(
    (/** @type {any} */ p) => p.name === name,
  )?.id;
const rileyForJordan = await handleOf('parent_a', 'Riley');
const rileyForSam = await handleOf('teen_c', 'Riley');
assert.ok(
  rileyForJordan && rileyForSam && rileyForJordan !== rileyForSam,
  'handles are per viewer',
);

// ---------------------------------------------------------------- shares

let shares = await call('parent_a', 'PUT', '/api/cloud/shares', {
  intent: { ...intent({}), audience: { type: 'person', person: rileyForJordan } },
});
assert.equal(shares.status, 200, JSON.stringify(shares.body));
assert.equal(shares.body.shares[0].audience.person.name, 'Riley');
assert.equal(shares.body.shares[0].grid.sleep, 'all');
assert.deepEqual(shares.body.shares[0].intent, intent({}));
assert.ok(shares.body.categories.some((/** @type {any} */ c) => c.id === 'places'));
// Someone the owner has no relationship with can't be chosen, by handle or by guess.
for (const person of [rileyForSam, 'x'.repeat(22), 'parent_b']) {
  const body = { intent: { ...intent({}), audience: { type: 'person', person } } };
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered checks
  const response = await call('parent_a', 'PUT', '/api/cloud/shares', body);
  assert.equal(response.status, 400);
}
// Agents read the owner's sharing and are handed off for anything that shares more (stopping and
// narrowing: "an assistant narrows" below).
assert.equal(
  (await call('parent_a', 'GET', '/api/cloud/shares', undefined, agent)).body.shares.length,
  1,
);
for (const [method, path, body] of [
  ['PUT', '/api/cloud/shares', { intent: { ...intent({}), audience: { type: 'family' } } }],
  ['POST', '/api/cloud/shares/invites', { intent: intent({}) }],
]) {
  // oxlint-disable-next-line eslint/no-await-in-loop -- ordered checks
  const refused = await call(
    'parent_a',
    /** @type {string} */ (method),
    /** @type {string} */ (path),
    body,
    agent,
  );
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, 'handoff_required');
  assert.equal(refused.body.manage_url, 'https://cloud.test/dashboard/sharing');
}
// Family share; effective view names each person.
shares = await call('parent_a', 'PUT', '/api/cloud/shares', {
  intent: {
    ...intent({ what: { type: 'some', categories: ['activity'], metric_ids: [] } }),
    audience: { type: 'family' },
  },
});
assert.equal(shares.body.shares.length, 2);
const riley = shares.body.effective.find((/** @type {any} */ e) => e.person.name === 'Riley');
assert.equal(riley.categories.sleep, 'all');
assert.equal(riley.categories.activity, 'all');
// The store fills in the owner's family; the page shows it with its size, read in the same batch.
const familyShare = shares.body.shares.find((/** @type {any} */ s) => s.audience.type === 'family');
assert.equal(typeof familyShare.audience.family.id, 'string');
assert.ok(familyShare.audience.family.size > 1);
// No family, no family share.
const familyless = await call('stranger_g', 'PUT', '/api/cloud/shares', {
  intent: { ...intent({}), audience: { type: 'family' } },
});
assert.equal(familyless.status, 400);
assert.equal(familyless.body.message, 'Not in a family yet.');

// ---------------------------------------------------------------- invites

const invited = await call('parent_a', 'POST', '/api/cloud/shares/invites', { intent: intent({}) });
assert.equal(invited.status, 200, JSON.stringify(invited.body));
const token = String(invited.body.invite.link).split('#')[1];
assert.ok(invited.body.invite.link.startsWith('https://cloud.test/dashboard/invite#'));
assert.equal(invited.body.invites[0].status, 'open');
// The stranger sees who invites them and what they'd see, then accepts.
const preview = await call('stranger_g', 'GET', `/api/cloud/invites/${token}`);
assert.equal(preview.body.from.name, 'Jordan');
assert.equal(preview.body.categories.sleep, 'all');
assert.equal((await call('stranger_g', 'POST', `/api/cloud/invites/${token}/accept`)).status, 200);
assert.equal(
  (await call('stranger_g', 'POST', `/api/cloud/invites/${token}/accept`)).status,
  404,
  'single use',
);
assert.equal((await call('stranger_g', 'GET', `/api/cloud/invites/${'A'.repeat(43)}`)).status, 404);
{
  const after = (await call('parent_a', 'GET', '/api/cloud/shares')).body;
  assert.equal(after.invites[0].status, 'accepted');
  assert.ok(after.invites[0].created && !('link' in after.invites[0]), 'link only at creation');
  const family = after.shares.find((/** @type {any} */ s) => s.audience.type === 'family');
  assert.equal(family.audience.family.size, 4);
  const relations = (await call('parent_a', 'GET', '/api/cloud/contacts')).body.people;
  assert.deepEqual(
    relations.map((/** @type {any} */ p) => [p.name, p.sharing]),
    [
      ['Morgan', 'you_share'],
      ['Riley', 'you_share'],
      ['Sam', 'none'],
      [null, 'none'],
    ],
  );
  const back = (await call('stranger_g', 'GET', '/api/cloud/contacts')).body.people;
  assert.deepEqual(
    back.map((/** @type {any} */ p) => [p.name, p.family, p.sharing]),
    [['Jordan', false, 'shares_with_you']],
  );
}
// A child outside the inviter's family can't accept; the inviter learns only "not accepted".
const casey = await call('friend_e', 'POST', '/api/cloud/shares/invites', { intent: intent({}) });
const caseyToken = String(casey.body.invite.link).split('#')[1];
const childAccept = await call('child_d', 'POST', `/api/cloud/invites/${caseyToken}/accept`);
assert.equal(childAccept.status, 403);
assert.equal(childAccept.body.error, 'not_allowed');
const caseyInvites = (await call('friend_e', 'GET', '/api/cloud/shares')).body;
assert.equal(caseyInvites.invites[0].status, 'not_accepted');
assert.equal(caseyInvites.shares.length, 0);
// The owner can't accept their own invite.
const own = await call('parent_a', 'POST', '/api/cloud/shares/invites', { intent: intent({}) });
assert.equal(
  (
    await call(
      'parent_a',
      'POST',
      `/api/cloud/invites/${String(own.body.invite.link).split('#')[1]}/accept`,
    )
  ).status,
  403,
);

// ---------------------------------------------------------------- shared with me and reads

const sharedWithRiley = (await call('parent_b', 'GET', '/api/cloud/shared-with-me')).body.owners;
assert.equal(sharedWithRiley.length, 1);
assert.equal(sharedWithRiley[0].person.name, 'Jordan');
assert.deepEqual(sharedWithRiley[0].via, ['family', 'person']);
assert.equal(sharedWithRiley[0].categories.sleep, 'all');
const jordanForRiley = sharedWithRiley[0].person.id;
assert.equal(
  (
    await call('parent_b', 'PUT', `/api/cloud/shared-with-me/${jordanForRiley}/hidden`, {
      hidden: true,
    })
  ).status,
  200,
);
assert.equal(
  (await call('parent_b', 'GET', '/api/cloud/shared-with-me')).body.owners[0].hidden,
  true,
);
assert.equal((await call('friend_e', 'GET', '/api/cloud/shared-with-me')).body.owners.length, 0);
const strangerSees = (await call('stranger_g', 'GET', '/api/cloud/shared-with-me')).body.owners;
assert.equal(strangerSees[0].person.name, 'Jordan');

/** @param {string} viewer @param {string|null} owner */
const readRecords = async (viewer, owner, client = 'myselfmd-dashboard') =>
  call(
    viewer,
    'POST',
    '/api/cloud/read',
    {
      owner,
      query: {
        schema: 'healthmd.agent_data_query',
        schema_version: 1,
        operation: {
          type: 'records',
          metrics: { type: 'all_available' },
          sources: { type: 'all_available' },
          dates: { type: 'all_available' },
          times: { type: 'all_available' },
          detail_level: 'common',
        },
        page: { max_items: 100, max_bytes: 1_048_576, cursor: null },
      },
    },
    client,
  );
const rileyReads = await readRecords('parent_b', jordanForRiley);
assert.deepEqual(
  sorted([...new Set(rileyReads.body.items.flatMap((/** @type {any} */ i) => i.metric_ids))]),
  sorted([steps, sleep]),
  'sleep from the person share, activity from the family share',
);
assert.equal((await readRecords('parent_b', 'x'.repeat(22))).status, 404);
assert.equal((await readRecords('friend_e', jordanForRiley)).status, 404, 'handles are per viewer');
const ownCount = (await readRecords('parent_a', null)).body.items.length;
assert.ok(ownCount >= rileyReads.body.items.length);

// Daily series: missing days are absent, never zero; unshared metrics read as no data.
{
  const query = `metric=${encodeURIComponent(sleep)}&start=2026-03-14&end=2026-03-17&owner=${jordanForRiley}&owner=${'y'.repeat(22)}`;
  const { body } = await call('parent_b', 'GET', `/api/cloud/series?${query}`);
  assert.deepEqual(body.series[0].days, [
    { date: '2026-03-15', value: 7 },
    { date: '2026-03-16', value: 7 },
  ]);
  assert.deepEqual(body.series[1].days, []);
  assert.equal(body.unit, 'h');
  const hidden = await call(
    'stranger_g',
    'GET',
    `/api/cloud/series?metric=${encodeURIComponent(steps)}&start=2026-03-14&end=2026-03-17&owner=${strangerSees[0].person.id}`,
  );
  assert.deepEqual(hidden.body.series[0].days, [], 'steps were not shared with the stranger');
  assert.equal(hidden.body.unit, 'count', 'from the metric id: the same with nothing to read');
  const unknown = await call(
    'parent_a',
    'GET',
    '/api/cloud/series?metric=constructor&start=2026-03-14&end=2026-03-17',
  );
  assert.equal(unknown.body.unit, null);
  const mine = await call(
    'parent_a',
    'GET',
    `/api/cloud/series?metric=${encodeURIComponent(steps)}&start=2026-03-01&end=2026-03-31`,
  );
  assert.deepEqual(
    mine.body.series[0].days.map((/** @type {any} */ d) => d.date),
    ['2026-03-15', '2026-03-16'],
  );
  assert.equal(
    (await call('parent_a', 'GET', `/api/cloud/series?metric=x&start=2026-03-02&end=2026-03-01`))
      .status,
    400,
  );
  const tooMany = Array.from({ length: 7 }, (_, i) => `owner=${String(i).repeat(22)}`).join('&');
  assert.equal(
    (
      await call(
        'parent_a',
        'GET',
        `/api/cloud/series?metric=x&start=2026-03-01&end=2026-03-02&${tooMany}`,
      )
    ).status,
    400,
  );
}

// ---------------------------------------------------------------- access log

await readRecords('parent_b', jordanForRiley, agent);
{
  const log = (await call('parent_a', 'GET', '/api/cloud/access-log')).body;
  assert.ok(log.entries.length >= 3);
  assert.ok(
    log.entries.every((/** @type {any} */ e) => ['Riley', 'Morgan'].includes(e.viewer.name)),
  );
  const assistants = (await call('parent_a', 'GET', '/api/cloud/access-log?assistants_only=1')).body
    .entries;
  assert.equal(assistants.length, 1);
  assert.equal(assistants[0].client.name, agent);
  const rileyHandle = log.entries.find((/** @type {any} */ e) => e.viewer.name === 'Riley').viewer
    .id;
  const filtered = (
    await call('parent_a', 'GET', `/api/cloud/access-log?viewer=${rileyHandle}&limit=1`)
  ).body;
  assert.equal(filtered.entries.length, 1);
  assert.ok(filtered.next_before);
  assert.equal(
    (await call('parent_a', 'GET', '/api/cloud/access-log', undefined, agent)).status,
    200,
  );
  assert.equal(
    (await call('parent_b', 'GET', '/api/cloud/access-log')).body.entries.length,
    0,
    'own log only',
  );
}

// ---------------------------------------------------------------- MCP (same routes, as an agent)

{
  const { registerCloudSharingTools } = await workerModule('../worker/cloud/sharing-mcp.js');
  /** Tools registered for one account and OAuth client. @param {string} account @param {string|null} client */
  const toolsFor = (account, client) => {
    /** @type {Map<string, {schema:any, run:(input:any)=>Promise<any>}>} */
    const tools = new Map();
    registerCloudSharingTools(
      env,
      {
        registerTool: (
          /** @type {string} */ name,
          /** @type {any} */ spec,
          /** @type {any} */ run,
        ) => tools.set(name, { schema: spec.inputSchema, run }),
      },
      `subject-${account}`,
      client,
    );
    /** @param {string} name @param {unknown} input */
    return async (name, input = {}) => {
      const tool = tools.get(name);
      assert.ok(tool, name);
      const result = await tool.run(tool.schema.parse(input));
      for (const id of accountIds)
        if (result.content[0].text.includes(`"${id}"`))
          leaks.push(`MCP ${name} as ${account}: ${id}`);
      return result;
    };
  };
  const rileyAgent = toolsFor('parent_b', agent);
  const shared = (await rileyAgent('myselfmd_shared_with_me')).structuredContent.owners;
  const jordan = shared.find((/** @type {any} */ o) => o.person.name === 'Jordan');
  assert.deepEqual(
    jordan,
    (await call('parent_b', 'GET', '/api/cloud/shared-with-me')).body.owners.find(
      (/** @type {any} */ o) => o.person.name === 'Jordan',
    ),
    'MCP and the web page see the same',
  );
  const before = (await call('parent_a', 'GET', '/api/cloud/access-log?assistants_only=1')).body
    .entries.length;
  const read = await rileyAgent('myselfmd_read_shared_data', {
    person: jordan.person.id,
    query: {
      schema: 'healthmd.agent_data_query',
      schema_version: 1,
      operation: {
        type: 'records',
        metrics: { type: 'all_available' },
        sources: { type: 'all_available' },
        dates: { type: 'all_available' },
        times: { type: 'all_available' },
        detail_level: 'common',
      },
      page: { max_items: 100, max_bytes: 1_048_576, cursor: null },
    },
  });
  assert.equal(read.isError, undefined);
  assert.deepEqual(
    read.structuredContent.items.map((/** @type {any} */ i) => i.record_id),
    rileyReads.body.items.map((/** @type {any} */ i) => i.record_id),
    'an agent reads exactly what its person may',
  );
  const after = (await call('parent_a', 'GET', '/api/cloud/access-log?assistants_only=1')).body
    .entries;
  assert.equal(after.length, before + 1, 'the MCP read is in the owner’s log');
  assert.equal(after[0].client.name, agent);
  // The short form an assistant writes from the tool's own description, page by page.
  const brief = async (/** @type {unknown} */ query, /** @type {string|undefined} */ person) =>
    (await rileyAgent('myselfmd_read_shared_data', { ...(person ? { person } : {}), query }))
      .structuredContent;
  const catalog = await brief({ operation: { type: 'catalog' } }, jordan.person.id);
  const metricIds = [
    ...new Set(catalog.items.map((/** @type {any} */ item) => String(item.metric_id))),
  ];
  assert.ok(metricIds.length > 0);
  const operation = {
    type: 'records',
    metrics: { type: 'explicit', metric_ids: metricIds },
    dates: { type: 'exact', start_date: '2000-01-01', end_date: '2100-01-01' },
  };
  /** @type {string[]} */
  const paged = [];
  /** @type {string|null} */
  let cursor = null;
  do {
    // oxlint-disable-next-line eslint/no-await-in-loop -- each page needs the previous cursor
    const page = await brief({ operation, page: { max_items: 1, cursor } }, jordan.person.id);
    assert.equal(page.items.length, 1);
    paged.push(page.items[0].record_id);
    cursor = page.next_cursor;
  } while (cursor);
  const dated = rileyReads.body.items.filter((/** @type {any} */ i) => i.owner_date !== null);
  assert.deepEqual(
    paged,
    dated.map((/** @type {any} */ i) => i.record_id),
  );
  const [first] = paged;
  const chunk = await brief(
    { operation: { type: 'record_read', record_id: first } },
    jordan.person.id,
  );
  assert.equal(chunk.items[0].type, 'record_chunk');
  // A misspelled filter is refused, not dropped: it would read more than was meant.
  await assert.rejects(brief({ operation: { type: 'records', date: '2026-03-15' } }, undefined));
  await assert.rejects(brief({ operation: { type: 'catalog' }, owner: 'parent_a' }, undefined));

  // Contacts and the log's assistants-only filter, as the pages show them.
  assert.deepEqual(
    (await rileyAgent('myselfmd_list_contacts')).structuredContent,
    (await call('parent_b', 'GET', '/api/cloud/contacts')).body,
  );
  assert.deepEqual(
    (await toolsFor('child_d', agent)('myselfmd_list_contacts')).structuredContent,
    { people: [] },
    'nothing for the assistant of a child under the age',
  );
  assert.deepEqual(
    (await toolsFor('parent_a', agent)('myselfmd_access_log', { assistants_only: true }))
      .structuredContent,
    (await call('parent_a', 'GET', '/api/cloud/access-log?assistants_only=1')).body,
  );
  const everyone = (await toolsFor('parent_a', agent)('myselfmd_access_log')).structuredContent;
  assert.ok(everyone.entries.some((/** @type {any} */ e) => e.principal === 'person'));
  // A dashboard client id arriving over MCP is still an agent.
  const logged = (await call('parent_a', 'GET', '/api/cloud/access-log?assistants_only=1')).body
    .entries.length;
  const spoof = toolsFor('parent_b', 'myselfmd-dashboard');
  await spoof('myselfmd_read_shared_data', {
    person: jordan.person.id,
    query: {
      schema: 'healthmd.agent_data_query',
      schema_version: 1,
      operation: { type: 'catalog' },
      page: { max_items: 10, max_bytes: 65_536, cursor: null },
    },
  });
  assert.equal(
    (await call('parent_a', 'GET', '/api/cloud/access-log?assistants_only=1')).body.entries.length,
    logged + 1,
    'logged as an assistant',
  );
  const series = await rileyAgent('myselfmd_daily_series', {
    metric: sleep,
    start: '2026-03-14',
    end: '2026-03-17',
    people: [jordan.person.id, 'me'],
  });
  assert.deepEqual(series.structuredContent.series[0].days, [
    { date: '2026-03-15', value: 7 },
    { date: '2026-03-16', value: 7 },
  ]);
  assert.equal(series.structuredContent.series[1].owner, null);
  // Hiding is viewer-only, so agents may: switch it both ways and read it back on the page.
  /** @returns {Promise<boolean>} */
  const jordanHidden = async () =>
    (await call('parent_b', 'GET', '/api/cloud/shared-with-me')).body.owners.find(
      (/** @type {any} */ o) => o.person.name === 'Jordan',
    ).hidden;
  for (const hidden of [false, true, false]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- each state is read back in order
    await rileyAgent('myselfmd_set_shared_hidden', { person: jordan.person.id, hidden });
    // oxlint-disable-next-line eslint/no-await-in-loop -- each state is read back in order
    assert.equal(await jordanHidden(), hidden);
  }
  // Own sharing, family and log: reads with the page to hand off to.
  const jordanTools = toolsFor('parent_a', agent);
  const sharing = (await jordanTools('myselfmd_get_sharing')).structuredContent;
  assert.equal(sharing.manage_url, 'https://cloud.test/dashboard/sharing');
  assert.equal(sharing.your_name, 'Jordan', 'the person’s own sharing name');
  assert.deepEqual(
    sharing.shares,
    (await call('parent_a', 'GET', '/api/cloud/shares')).body.shares,
  );
  const family = (await jordanTools('myselfmd_get_family')).structuredContent;
  assert.equal(family.manage_url, 'https://cloud.test/dashboard/family');
  assert.equal(
    (await jordanTools('myselfmd_access_log', { limit: 1 })).structuredContent.entries.length,
    1,
  );
  // The guardian's assistant reads the child's sharing, as the guardian does on the page.
  const ward = family.family.members.find((/** @type {any} */ m) => m.under_consent_age);
  const wardSharing = (await jordanTools('myselfmd_get_sharing', { owner: ward.id }))
    .structuredContent;
  assert.equal(wardSharing.manage_url, `https://cloud.test/dashboard/sharing?owner=${ward.id}`);
  assert.deepEqual(
    wardSharing.shares,
    (await call('parent_a', 'GET', `/api/cloud/shares?owner=${ward.id}`)).body.shares,
  );
  // Another adult's assistant can't, under any handle it holds for the child.
  const rileyWard = (await rileyAgent('myselfmd_get_family')).structuredContent.family.members.find(
    (/** @type {any} */ m) => m.under_consent_age,
  );
  assert.equal((await rileyAgent('myselfmd_get_sharing', { owner: rileyWard.id })).isError, true);
  assert.equal((await rileyAgent('myselfmd_get_sharing', { owner: ward.id })).isError, true);
  // A child's assistant reads nothing, not even its own person's data.
  const childRead = await toolsFor('child_d', agent)('myselfmd_get_sharing');
  assert.equal(childRead.isError, true);
  // Nor the family, the child's own name, who shares with them, or their view (isolation finding 9).
  const childTool = toolsFor('child_d', agent);
  const childFamily = await childTool('myselfmd_get_family');
  assert.equal(childFamily.isError, true);
  assert.ok(!JSON.stringify(childFamily).includes('parent_a'), 'no member ids');
  for (const [method, path, body] of [
    ['GET', '/api/cloud/family', undefined],
    ['GET', '/api/cloud/profile', undefined],
    ['GET', '/api/cloud/shared-with-me', undefined],
    ['PUT', `/api/cloud/shared-with-me/${'A'.repeat(22)}/hidden`, { hidden: true }],
  ]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- ordered checks
    const answer = await call('child_d', String(method), String(path), body, agent);
    assert.equal(answer.status, 403, `${method} ${path}`);
    assert.equal(answer.body.error, 'not_allowed');
  }
  // The child on the web still sees their family; the notice stays readable.
  assert.ok((await call('child_d', 'GET', '/api/cloud/family')).body.family.members.length > 1);
  assert.equal(
    (await call('child_d', 'GET', '/api/cloud/family/consent-notice', undefined, agent)).status,
    200,
  );
  // Sharing less, over MCP: the same list as the page, never more, never the ward's.
  {
    const current = async () => (await call('parent_a', 'GET', '/api/cloud/shares')).body;
    const wards = async () =>
      (await call('parent_a', 'GET', `/api/cloud/shares?owner=${ward.id}`)).body;
    const [atFirst, wardAtFirst] = [await current(), await wards()];
    const share = atFirst.shares.find((/** @type {any} */ s) => s.audience.type === 'person');
    assert.ok(share && atFirst.shares.length > 0);
    const choice = {
      ...share.intent,
      audience: { type: 'person', person: share.audience.person.id },
    };
    const wider = await jordanTools('myselfmd_narrow_share', {
      ...choice,
      sensitive: [
        'reproductive_health',
        'mental_health',
        'symptoms',
        'clinical',
        'medications',
        'location',
      ],
    });
    assert.deepEqual(
      [wider.isError, wider.structuredContent.error, wider.structuredContent.manage_url],
      [true, 'handoff_required', 'https://cloud.test/dashboard/sharing'],
    );
    assert.deepEqual(await current(), atFirst);
    const partial = { ...choice, detail: undefined };
    await assert.rejects(jordanTools('myselfmd_narrow_share', partial), 'every field is required');
    await assert.rejects(jordanTools('myselfmd_stop_share', { share_id: 'x', owner: ward.id }));
    await assert.rejects(jordanTools('myselfmd_stop_all_sharing', {}));
    const until = new Date(Date.now() + 86_400_000).toISOString();
    const less = await jordanTools('myselfmd_narrow_share', { ...choice, until });
    assert.equal(less.isError, undefined, less.content[0].text);
    assert.deepEqual(less.structuredContent.shares, (await current()).shares);
    assert.equal(
      less.structuredContent.shares.find((/** @type {any} */ s) => s.share_id === share.share_id)
        .intent.until,
      until,
    );
    // A ward's share and invite ids reach nothing.
    for (const { share_id: id } of wardAtFirst.shares)
      // oxlint-disable-next-line eslint/no-await-in-loop -- one or two
      await jordanTools('myselfmd_stop_share', { share_id: id });
    const made = await call('parent_a', 'POST', '/api/cloud/shares/invites', {
      intent: share.intent,
    });
    const invite = made.body.invite.invite_id;
    const open = (/** @type {any} */ body) =>
      body.invites.some((/** @type {any} */ i) => i.invite_id === invite && i.status === 'open');
    assert.ok(open(await current()));
    const withdrawn = await jordanTools('myselfmd_withdraw_invite', { invite_id: invite });
    assert.ok(!open(withdrawn.structuredContent) && !open(await current()));
    const stopped = await jordanTools('myselfmd_stop_share', { share_id: share.share_id });
    assert.ok(
      stopped.structuredContent.shares.every(
        (/** @type {any} */ s) => s.share_id !== share.share_id,
      ),
    );
    const all = await jordanTools('myselfmd_stop_all_sharing', { confirm: 'stop' });
    assert.deepEqual(all.structuredContent.shares, []);
    assert.deepEqual((await current()).shares, []);
    assert.deepEqual(await wards(), wardAtFirst, 'the ward’s sharing is untouched');
    const child = await toolsFor('child_d', agent)('myselfmd_stop_all_sharing', {
      confirm: 'stop',
    });
    assert.equal(child.isError, true, 'nor for a child’s own assistant');
    // As it was, for the checks below.
    for (const { audience, intent: was } of atFirst.shares)
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after another, as on the page
      await call('parent_a', 'PUT', '/api/cloud/shares', {
        intent: {
          ...was,
          audience:
            audience.type === 'person'
              ? { type: 'person', person: audience.person.id }
              : { type: 'family' },
        },
      });
  }
  // Bad input is refused before any route runs.
  await assert.rejects(
    rileyAgent('myselfmd_daily_series', {
      metric: sleep,
      start: 'soon',
      end: '2026-03-01',
      people: ['me'],
    }),
  );
}

// ---------------------------------------------------------------- stop all, and no ids anywhere

assert.equal((await call('parent_a', 'POST', '/api/cloud/shares/stop-all', {})).status, 400);
shares = await call('parent_a', 'POST', '/api/cloud/shares/stop-all', { confirm: 'stop' });
assert.equal(shares.body.shares.length, 0);
assert.ok(shares.body.invites.every((/** @type {any} */ i) => i.status !== 'open'));
assert.equal((await call('parent_b', 'GET', '/api/cloud/shared-with-me')).body.owners.length, 0);
{
  // Still family, so still a contact: the read answers, with nothing in it.
  const after = await readRecords('parent_b', jordanForRiley);
  assert.equal(after.status, 200);
  assert.deepEqual(after.body.items, []);
  // The stranger is no longer related at all: the handle names nobody for them.
  assert.equal((await readRecords('stranger_g', strangerSees[0].person.id)).status, 404);
}
// ---------------------------------------------------------------- a guardian deletes a child's data

/** How many records the child's store holds. */
const stored = () =>
  Number(storeOf('child_d').sql.exec('SELECT COUNT(*) n FROM record_lookup').toArray()[0]?.n);

{
  const childCredential = await connect('child_d', 'health_md');
  await upload(
    childCredential,
    manifestOf(healthDay('2026-03-15'), '2026-03-15'),
    healthDay('2026-03-15'),
  );
  assert.ok(stored() > 0);
  /** @param {string} who */
  const wardFor = async (who) =>
    (await call(who, 'GET', '/api/cloud/family')).body.family.members.find(
      (/** @type {any} */ m) => m.under_consent_age,
    ).id;
  const all = { selection: { type: 'all' }, confirm: 'delete' };
  /** @param {string} who @param {string} handle @param {unknown} [body] @param {string} [client] */
  const remove = (who, handle, body = all, client = undefined) =>
    call(who, 'POST', `/api/cloud/family/children/${handle}/delete`, body, client);
  const jordanWard = await wardFor('parent_a');
  assert.equal(
    (await remove('parent_b', await wardFor('parent_b'))).status,
    403,
    'not their guardian',
  );
  assert.equal((await remove('parent_b', jordanWard)).status, 404, 'handles are per viewer');
  assert.equal(
    (await remove('parent_a', jordanWard, undefined, 'some-agent')).status,
    403,
    'an agent hands off',
  );
  assert.equal(
    (await remove('parent_a', jordanWard, { selection: { type: 'all' } })).status,
    400,
    'confirm',
  );
  assert.equal(
    (
      await remove('parent_a', jordanWard, {
        selection: { type: 'app', app: 'health_md' },
        confirm: 'delete',
        disconnect: true,
      })
    ).status,
    400,
    'a guardian cannot disconnect a child’s devices',
  );
  assert.ok(stored() > 0, 'nothing deleted by a refused call');
  // A teen past the age of digital consent manages their own data: the guardian can't delete it.
  const teen = (await call('parent_a', 'GET', '/api/cloud/family')).body.family.members.find(
    (/** @type {any} */ m) => m.guardian !== null && !m.under_consent_age,
  );
  assert.equal((await remove('parent_a', teen.id)).status, 403, 'not after the consent age');
  // A delete still running (accepted with no time for steps, as a large one is): the guardian
  // follows the child's job; nobody else can, and an unknown id is the same 404.
  const held = await /** @type {any} */ (storeOf('child_d')).deleteData(
    { type: 'all' },
    'child_d',
    Date.now(),
    0,
  );
  assert.notEqual(held.status, 'completed');
  /** @param {string} who @param {string} handle @param {string} id */
  const jobOf = (who, handle, id) =>
    call(who, 'GET', `/api/cloud/family/children/${handle}/jobs/${id}`);
  const followed = await jobOf('parent_a', jordanWard, held.job_id);
  assert.equal(followed.status, 200, JSON.stringify(followed.body));
  assert.equal(followed.body.kind, 'delete');
  assert.equal(followed.body.selection_type, 'all');
  assert.equal((await jobOf('parent_a', jordanWard, 'job_unknown')).status, 404);
  assert.equal((await jobOf('parent_b', jordanWard, held.job_id)).status, 404, 'per viewer');
  assert.equal(
    (await jobOf('parent_b', await wardFor('parent_b'), held.job_id)).status,
    403,
    'not their guardian',
  );
  assert.equal((await jobOf('parent_a', teen.id, held.job_id)).status, 404, 'past the age');
  // Posting the same delete again runs that job (the same id) to its end.
  const done = await remove('parent_a', jordanWard);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.job_id, held.job_id);
  assert.equal(stored(), 0, 'the child’s data is gone');
  assert.equal((await jobOf('parent_a', jordanWard, held.job_id)).body.status, 'completed');
}

// A signed-in person with no Cloud account gets empty answers and nothing is created.
assert.deepEqual((await call('nobody', 'GET', '/api/cloud/shares')).body.shares, []);
assert.deepEqual(leaks, [], 'no account id in any response');

// Two people accept one share invite at the same moment: only one gets the share (isolation #72).
{
  const raced = await call('friend_e', 'POST', '/api/cloud/shares/invites', { intent: intent({}) });
  const link = String(raced.body.invite.link).split('#')[1];
  const answers = await Promise.all(
    ['stranger_g', 'parent_b'].map((who) => call(who, 'POST', `/api/cloud/invites/${link}/accept`)),
  );
  assert.equal(answers.filter((a) => a.status === 200).length, 1, JSON.stringify(answers));
}

// ---------------------------------------------------------------- an assistant narrows

// Owner decision (24 December 2026): a person's own assistant stops and narrows their shares and
// withdraws their invites. Sharing more, inviting, and anyone else's sharing: the web.
{
  const family = (/** @type {string[]} */ categories) => ({
    intent: {
      ...intent({ what: { type: 'some', categories, metric_ids: [] } }),
      audience: { type: 'family' },
    },
  });
  const put = (/** @type {string} */ who, /** @type {object} */ body, client = agent) =>
    call(who, 'PUT', '/api/cloud/shares', body, client);
  const set = await put('teen_c', family(['sleep', 'activity']), 'myselfmd-dashboard');
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const narrowed = await put('teen_c', family(['sleep']));
  assert.equal(narrowed.status, 200, JSON.stringify(narrowed.body));
  assert.deepEqual(narrowed.body.shares[0].intent.what.categories, ['sleep']);
  const wider = await put('teen_c', family(['sleep', 'heart']));
  assert.equal(wider.status, 403);
  assert.equal(wider.body.error, 'handoff_required');
  assert.equal(wider.body.message, 'Sharing more needs you on the web.');
  // A guardian's assistant can't act for a ward.
  const ward = (await call('parent_a', 'GET', '/api/cloud/family')).body.family.members.find(
    (/** @type {any} */ m) => m.under_consent_age,
  ).id;
  const forWard = await call(
    'parent_a',
    'POST',
    `/api/cloud/shares/stop-all?owner=${ward}`,
    { confirm: 'stop' },
    agent,
  );
  assert.equal(forWard.status, 403);
  // A child's own assistant: refused before any sharing route (the child-assistant guard).
  assert.equal(
    (await call('child_d', 'POST', '/api/cloud/shares/stop-all', { confirm: 'stop' }, agent))
      .status,
    403,
  );
  // An assistant never creates an account.
  assert.equal(
    (await call('nobody_z', 'POST', '/api/cloud/shares/stop-all', { confirm: 'stop' }, agent))
      .status,
    404,
  );
  const share = narrowed.body.shares[0].share_id;
  const stopped = await call('teen_c', 'DELETE', `/api/cloud/shares/${share}`, undefined, agent);
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body.shares.length, 0);
  // Bringing it back is sharing more.
  assert.equal((await put('teen_c', family(['sleep']))).status, 403);
  const all = await call(
    'teen_c',
    'POST',
    '/api/cloud/shares/stop-all',
    { confirm: 'stop' },
    agent,
  );
  assert.equal(all.status, 200);
}

// ---------------------------------------------------------------- daily names

// `health.sleep_minutes` and `health.steps` (core/daily-names.js): one definition for the pages,
// MCP and agents. Sleep comes from either id, in minutes, dated by the evening it begins.
{
  const named = (/** @type {string} */ who, /** @type {string} */ metric, owner = '') =>
    call(
      who,
      'GET',
      `/api/cloud/series?metric=${metric}&start=2026-03-14&end=2026-03-17${owner ? `&owner=${owner}` : ''}`,
    );
  const ownSleep = (await named('parent_a', 'health.sleep_minutes')).body;
  assert.equal(ownSleep.unit, 'min');
  assert.deepEqual(ownSleep.series[0].days, [
    { date: '2026-03-15', value: 420 },
    { date: '2026-03-16', value: 420 },
  ]);
  const ownSteps = (await named('parent_a', 'health.steps')).body;
  assert.equal(ownSteps.unit, 'count');
  assert.deepEqual(
    ownSteps.series[0].days.map((/** @type {any} */ d) => d.value),
    [1234, 1234],
  );
  // The same checks as the source records: steps aren't shared with the stranger.
  const strangerSteps = await named('stranger_g', 'health.steps', strangerSees[0].person.id);
  assert.deepEqual(strangerSteps.body.series[0].days, []);
  // A schema 6 export files the night of 17→18 March under the 18th, in seconds; with
  // `total_hours` the same day too, `totalDuration` wins.
  const teen = await connect('teen_c', 'health_md');
  const night = new TextEncoder().encode(
    JSON.stringify({
      schema: 'healthmd.health_data',
      schema_version: 6,
      date: '2026-03-18',
      sleep: { totalDuration: 27_000, total_hours: 9 },
    }),
  );
  await upload(teen, manifestOf(night, '2026-03-18', { artifact_schema_version: 6 }), night);
  assert.deepEqual((await named('teen_c', 'health.sleep_minutes')).body.series[0].days, [
    { date: '2026-03-17', value: 450 },
  ]);
  assert.equal((await named('teen_c', 'health.nothing')).status, 200);
}

// ---------------------------------------------------------------- export

// "Download all my data" (sharing-export.js): the pages' own bodies, and ages only for the
// person and their wards under the consent age. No account id leaves (the leak check below).
{
  const { sharingExport } = await workerModule('../worker/cloud/sharing-export.js');
  directoryDb
    .prepare('INSERT OR REPLACE INTO minor_ages(account_id,birth_month,country) VALUES(?,?,?)')
    .run('child_d', `${new Date().getUTCFullYear() - 9}-01`, 'US');
  /** @type {string[]} */
  const exportLeaks = [];
  /** @param {string} account */
  const exported = async (account) => {
    const value = await sharingExport(env, { subject: `subject-${account}`, country: 'US' });
    const text = JSON.stringify(value);
    for (const id of accountIds)
      if (text.includes(`"${id}"`)) exportLeaks.push(`export as ${account}: ${id}`);
    return value;
  };
  const guardian = await exported('parent_a');
  assert.deepEqual(
    guardian.sharing.shares,
    (await call('parent_a', 'GET', '/api/cloud/shares')).body.shares,
  );
  const { ages, ...family } = guardian.family;
  assert.deepEqual(family, (await call('parent_a', 'GET', '/api/cloud/family')).body);
  const ward = family.family.members.find(
    (/** @type {any} */ m) => m.under_consent_age && m.guardian,
  );
  assert.deepEqual(
    ages.map((/** @type {any} */ a) => a.person),
    [ward.id],
    'the guardian gets their ward’s age, not their own (none kept)',
  );
  assert.deepEqual(
    (await exported('child_d')).family.ages.map((/** @type {any} */ a) => a.person),
    ['you'],
  );
  assert.deepEqual((await exported('parent_b')).family.ages, [], 'not their ward');
  assert.ok(Array.isArray(guardian.sharing.access_log));
  assert.deepEqual(exportLeaks, [], 'no account id in any export');
}

console.log(
  'sharing routes: names, handles, contacts, shares, invites, shared with me, reads, series, access log, a guardian’s delete and the export passed',
);
