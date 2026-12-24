// Isolation checks for the per-viewer Read API (worker/cloud/read.js), on node:sqlite for both the
// owner's CloudStore and D1, with an in-memory owner index standing in for ingest's.
//
// 1. Every contract vector about what a viewer sees (visible_records, visible_artifacts) runs
//    through readAs, paging through small pages, so the HTTP/MCP path agrees with the contract.
// 2. Targeted isolation cases: strangers, agents, children's assistants, credentials, cursors,
//    single-record and artifact reads, the access log.
// 3. Randomized worlds: readAs equals the contract's visibleRecords for random shares and viewers.
// Synthetic accounts and records only; "values" are placeholders, never health data.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { d1Of } from './fake-d1.js';
import {
  parseDataShare,
  parseRecord,
  parseRecordRequest,
  visibleArtifacts,
  visibleRecords,
} from '../core/data-share.js';
import { sorted } from '../core/collections.js';
import { readAs } from '../worker/cloud/read.js';
import { sharingSchema } from '../worker/cloud/sharing-schema.js';
import { manageShares, ownerShares, readDirectory } from '../worker/cloud/sharing-store.js';

const vectors = JSON.parse(
  readFileSync(new URL('../docs/cloud/vectors/cloud-sharing-v1.json', import.meta.url), 'utf8'),
);
const realNow = Date.now;
/** @param {string} iso */
const freeze = (iso) => {
  const ms = Date.parse(iso);
  Date.now = () => ms;
};

/** @param {DatabaseSync} db */
function sqlOf(db) {
  return {
    /** @param {string} query @param {Array<string|number|null>} bindings */
    exec(query, ...bindings) {
      if (bindings.length === 0 && /;\s*\S/.test(query.trim().replace(/;$/, ''))) {
        db.exec(query);
        return { toArray: () => [] };
      }
      const rows = db.prepare(query).all(...bindings);
      return { toArray: () => /** @type {any[]} */ (rows) };
    },
  };
}

/** D1 with the given directory (contract world shape). @param {Record<string, any>} directory */
function directoryDb(directory) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../worker/directory.sql', import.meta.url), 'utf8'));
  for (const [account, entry] of Object.entries(directory)) {
    db.prepare('INSERT INTO cloud_accounts VALUES(?,?,?,0)').run(
      account,
      `subject-${account}`,
      'us',
    );
    if (entry.family_id !== null)
      db.prepare('INSERT INTO family_members VALUES(?,?,?,?,?,0)').run(
        account,
        entry.family_id,
        'member',
        entry.guardian,
        entry.consent_age_reached ? 1 : 0,
      );
  }
  return d1Of(db);
}

/** Placeholder bytes for a record or artifact: never a health value. @param {string} id */
const placeholder = (id) => ({ placeholder: id });

/** @param {string} id */
const artifactBytes = (id) => new TextEncoder().encode(JSON.stringify(placeholder(id)).repeat(5));
let revision = 1;

/**
 * One owner's CloudStore: sharing tables in SQLite, plus an owner index over contract-shaped
 * records.
 * @param {string} _owner @param {any[]} records @param {any} d1
 */
