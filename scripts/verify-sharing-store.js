// Runs the sharing store (worker/cloud/sharing.js) end to end on node:sqlite: the owner's
// CloudStore SQLite and the D1 directory are both real SQLite databases here. Synthetic accounts
// only; no health values exist in these tables.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  logAccess,
  manageShares,
  sharingCatalogChanged,
  sharingSummary,
} from '../worker/cloud/sharing-store.js';
import { sharingSchema } from '../worker/cloud/sharing-schema.js';

/** @param {DatabaseSync} db @returns {import('../worker/cloud/sharing-schema.js').SqlLike} */
function sqlOf(db) {
  return {
    exec(query, ...bindings) {
      if (bindings.length === 0 && /;\s*\S/.test(query.trim().replace(/;$/, ''))) {
        db.exec(query);
        return { toArray: () => [] };
      }
      const rows = db.prepare(query).all(...bindings);
      return { toArray: () => /** @type {any} */ (rows) };
    },
  };
}
/** @param {DatabaseSync} db @returns {import('../worker/cloud/sharing-store.js').D1Like} */
function d1Of(db) {
  return {
    prepare(query) {
      const statement = db.prepare(query);
      return {
        bind: (...values) => ({
          first: async () => /** @type {any} */ (statement.get(...values)) ?? null,
          all: async () => ({ results: /** @type {any} */ (statement.all(...values)) }),
          run: async () => statement.run(...values),
        }),
      };
    },
  };
}

const directoryDb = new DatabaseSync(':memory:');
directoryDb.exec(readFileSync(new URL('../worker/directory.sql', import.meta.url), 'utf8'));
const env = { DIRECTORY: d1Of(directoryDb) };
/** Synthetic world, as in the contract vectors. */
const accounts = {
  parent_a: ['fam1', 'organizer', null, 1],
  parent_b: ['fam1', 'member', null, 1],
  teen_c: ['fam1', 'member', 'parent_a', 1],
  child_d: ['fam1', 'member', 'parent_a', 0],
  friend_e: ['fam2', 'organizer', null, 1],
  stranger_g: null,
};
directoryDb.exec(
  "INSERT INTO families VALUES('fam1','parent_a',0); INSERT INTO families VALUES('fam2','friend_e',0);",
);
for (const [id, member] of Object.entries(accounts)) {
  directoryDb.prepare('INSERT INTO cloud_accounts VALUES(?,?,?,0)').run(id, `subject-${id}`, 'us');
  if (member)
    directoryDb.prepare('INSERT INTO family_members VALUES(?,?,?,?,?,0)').run(id, ...member);
}

const sleep = 'healthmd.health_data#/sleep/total_hours';
const steps = 'healthmd.health_data#/activity/steps';
const cycle = 'healthmd.health_data#/reproductive_health/menstrual_flow';
/** One CloudStore per owner. @param {string[]} catalog */
function store(catalog) {
  const db = new DatabaseSync(':memory:');
  const sql = sqlOf(db);
  sharingSchema(sql);
  sharingSchema(sql); // idempotent on restart
  return {
    db,
    catalog,
    sql,
    env,
    ctx: {
      storage: {
        /** @template T @param {() => T} action @returns {T} */
        transactionSync(action) {
          db.exec('BEGIN');
          try {
            const result = action();
            db.exec('COMMIT');
            return result;
          } catch (error) {
            db.exec('ROLLBACK');
            throw error;
          }
        },
      },
    },
    coverage() {
      return this.catalog.map((metric_id) => ({ metric_id }));
    },
  };
}
const person = (/** @type {string} */ account) => ({ account, principal: 'person' });
const agent = (/** @type {string} */ account) => ({ account, principal: 'agent' });
/** @param {Record<string, unknown>} overrides */
const intent = (overrides) => ({
  audience: { type: 'person', account: 'parent_b' },
  what: { type: 'some', categories: ['sleep'], metricIds: [] },
  sensitive: [],
  from: null,
  until: null,
  detail: 'summary',
  bulkDownload: false,
  ...overrides,
});
/** @param {Promise<unknown>} promise @param {number} status */
async function refused(promise, status) {
  await assert.rejects(promise, (/** @type {any} */ error) => error.status === status);
}
const edges = (/** @type {string} */ owner) =>
  directoryDb.prepare('SELECT * FROM share_edges WHERE owner=? ORDER BY audience_id').all(owner);

// ---------------------------------------------------------------- an adult's own shares