function store(_owner, records, d1) {
  const db = new DatabaseSync(':memory:');
  const sql = sqlOf(db);
  sharingSchema(sql);
  const indexed = sorted(
    records.map((r) => ({
      record_id: r.record_id,
      artifact_id: r.artifact_id,
      app: 'health_md',
      metric_ids: r.metric_ids,
      source_id: r.source_id,
      detail_level: r.detail_level,
      owner_date: r.owner_date,
      start_time: r.start_time,
      end_time: r.end_time,
      capture_status: 'complete',
      artifact: { artifact_id: r.artifact_id, schema: 'healthmd.health_data', schema_version: 1 },
      locator: { type: 'json_pointer', pointer: `/${r.record_id}` },
      byte_length: r.record_id.endsWith('_big') ? 100_000 : 40,
    })),
    (a, b) => (a.record_id < b.record_id ? -1 : 1),
  );
  const artifactIds = sorted([...new Set(indexed.map((r) => r.artifact_id))]);
  const runs = indexed.map((r, index) => ({
    series_id: index + 1,
    artifact_id: r.artifact_id,
    minting_artifact_id: null,
    record_id: r.record_id,
    app: r.app,
    metric_ids: r.metric_ids,
    source_id: r.source_id,
    schema: r.artifact.schema,
    schema_version: r.artifact.schema_version,
    detail_level: r.detail_level,
    capture_status: r.capture_status,
    owner_date: r.owner_date,
    pointer: JSON.stringify(r.locator),
    idx_base: null,
    count: 1,
    first_start: r.start_time,
    last_end: r.end_time,
    byte_length: r.byte_length,
  }));
  return {
    db,
    sql,
    env: { DIRECTORY: d1, CLOUD_READ_SECRET: 'synthetic-test-secret' },
    ctx: {
      storage: {
        /** @template T @param {() => T} action */
        transactionSync(action) {
          return action();
        },
      },
    },
    bump() {
      revision += 1;
    },
    coverage() {
      return [...new Set(indexed.flatMap((r) => r.metric_ids))].map((metric_id) => ({ metric_id }));
    },
    revision: () => String(revision),
    /** @param {unknown} _filter @param {string|null} after @param {number} limit */
    scanRecords(_filter, after, limit) {
      const rest = indexed.filter((r) => after === null || r.record_id > after);
      return {
        records: rest.slice(0, limit),
        next: rest.length > limit ? (rest[limit - 1]?.record_id ?? null) : null,
      };
    },
    /** @param {string} id */
    getRecord: (id) => indexed.find((r) => r.record_id === id) ?? null,
    // The per-series index, each record a run of one whose id is stored (series-index.md).
    /** @param {any} hint @param {{date:string|null, series:number, idx:number}|null} after @param {number} limit */
    scanSeries(hint, after, limit) {
      const rest = sorted(
        runs.filter(
          (run) =>
            (!hint.detailLevel || run.detail_level === hint.detailLevel) &&
            (run.owner_date === null
              ? hint.undated !== false
              : (!hint.from || run.owner_date >= hint.from) &&
                (!hint.to || run.owner_date <= hint.to)) &&
            (after === null ||
              !runBefore(runKey(run), runKey({ owner_date: after.date, series_id: after.series }))),
        ),
        (a, b) => (runBefore(runKey(a), runKey(b)) ? -1 : 1),
      );
      return { runs: rest.slice(0, limit), more: rest.length > limit };
    },
    /** @param {string} id */
    runsOfArtifact: (id) => runs.filter((run) => run.artifact_id === id),
    /** @param {any} run */
    expandRun: async (run) => {
      const record = indexed.find((r) => r.record_id === run.record_id);
      return record ? [{ ...record, idx: 0 }] : [];
    },
    /** @param {string} id */
    async locateRecord(id) {
      return this.getRecord(id);
    },
    /** @param {string} id */
    recordExists(id) {
      return this.getRecord(id) !== null;
    },
    /** @param {readonly string[]} ids */
    existingIds(ids) {
      return new Set(ids.filter((id) => this.getRecord(id) !== null));
    },
    /** @param {{record_id:string}} record */
    recordValue(record) {
      return this.readValue(record.record_id);
    },
    /** @param {string} id */
    recordsOfArtifact: (id) => indexed.filter((r) => r.artifact_id === id),
    /** @param {string|null} after @param {number} limit */
    scanArtifacts(after, limit) {
      const rest = artifactIds.filter((id) => after === null || id > after);
      return {
        artifacts: rest.slice(0, limit).map((id) => ({
          artifact_id: id,
          app: 'health_md',
          kind: 'health_data',
          schema: 'healthmd.health_data',
          schema_version: 1,
          owner_date: '2026-03-15',
          byte_count: artifactBytes(id).length,
          completeness: 'complete',
          media_type: 'application/json',
          physical_format: /** @type {const} */ ('json'),
          connection_id: 'c1',
          device_name: 'Synthetic phone',
        })),
        next: rest.length > limit ? rest[limit - 1] : null,
      };
    },
    /** @param {string} id */
    getArtifact(id) {
      return this.scanArtifacts(null, 10_000).artifacts.find((a) => a.artifact_id === id) ?? null;
    },
    /** @param {string} id */
    readValue: async (id) => placeholder(id),
    /** @param {string} id @param {number} offset @param {number} max */
    readArtifactChunk: async (id, offset, max) => artifactBytes(id).slice(offset, offset + max),
  };
}

/** A run's place in the index order: dated runs by date, undated last, then by series id. @param {any} run */
const runKey = (run) => [run.owner_date === null ? 1 : 0, run.owner_date ?? '', run.series_id];
/** @param {any[]} a @param {any[]} b */
const runBefore = (a, b) =>
  a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];

/** Store a contract share document as the owner's share row. @param {any} host @param {any} doc */
function putShare(host, doc) {
  const audience =
    doc.audience.type === 'person'
      ? { type: 'person', account: doc.audience.account }
      : { type: 'family', familyId: doc.audience.family_id };
  const intent = {
    audience,
    what: { type: 'all' },
    sensitive: [],
    from: null,
    until: null,
    detail: 'summary',
    bulkDownload: false,
  };
  host.sql.exec(
    'INSERT INTO sharing_shares(share_id,audience_key,intent,document,revision,created,updated) VALUES(?,?,?,?,?,0,0)',
    doc.share_id,
    `${doc.audience.type}:${doc.audience.account ?? doc.audience.family_id}`,
    JSON.stringify(intent),
    JSON.stringify(doc),
    doc.revision,
  );
}

/** @param {string} account @param {'person'|'agent'} principal @param {'web'|'mcp'|'in_app_agent'|'scheduled'} kind */
const viewer = (account, principal = 'person', kind = 'web') => ({
  account,
  principal,
  client: {
    kind,
    id: `${kind}-client`,
    name: kind === 'mcp' ? 'Synthetic assistant' : 'myself.md',
  },
});
/** @param {Record<string, unknown>} operation @param {number} maxItems @param {string|null} cursor */
const query = (operation, maxItems = 1000, cursor = null, maxBytes = 1_048_576) => ({
  schema: 'healthmd.agent_data_query',
  schema_version: 1,
  operation,
  page: { max_items: maxItems, max_bytes: maxBytes, cursor },
});
/** Follow cursors to the end; returns every item. @param {any} host @param {any} who @param {string} owner @param {Record<string, unknown>} operation @param {number} pageSize */
async function readAll(host, who, owner, operation, pageSize) {
  /** @type {any[]} */
  const items = [];
  /** @type {string|null} */
  let cursor = null;
  for (let pages = 0; pages < 10_000; pages += 1) {
    const { response } = /** @type {any} */ (
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: paging, frozen clock
      await readAs(host, who, { owner, query: query(operation, pageSize, cursor) })
    );
    assert.equal(response.receipt.policy_enforced, true);
    assert.equal(response.receipt.returned_items, response.items.length);
    assert.ok(response.items.length <= pageSize);
    items.push(...response.items);
    cursor = response.next_cursor;
    if (cursor === null) return items;
  }
  throw new Error('paging did not end');
}
/** @param {Promise<unknown>} promise @param {number} status */
async function refused(promise, status) {
  await assert.rejects(promise, (/** @type {any} */ error) => error.status === status);
}
const all = { type: 'all_available' };
/** @param {'common'|'lossless'} detail */
const everything = (detail = 'common') => ({
  type: 'records',
  metrics: all,
  sources: all,
  dates: all,
  times: all,
  detail_level: detail,
});

// ---------------------------------------------------------------- 1. contract vectors

let vectorCount = 0;
let skipped = 0;
for (const testCase of vectors.cases) {
  if (testCase.kind !== 'visible_records' && testCase.kind !== 'visible_artifacts') continue;
  const shares = (testCase.shares ?? vectors.world.shares).filter(
    (/** @type {any} */ s) => s.owner === testCase.owner,
  );
  const keys = shares.map(
    (/** @type {any} */ s) => `${s.audience.type}:${s.audience.account ?? s.audience.family_id}`,
  );
  if (new Set(keys).size !== keys.length) {
    // Two shares for one audience: the store's unique audience key makes this unrepresentable.
    skipped += 1;
    continue;
  }
  const d1 = directoryDb(testCase.directory ?? vectors.world.directory);
  const host = store(testCase.owner, vectors.world.stores[testCase.owner] ?? [], d1);
  for (const share of shares) putShare(host, share);
  freeze(testCase.now);
  const who = viewer(testCase.viewer);
  for (const pageSize of [1, 2, 1000]) {
    if (testCase.kind === 'visible_records') {
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: paging, frozen clock
      const items = await readAll(
        host,
        who,
        testCase.owner,
        { type: 'records', ...testCase.request },
        pageSize,
      );
      // The contract's order is any stable one (read-api.md): compare the ids as a sorted list,
      // so a repeat or a gap still fails.
      assert.deepEqual(
        sorted(items.map((i) => i.record_id)),
        sorted(testCase.expected),
        `${testCase.name} (page ${pageSize})`,
      );
    } else {
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: paging, frozen clock
      const items = await readAll(host, who, testCase.owner, { type: 'artifacts' }, pageSize);
      assert.deepEqual(
        items.map((i) => i.artifact_id),
        testCase.expected,
        `${testCase.name} (page ${pageSize})`,
      );
    }
  }
  vectorCount += 1;
}
assert.ok(vectorCount >= 20, 'the visibility vectors ran');

// ---------------------------------------------------------------- 2. targeted isolation

freeze('2026-03-19T12:00:00Z');
const world = vectors.world;
const d1 = directoryDb(world.directory);
const records = [
  ...world.stores.parent_a,
  {
    ...world.stores.parent_a[0],
    record_id: 'r_sleep_big',
    metric_ids: ['healthmd.health_data#/sleep/total_hours'],
  },
];
const a = store('parent_a', records, d1);
const emptyA = store('parent_a', [], d1);
const sleepShare = {
  schema: 'healthmd.data_share',
  schema_version: 1,
  share_id: 's_sleep',
  owner: 'parent_a',
  audience: { type: 'person', account: 'parent_b' },
  revision: 1,
  expires_at: null,
  grant: {
    schema: 'healthmd.agent_data_grant',
    schema_version: 1,
    metrics: { type: 'explicit', metric_ids: ['healthmd.health_data#/sleep/total_hours'] },
    sources: all,
    dates: all,
    times: all,
    detail_levels: ['common'],
    bulk_download: false,
  },
  sensitive_classes: [],
};
putShare(a, sleepShare);
const sleepIds = sorted(
  records
    .filter(
      (r) =>
        r.metric_ids.includes('healthmd.health_data#/sleep/total_hours') &&
        r.detail_level === 'common',
    )
    .map((r) => r.record_id),
);