const a = store([sleep, steps, cycle]);
let state = /** @type {any} */ (
  await manageShares(a, person('parent_a'), { owner: 'parent_a', type: 'save', intent: intent({}) })
);
assert.equal(state.shares.length, 1);
assert.equal(state.shares[0].grid.sleep, 'all');
assert.equal(state.shares[0].grid.activity, 'off');
assert.equal(state.shares[0].revision, 1);
assert.deepEqual(
  state.effective.map((/** @type {any} */ e) => e.viewer),
  ['parent_b'],
);
assert.equal(edges('parent_a').length, 1);
// Changing the same audience replaces the share and bumps its revision.
state = await manageShares(a, person('parent_a'), {
  owner: 'parent_a',
  type: 'save',
  intent: intent({ what: { type: 'some', categories: ['sleep', 'activity'], metricIds: [] } }),
});
assert.equal(state.shares.length, 1);
assert.equal(state.shares[0].revision, 2);
assert.equal(state.shares[0].grid.activity, 'all');
// Family share, a person share to someone outside the family, and the refusals.
await manageShares(a, person('parent_a'), {
  owner: 'parent_a',
  type: 'save',
  intent: intent({ audience: { type: 'family', familyId: 'fam1' }, what: { type: 'all' } }),
});
await manageShares(a, person('parent_a'), {
  owner: 'parent_a',
  type: 'save',
  intent: intent({ audience: { type: 'person', account: 'stranger_g' } }),
});
await refused(
  manageShares(a, person('parent_a'), {
    owner: 'parent_a',
    type: 'save',
    intent: intent({ audience: { type: 'family', familyId: 'fam2' } }),
  }),
  400,
);
await refused(
  manageShares(a, person('parent_a'), {
    owner: 'parent_a',
    type: 'save',
    intent: intent({ audience: { type: 'person', account: 'parent_a' } }),
  }),
  400,
);
await refused(
  manageShares(a, person('parent_a'), {
    owner: 'parent_a',
    type: 'save',
    intent: intent({ audience: { type: 'person', account: 'nobody' } }),
  }),
  404,
);
await refused(
  manageShares(a, person('parent_a'), { owner: 'parent_a', type: 'save', intent: { bad: 1 } }),
  400,
);
// Only the owner manages an adult's sharing: not another member, not an agent, not an upload token.
await refused(manageShares(a, person('parent_b'), { owner: 'parent_a', type: 'list' }), 403);
// The owner's agent may read their sharing (list, access log) but never change it.
assert.equal(
  /** @type {any} */ (
    await manageShares(
      a,
      { account: 'parent_a', principal: 'agent' },
      { owner: 'parent_a', type: 'list' },
    )
  ).shares.length,
  3,
);
for (const action of [
  { type: 'save', intent: intent({}) },
  { type: 'stop_all' },
  { type: 'revoke', shareId: 'x' },
  { type: 'invite_create', intent: intent({}) },
])
  // oxlint-disable-next-line eslint/no-await-in-loop -- one store, ordered checks
  await refused(
    manageShares(a, { account: 'parent_a', principal: 'agent' }, { owner: 'parent_a', ...action }),
    403,
  );
await refused(
  manageShares(a, { account: 'parent_b', principal: 'agent' }, { owner: 'parent_a', type: 'list' }),
  403,
);
await refused(
  manageShares(
    a,
    { account: 'parent_a', principal: 'upload_token' },
    { owner: 'parent_a', type: 'stop_all' },
  ),
  403,
);
// The store belongs to one account; a mismatched owner fails closed.
await refused(manageShares(a, person('parent_b'), { owner: 'parent_b', type: 'list' }), 500);

state = await manageShares(a, person('parent_a'), { owner: 'parent_a', type: 'list' });
assert.equal(state.shares.length, 3);
const byViewer = new Map(state.effective.map((/** @type {any} */ e) => [e.viewer, e]));
assert.equal(byViewer.get('parent_b').shareIds.length, 2, 'family share + person share add up');
assert.equal(byViewer.get('child_d').categories.activity, 'all', 'family share reaches the child');
assert.equal(byViewer.get('child_d').categories.cycle, 'off');
assert.ok(byViewer.has('stranger_g'));
assert.ok(!byViewer.has('friend_e'));

// The app's status line: health_md shared with 2 people and the family; Whereday with no one.
assert.deepEqual(await sharingSummary(env, 'parent_a', 'health_md'), { people: 2, family: true });
assert.deepEqual(await sharingSummary(env, 'parent_a', 'whereday'), { people: 0, family: false });
assert.deepEqual(await sharingSummary(env, 'parent_a', 'screentime_md'), {
  people: 0,
  family: true,
});