// A stranger gets exactly what an empty store returns, for every operation, receipt included.
for (const operation of [
  { type: 'catalog' },
  everything(),
  everything('lossless'),
  { type: 'artifacts' },
  { type: 'record_read', record_id: 'r_sleep_15' },
  { type: 'artifact_read', artifact_id: 'art1' },
]) {
  for (const who of [viewer('stranger_g'), viewer('friend_e'), viewer('nobody_x')]) {
    const seen = /** @type {any} */ (
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: paging, frozen clock
      await readAs(a, who, { owner: 'parent_a', query: query(operation) })
    );
    const empty = /** @type {any} */ (
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: paging, frozen clock
      await readAs(emptyA, who, { owner: 'parent_a', query: query(operation) })
    );
    assert.deepEqual(seen.response, empty.response, `${who.account} ${operation.type}`);
    assert.equal(seen.response.items.length, 0);
  }
}

// parent_b sees sleep only, through every operation.
const asB = viewer('parent_b');
const bRecords = await readAll(a, asB, 'parent_a', everything(), 1000);
assert.deepEqual(
  bRecords.map((i) => i.record_id),
  sleepIds,
);
assert.deepEqual(
  bRecords.find((i) => i.record_id === 'r_sleep_15')?.value,
  placeholder('r_sleep_15'),
  'small records are inline',
);
assert.equal(
  bRecords.find((i) => i.record_id === 'r_sleep_big')?.read_with,
  'healthmd_data_record_read',
);
const catalog = await readAll(a, asB, 'parent_a', { type: 'catalog' }, 1000);
assert.deepEqual(
  [...new Set(catalog.map((i) => i.metric_id))],
  ['healthmd.health_data#/sleep/total_hours'],
);
assert.deepEqual(await readAll(a, asB, 'parent_a', { type: 'artifacts' }, 1000), [], 'no bulk');
for (const hidden of ['r_steps_15', 'r_cycle_16', 'r_whoop_17', 'r_mood_17']) {
  const { response } = /** @type {any} */ (
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: paging, frozen clock
    await readAs(a, asB, {
      owner: 'parent_a',
      query: query({ type: 'record_read', record_id: hidden }),
    })
  );
  assert.equal(response.items.length, 0, hidden);
}
// A large record is read in chunks whose hashes and lengths check out.
{
  const chunks = await readAll(
    a,
    asB,
    'parent_a',
    { type: 'record_read', record_id: 'r_sleep_big' },
    1,
  );
  assert.equal(chunks.length, 1);
  const bytes = Buffer.from(chunks[0].data, 'base64url');
  assert.equal(chunks[0].sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(chunks[0].complete, true);
  /** @type {string|null} */
  let cursor = null;
  const parts = [];
  do {
    const { response } = /** @type {any} */ (
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: paging, frozen clock
      await readAs(a, asB, {
        owner: 'parent_a',
        query: query({ type: 'record_read', record_id: 'r_sleep_big' }, 1, cursor, 7),
      })
    );
    parts.push(Buffer.from(response.items[0].data, 'base64url'));
    cursor = response.next_cursor;
  } while (cursor !== null);
  assert.deepEqual(Buffer.concat(parts), bytes);
}
{
  const { response } = /** @type {any} */ (
    await readAs(a, asB, {
      owner: 'parent_a',
      query: query({ type: 'artifact_read', artifact_id: 'art1' }),
    })
  );
  assert.equal(response.items.length, 0, 'no artifact download without bulk');
}

// Their outside assistant reads exactly what they read, and is named in the owner's log.
const asBAgent = viewer('parent_b', 'agent', 'mcp');
assert.deepEqual(
  (await readAll(a, asBAgent, 'parent_a', everything(), 1000)).map((i) => i.record_id),
  sleepIds,
);
// Credentials that can't read, and readers the Worker didn't resolve, are refused.
await refused(
  readAs(
    a,
    { ...asB, principal: 'upload_token' },
    { owner: 'parent_a', query: query(everything()) },
  ),
  403,
);
await refused(
  readAs(a, { account: 'parent_b' }, { owner: 'parent_a', query: query(everything()) }),
  403,
);
await refused(
  readAs(a, asB, { owner: 'parent_a', query: { ...query(everything()), schema: 'x' } }),
  400,
);
await refused(readAs(a, asB, { owner: 'parent_b', query: query(everything()) }), 500);

// Cursors: bound to viewer, query and view revision; forged or replayed ones are refused.
{
  const first = /** @type {any} */ (
    await readAs(a, asB, { owner: 'parent_a', query: query(everything(), 1) })
  );
  const cursor = first.response.next_cursor;
  assert.ok(cursor);
  await readAs(a, asB, { owner: 'parent_a', query: query(everything(), 1, cursor) });
  await refused(
    readAs(a, viewer('stranger_g'), { owner: 'parent_a', query: query(everything(), 1, cursor) }),
    400,
  );
  await refused(readAs(a, asB, { owner: 'parent_a', query: query(everything(), 2, cursor) }), 400);
  await refused(
    readAs(a, asB, { owner: 'parent_a', query: query(everything('lossless'), 1, cursor) }),
    400,
  );
  const [body, mac] = cursor.split('.');
  const forged = Buffer.from(JSON.stringify({ p: 'r_' })).toString('base64url');
  await refused(
    readAs(a, asB, { owner: 'parent_a', query: query(everything(), 1, `${forged}.${mac}`) }),
    400,
  );
  await refused(
    readAs(a, asB, { owner: 'parent_a', query: query(everything(), 1, `${body}.AAAA`) }),
    400,
  );
  await refused(readAs(a, asB, { owner: 'parent_a', query: query(everything(), 1, 'junk') }), 400);
  // New data (index revision) or a changed share invalidates the cursor; the reader starts over.
  a.bump();
  await refused(readAs(a, asB, { owner: 'parent_a', query: query(everything(), 1, cursor) }), 400);
}

// Revoking ends access at once, including for the assistant.
{
  const host = store('parent_a', records, d1);
  for (const share of world.shares.filter((/** @type {any} */ s) => s.owner === 'parent_a'))
    putShare(host, share);
  const before = await readAll(host, asBAgent, 'parent_a', everything(), 1000);
  assert.ok(before.length > 0);
  freeze(new Date(realNow()).toISOString());
  await manageShares(
    host,
    { account: 'parent_a', principal: 'person' },
    { owner: 'parent_a', type: 'stop_all' },
  );
  freeze('2026-03-19T12:00:00Z');
  assert.deepEqual(await readAll(host, asBAgent, 'parent_a', everything(), 1000), []);
  assert.deepEqual(await readAll(host, asB, 'parent_a', { type: 'catalog' }, 1000), []);
}

// Expiry: the share's end instant itself is outside it.
{
  const host = store('parent_a', records, d1);
  putShare(host, { ...sleepShare, expires_at: '2026-03-19T12:00:00Z' });
  freeze('2026-03-19T11:59:59Z');
  assert.deepEqual(
    (await readAll(host, asB, 'parent_a', everything(), 1000)).map((i) => i.record_id),
    sleepIds,
  );
  freeze('2026-03-19T12:00:00Z');
  assert.deepEqual(await readAll(host, asB, 'parent_a', everything(), 1000), []);
}

// Leaving the family ends family shares, at the next read.
{
  const ddb = new DatabaseSync(':memory:');
  ddb.exec(readFileSync(new URL('../worker/directory.sql', import.meta.url), 'utf8'));
  for (const [account, entry] of Object.entries(world.directory)) {
    const e = /** @type {any} */ (entry);
    ddb.prepare('INSERT INTO cloud_accounts VALUES(?,?,?,0)').run(account, `s-${account}`, 'us');
    if (e.family_id)
      ddb
        .prepare('INSERT INTO family_members VALUES(?,?,?,?,?,0)')
        .run(account, e.family_id, 'member', e.guardian, e.consent_age_reached ? 1 : 0);
  }
  const host = store('parent_a', records, d1Of(ddb));
  putShare(host, {
    ...sleepShare,
    share_id: 's_family',
    audience: { type: 'family', family_id: 'fam1' },
  });
  freeze('2026-03-19T12:00:00Z');
  assert.deepEqual(
    (await readAll(host, asB, 'parent_a', everything(), 1000)).map((i) => i.record_id),
    sleepIds,
  );
  assert.deepEqual(
    (await readAll(host, viewer('child_d'), 'parent_a', everything(), 1000)).map(
      (i) => i.record_id,
    ),
    sleepIds,
  );
  ddb.prepare('DELETE FROM family_members WHERE account_id=?').run('parent_b');
  assert.deepEqual(await readAll(host, asB, 'parent_a', everything(), 1000), []);
  // The owner leaving ends it for everyone.
  ddb.prepare('DELETE FROM family_members WHERE account_id=?').run('parent_a');
  assert.deepEqual(await readAll(host, viewer('child_d'), 'parent_a', everything(), 1000), []);
  assert.deepEqual(await readAll(host, viewer('teen_c'), 'parent_a', everything(), 1000), []);
}

// Children: shares from outside their family never reach them; their outside assistants read
// nothing at all, not even the child's own data.
{
  const friend = store('friend_e', records, d1);
  putShare(friend, {
    ...sleepShare,
    owner: 'friend_e',
    share_id: 's_e_d',
    audience: { type: 'person', account: 'child_d' },
  });
  assert.deepEqual(await readAll(friend, viewer('child_d'), 'friend_e', everything(), 1000), []);
  const child = store('child_d', records, d1);
  assert.equal(
    (await readAll(child, viewer('child_d'), 'child_d', everything(), 1000)).length,
    records.filter((r) => r.detail_level === 'common').length,
  );
  for (const operation of [everything(), { type: 'catalog' }, { type: 'artifacts' }])
    assert.deepEqual(
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: paging, frozen clock
      await readAll(child, viewer('child_d', 'agent', 'mcp'), 'child_d', operation, 1000),
      [],
    );
  const parentFamily = store('parent_a', records, d1);
  putShare(parentFamily, {
    ...sleepShare,
    share_id: 's_fam',
    audience: { type: 'family', family_id: 'fam1' },
  });
  assert.deepEqual(
    await readAll(parentFamily, viewer('child_d', 'agent', 'mcp'), 'parent_a', everything(), 1000),
    [],
  );
  // A teen at the age of consent can use one.
  assert.deepEqual(
    (
      await readAll(parentFamily, viewer('teen_c', 'agent', 'mcp'), 'parent_a', everything(), 1000)
    ).map((i) => i.record_id),
    sleepIds,
  );
}

// Bulk: an artifact is downloadable only under one share that allows all of it.
{
  const host = store('parent_a', records, d1);
  putShare(host, {
    ...sleepShare,
    share_id: 's_bulk',
    grant: {
      ...sleepShare.grant,
      metrics: all,
      detail_levels: ['common', 'lossless'],
      bulk_download: true,
    },
    sensitive_classes: [
      'reproductive_health',
      'mental_health',
      'location',
      'symptoms',
      'clinical',
      'medications',
    ],
  });
  const listed = (await readAll(host, asB, 'parent_a', { type: 'artifacts' }, 1)).map(
    (i) => i.artifact_id,
  );
  const oracle = visibleArtifacts(
    records.map((r) => parseRecord(r)),
    'parent_a',
    'parent_b',
    ownerShares(host.sql),
    await readDirectory(d1, 'parent_a', ['parent_b']),
    Date.parse('2026-03-19T12:00:00Z') * 1000,
  );
  assert.deepEqual(listed, oracle);
  assert.ok(listed.length > 0 && listed.length < 4, 'the unclassified WHOOP artifact stays out');
  const chunks = await readAll(
    host,
    asB,
    'parent_a',
    { type: 'artifact_read', artifact_id: listed[0] },
    1,
  );
  assert.equal(chunks.at(-1).complete, true);
  const hidden = ['art1', 'art2', 'art3', 'art4'].find((id) => !listed.includes(id));
  const { response } = /** @type {any} */ (
    await readAs(host, asB, {
      owner: 'parent_a',
      query: query({ type: 'artifact_read', artifact_id: hidden }),
    })
  );
  assert.equal(response.items.length, 0);
}

// The access log: other people's and assistants' reads, never the owner's, never values.
{
  const log = /** @type {any} */ (
    await manageShares(
      a,
      { account: 'parent_a', principal: 'person' },
      { owner: 'parent_a', type: 'access_log' },
    )
  ).entries;
  assert.ok(
    log.some(
      (/** @type {any} */ e) =>
        e.viewer === 'parent_b' &&
        e.principal === 'agent' &&
        e.clientName === 'Synthetic assistant',
    ),
  );
  assert.ok(
    log.every((/** @type {any} */ e) => e.viewer !== 'parent_a' && e.viewer !== 'stranger_g'),
  );
  assert.ok(
    log.every((/** @type {any} */ e) =>
      e.categories.every((/** @type {string} */ c) => c === 'sleep'),
    ),
  );
  const raw = JSON.stringify(a.db.prepare('SELECT * FROM sharing_access_log').all());
  assert.ok(!raw.includes('placeholder'), 'no read values in the log');
}

/** @param {string} id @param {string} metric @param {'common'|'lossless'} detail */
const newApp = (id, metric, detail) => ({
  record_id: id,
  artifact_id: metric.startsWith('screentime') ? 'art_st' : 'art_wd',
  metric_ids: [metric],
  source_id: metric.split('#')[0],
  detail_level: detail,
  owner_date: '2026-03-15',
  start_time: null,
  end_time: null,
});

// A share limited in time cuts runs: each sample is judged on its own times, so only the samples
// inside the window are returned (series-index.md, condition 4). Two synthetic heart rate samples
// an hour apart; the window starts between them.
{
  const hr = records.find((r) => r.record_id === 'r_hr_16_lossless');
  const timed = [
    ...records,
    {
      ...hr,
      record_id: 'r_hr_16_early',
      start_time: '2026-03-16T07:00:00Z',
      end_time: '2026-03-16T07:05:00Z',
    },
    {
      ...hr,
      record_id: 'r_hr_16_late',
      start_time: '2026-03-16T09:00:00Z',
      end_time: '2026-03-16T09:05:00Z',
    },
  ];
  const host = store('parent_a', timed, d1);
  putShare(host, {
    ...sleepShare,
    share_id: 's_timed',
    grant: {
      ...sleepShare.grant,
      metrics: { type: 'explicit', metric_ids: hr.metric_ids },
      detail_levels: ['lossless'],
      times: {
        type: 'exact',
        start_inclusive: '2026-03-16T07:30:00Z',
        end_exclusive: '2026-03-17T00:00:00Z',
      },
    },
  });
  const got = sorted(
    (await readAll(host, asB, 'parent_a', everything('lossless'), 1000)).map((i) => i.record_id),
  );
  assert.deepEqual(got, ['r_hr_16_late', 'r_hr_16_lossless']);
  const timedCatalog = await readAll(host, asB, 'parent_a', { type: 'catalog' }, 1000);
  assert.deepEqual(
    timedCatalog.map((i) => [i.metric_id, i.record_count]),
    [[hr.metric_ids[0], 2]],
    'the catalog counts the window’s samples only',
  );
}

// A delete or revoke that commits while values load from R2 is honored: nothing removed or
// no longer covered is returned, even though it passed the first check.
{
  const host = store('parent_a', records, d1);
  putShare(host, sleepShare);
  const getRecord = host.getRecord;
  const readValue = host.readValue;
  let deleted = false;
  host.getRecord = (/** @type {string} */ id) =>
    deleted && id === 'r_sleep_15' ? null : getRecord(id);
  host.readValue = async (id) => {
    deleted = true;
    return readValue(id);
  };
  assert.deepEqual(
    (await readAll(host, asB, 'parent_a', everything(), 1000)).map((i) => i.record_id),
    sleepIds.filter((id) => id !== 'r_sleep_15'),
  );
  deleted = false;
  assert.deepEqual(
    await readAll(host, asB, 'parent_a', { type: 'record_read', record_id: 'r_sleep_15' }, 1),
    [],
  );
  host.getRecord = getRecord;
  host.readValue = async (id) => {
    host.sql.exec('DELETE FROM sharing_shares');
    return readValue(id);
  };
  assert.deepEqual(await readAll(host, asB, 'parent_a', everything(), 1000), []);
  putShare(host, {
    ...sleepShare,
    grant: {
      ...sleepShare.grant,
      metrics: all,
      detail_levels: ['common', 'lossless'],
      bulk_download: true,
    },
    sensitive_classes: [
      'reproductive_health',
      'mental_health',
      'location',
      'symptoms',
      'clinical',
      'medications',
    ],
  });
  const readChunk = host.readArtifactChunk;
  host.readArtifactChunk = async (id, offset, max) => {
    host.sql.exec('DELETE FROM sharing_shares');
    return readChunk(id, offset, max);
  };
  assert.deepEqual(
    await readAll(host, asB, 'parent_a', { type: 'artifact_read', artifact_id: 'art1' }, 1),
    [],
  );
}

// Detail levels for the new apps (docs/cloud/app-api.md §8): Whereday places and visits and
// screentime.md records are `common`; Whereday's raw points are `lossless`. A Summary share of
// places shows visits, never the GPS trail; Full detail adds the points.
{
  const appRecords = [
    newApp('r_place', 'whereday.visits#place', 'common'),
    newApp('r_visit', 'whereday.visits#visit', 'common'),
    newApp('r_point', 'whereday.points#point', 'lossless'),
    newApp('r_screen', 'screentime.md.device-day#app_usage', 'common'),
  ];
  const owner = { account: 'parent_a', principal: /** @type {const} */ ('person') };
  /** @param {Record<string, unknown>} change */
  const share = async (change) => {
    const host = store('parent_a', appRecords, d1);
    await manageShares(host, owner, {
      owner: 'parent_a',
      type: 'save',
      intent: {
        audience: { type: 'person', account: 'parent_b' },
        // Sensitive categories come with their class switch; Places is not listed by name.
        what: { type: 'some', categories: ['screen_time'], metricIds: [] },
        sensitive: ['location'],
        from: null,
        until: null,
        detail: 'summary',
        bulkDownload: false,
        ...change,
      },
    });
    /** @param {'common'|'lossless'} detail */
    const ids = async (detail) =>
      (await readAll(host, asB, 'parent_a', everything(detail), 1000)).map((i) => i.record_id);
    return { common: await ids('common'), lossless: await ids('lossless') };
  };
  freeze('2026-03-19T12:00:00Z');
  assert.deepEqual(
    await share({}),
    {
      common: ['r_place', 'r_screen', 'r_visit'],
      lossless: [],
    },
    'Summary: places, visits and screen time; no GPS points',
  );
  assert.deepEqual(
    await share({ detail: 'full' }),
    {
      common: ['r_place', 'r_screen', 'r_visit'],
      lossless: ['r_point'],
    },
    'Full detail adds the points',
  );
  assert.deepEqual(
    await share({ sensitive: [] }),
    {
      common: ['r_screen'],
      lossless: [],
    },
    'location stays out until it is opted in',
  );
}

// ---------------------------------------------------------------- 3. randomized worlds

/** @param {number} seed */
function mulberry32(seed) {
  let t = seed;
  return () => {
    t = (t + 0x6d2b79f5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4_294_967_296;
  };
}
const random = mulberry32(20_261_222);
/** @template T @param {readonly T[]} list @returns {T} */
const pick = (list) => /** @type {T} */ (list[Math.floor(random() * list.length)]);
/** @template T @param {readonly T[]} list */
const subset = (list) => list.filter(() => random() < 0.5);
const accounts = Object.keys(world.directory);
const metricIds = [
  ...new Set(world.stores.parent_a.flatMap((/** @type {any} */ r) => r.metric_ids)),
];
const classes = [
  'reproductive_health',
  'mental_health',
  'location',
  'symptoms',
  'clinical',
  'medications',
];
const dates = ['2026-03-14', '2026-03-15', '2026-03-16', '2026-03-17', '2026-03-18'];
const nows = ['2026-03-19T12:00:00Z', '2026-03-21T00:00:00Z'];
let scenarios = 0;
for (let round = 0; round < 150; round += 1) {
  const owner = pick(['parent_a', 'parent_b', 'friend_e', 'child_d']);
  const ownerRecords = world.stores.parent_a;
  const host = store(owner, ownerRecords, d1);
  const audiences = new Set();
  for (let n = Math.floor(random() * 4); n > 0; n -= 1) {
    const family = random() < 0.3;
    const audience = family
      ? { type: 'family', family_id: pick(['fam1', 'fam2']) }
      : { type: 'person', account: pick(accounts.filter((x) => x !== owner)) };
    const key = JSON.stringify(audience);
    if (audiences.has(key)) continue;
    audiences.add(key);
    const [d1Date, d2Date] = sorted([pick(dates), pick(dates)]);
    const doc = {
      ...sleepShare,
      share_id: `s_${round}_${n}`,
      owner,
      audience,
      revision: 1 + Math.floor(random() * 3),
      expires_at: pick([null, null, '2026-03-20T00:00:00Z']),
      grant: {
        ...sleepShare.grant,
        metrics:
          random() < 0.4
            ? all
            : {
                type: 'explicit',
                metric_ids: subset(metricIds).length ? subset(metricIds) : [metricIds[0]],
              },
        dates: random() < 0.5 ? all : { type: 'exact', start_date: d1Date, end_date: d2Date },
        detail_levels: pick([['common'], ['lossless'], ['common', 'lossless']]),
        bulk_download: random() < 0.3,
      },
      sensitive_classes: subset(classes),
    };
    parseDataShare(doc);
    putShare(host, doc);
  }
  const now = pick(nows);
  freeze(now);
  const shares = ownerShares(host.sql);
  for (const viewerAccount of accounts) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: paging, frozen clock
    const directory = await readDirectory(d1, owner, [viewerAccount]);
    for (const detail of /** @type {const} */ (['common', 'lossless'])) {
      const request = everything(detail);
      const got =
        // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design: paging, frozen clock
        (await readAll(host, viewer(viewerAccount), owner, request, pick([1, 3, 1000]))).map(
          (i) => i.record_id,
        );
      const expected = visibleRecords(
        ownerRecords.map((/** @type {any} */ r) => parseRecord(r)),
        owner,
        viewerAccount,
        shares,
        directory,
        parseRecordRequest(
          Object.fromEntries(Object.entries(request).filter(([k]) => k !== 'type')),
        ),
        Date.parse(now) * 1000,
      );
      assert.deepEqual(
        sorted(got),
        sorted(expected),
        `round ${round}: ${owner} → ${viewerAccount} (${detail})`,
      );
      scenarios += 1;
    }
  }
}
Date.now = realNow;

console.log(
  `read api: ${vectorCount} contract vectors (${skipped} unrepresentable), isolation cases and ${scenarios} randomized reads passed`,
);