// None removes a share; revoke removes one; stop all removes everything, D1 hints included.
state = await manageShares(a, person('parent_a'), {
  owner: 'parent_a',
  type: 'save',
  intent: intent({
    audience: { type: 'person', account: 'stranger_g' },
    what: { type: 'some', categories: [], metricIds: [] },
  }),
});
assert.equal(state.shares.length, 2);
assert.equal(edges('parent_a').length, 2);
const familyShare = state.shares.find((/** @type {any} */ s) => s.audience.type === 'family');
state = await manageShares(a, person('parent_a'), {
  owner: 'parent_a',
  type: 'revoke',
  shareId: familyShare.shareId,
});
assert.equal(state.shares.length, 1);
assert.deepEqual(await sharingSummary(env, 'parent_a', 'health_md'), { people: 1, family: false });
state = await manageShares(a, person('parent_a'), { owner: 'parent_a', type: 'stop_all' });
assert.equal(state.shares.length, 0);
assert.equal(edges('parent_a').length, 0);

// Expired shares no longer count in the summary.
await manageShares(a, person('parent_a'), {
  owner: 'parent_a',
  type: 'save',
  intent: intent({ until: '2020-01-01T00:00:00Z' }),
});
assert.deepEqual(await sharingSummary(env, 'parent_a', 'health_md'), { people: 0, family: false });
await manageShares(a, person('parent_a'), { owner: 'parent_a', type: 'stop_all' });

// ---------------------------------------------------------------- data that arrives later

const b = store([]);
state = await manageShares(b, person('parent_b'), {
  owner: 'parent_b',
  type: 'save',
  intent: intent({ audience: { type: 'person', account: 'parent_a' } }),
});
assert.equal(state.shares[0].pending, true, 'no sleep data yet: nothing is shared');
assert.equal(edges('parent_b').length, 0);
b.catalog.push(steps);
await sharingCatalogChanged(b, 'parent_b');
assert.equal(edges('parent_b').length, 0, 'steps are not sleep');
b.catalog.push(sleep);
await sharingCatalogChanged(b, 'parent_b');
state = await manageShares(b, person('parent_b'), { owner: 'parent_b', type: 'list' });
assert.equal(state.shares[0].pending, false);
assert.equal(state.shares[0].revision, 2);
assert.equal(state.shares[0].grid.sleep, 'all');
assert.equal(edges('parent_b').length, 1);
await sharingCatalogChanged(b, 'parent_b');
state = await manageShares(b, person('parent_b'), { owner: 'parent_b', type: 'list' });
assert.equal(state.shares[0].revision, 2, 'no change, no new revision');

// ---------------------------------------------------------------- children and teens

const child = store([sleep, steps, cycle]);
const childShare = intent({
  audience: { type: 'person', account: 'parent_b' },
  what: { type: 'some', categories: ['sleep', 'activity'], metricIds: [] },
});
// Below the age of digital consent: the child can't widen, the guardian can.
await refused(
  manageShares(child, person('child_d'), { owner: 'child_d', type: 'save', intent: childShare }),
  403,
);
await refused(
  manageShares(child, person('parent_b'), { owner: 'child_d', type: 'save', intent: childShare }),
  403,
);
// A 10-year-old in the US: not even the guardian shares until a guardian's consent is verified.
directoryDb
  .prepare('INSERT INTO minor_ages VALUES(?,?,?)')
  .run('child_d', `${new Date().getUTCFullYear() - 10}-01`, 'US');
await refused(
  manageShares(child, person('parent_a'), { owner: 'child_d', type: 'save', intent: childShare }),
  403,
);
directoryDb
  .prepare(
    "INSERT INTO guardian_consents VALUES('c1','child_d','parent_a','disclosure','notice-v1','verified','payment_transaction','synthetic-ref',0,0)",
  )
  .run();
await manageShares(child, person('parent_a'), {
  owner: 'child_d',
  type: 'save',
  intent: childShare,
});
// The child may narrow and revoke, never widen.
state = await manageShares(child, person('child_d'), {
  owner: 'child_d',
  type: 'save',
  intent: intent({ audience: { type: 'person', account: 'parent_b' } }),
});
assert.equal(state.shares[0].grid.activity, 'off');
await refused(
  manageShares(child, person('child_d'), { owner: 'child_d', type: 'save', intent: childShare }),
  403,
);
await refused(
  manageShares(child, person('child_d'), {
    owner: 'child_d',
    type: 'save',
    intent: intent({
      audience: { type: 'person', account: 'parent_b' },
      sensitive: ['reproductive_health'],
    }),
  }),
  403,
);
// The guardian's assistant reads the child's sharing, as the guardian does on the web; it can't
// change it. No other adult's assistant, and not the child's own (under the consent age).
{
  const listed = await manageShares(child, agent('parent_a'), { owner: 'child_d', type: 'list' });
  assert.deepEqual(
    listed,
    await manageShares(child, person('parent_a'), { owner: 'child_d', type: 'list' }),
  );
  await refused(manageShares(child, agent('parent_b'), { owner: 'child_d', type: 'list' }), 403);
  await refused(manageShares(child, agent('child_d'), { owner: 'child_d', type: 'list' }), 403);
  await refused(
    manageShares(child, agent('parent_a'), { owner: 'child_d', type: 'access_log' }),
    403,
  );
  await refused(
    manageShares(child, agent('parent_a'), { owner: 'child_d', type: 'stop_all' }),
    403,
  );
}
state = await manageShares(child, person('child_d'), { owner: 'child_d', type: 'stop_all' });
assert.equal(state.shares.length, 0);

// From the age of digital consent, only the teen manages; the guardian can't.
const teen = store([sleep]);
await refused(
  manageShares(teen, person('parent_a'), { owner: 'teen_c', type: 'save', intent: intent({}) }),
  403,
);
await manageShares(teen, person('teen_c'), { owner: 'teen_c', type: 'save', intent: intent({}) });
await refused(manageShares(teen, person('parent_a'), { owner: 'teen_c', type: 'list' }), 403);
await refused(
  manageShares(
    teen,
    { account: 'parent_a', principal: 'agent' },
    { owner: 'teen_c', type: 'list' },
  ),
  403,
);

// ---------------------------------------------------------------- access log

const day = 86_400_000;
const now = Date.now();
/** @param {Partial<import('../worker/cloud/sharing-store.js').AccessEntry>} overrides */
const entry = (overrides) => ({
  viewer: 'parent_b',
  principal: /** @type {const} */ ('person'),
  clientKind: /** @type {const} */ ('web'),
  clientName: 'myself.md',
  operation: 'records',
  categories: ['sleep'],
  firstDate: '2026-12-01',
  lastDate: '2026-12-07',
  records: 7,
  artifacts: 0,
  shareIds: ['s1'],
  ...overrides,
});
logAccess(a.sql, entry({}), now - 400 * day); // older than a year: pruned
logAccess(a.sql, entry({}), now - 2 * day);
logAccess(a.sql, entry({ principal: 'agent', clientKind: 'mcp', clientName: 'Claude' }), now - day);
logAccess(a.sql, entry({ viewer: 'stranger_g', categories: ['activity', 'sleep'] }), now);
let log = /** @type {any} */ (
  await manageShares(a, person('parent_a'), { owner: 'parent_a', type: 'access_log' })
);
assert.equal(log.entries.length, 3);
assert.equal(log.entries[0].viewer, 'stranger_g', 'newest first');
assert.deepEqual(log.entries[0].categories, ['activity', 'sleep']);
log = await manageShares(a, person('parent_a'), {
  owner: 'parent_a',
  type: 'access_log',
  assistantsOnly: true,
});
assert.deepEqual(
  log.entries.map((/** @type {any} */ e) => e.clientName),
  ['Claude'],
);
log = await manageShares(a, person('parent_a'), {
  owner: 'parent_a',
  type: 'access_log',
  viewer: 'parent_b',
  limit: 1,
});
assert.equal(log.entries.length, 1);
const next = await manageShares(a, person('parent_a'), {
  owner: 'parent_a',
  type: 'access_log',
  viewer: 'parent_b',
  before: log.entries[0].id,
});
assert.equal(/** @type {any} */ (next).entries.length, 1);
await refused(manageShares(a, person('parent_b'), { owner: 'parent_a', type: 'access_log' }), 403);
// No column can hold a value: the log's columns are fixed and health-free.
const columns = a.db
  .prepare('PRAGMA table_info(sharing_access_log)')
  .all()
  .map((c) => c.name);
assert.deepEqual(columns, [
  'id',
  'at',
  'viewer',
  'principal',
  'client_kind',
  'client_name',
  'operation',
  'categories',
  'first_date',
  'last_date',
  'records',
  'artifacts',
  'share_ids',
]);

console.log('sharing store: shares, guardians, hints, catalog changes and access log passed');
