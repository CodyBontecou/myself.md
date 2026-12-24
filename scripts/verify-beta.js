// The family beta allowlist (worker/cloud/beta.js), with fictional accounts, against the real
// directory schema in SQLite: listed accounts, members of a listed organizer's family, the last
// day, and that a missing setting turns it off. The connect and purchase routes are checked in
// local workerd by verify-cloud-app-api.js.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** Loaded by URL, so the script's type check stays out of the Worker's types. @param {string} path */
const workerModule = (path) => import(new URL(path, import.meta.url).href);
const { betaUntil, purchaseCountsSql } = await workerModule('../worker/cloud/beta.js');

const sqlite = new DatabaseSync(':memory:');
sqlite.exec(readFileSync(new URL('../worker/directory.sql', import.meta.url), 'utf8'));
const subject = (/** @type {string} */ user) => `https://fixture.invalid|${user}`;
for (const [account, user] of [
  ['acct-owner', 'user-owner'],
  ['acct-member', 'user-member'],
  ['acct-elsewhere', 'user-elsewhere'],
  ['acct-alone', 'user-alone'],
])
  sqlite
    .prepare('INSERT INTO cloud_accounts(account_id,subject,region,created) VALUES(?,?,?,0)')
    .run(String(account), subject(String(user)), 'us');
sqlite.exec(`
  INSERT INTO beta_accounts(account_id, added) VALUES('acct-owner', 0);
  INSERT INTO families(family_id, organizer, created) VALUES('fam-owner','acct-owner',0), ('fam-other','acct-alone',0);
  INSERT INTO family_members(account_id, family_id, role, consent_age_reached, joined) VALUES
    ('acct-owner','fam-owner','organizer',1,0), ('acct-member','fam-owner','member',1,0),
    ('acct-alone','fam-other','organizer',1,0), ('acct-elsewhere','fam-other','member',1,0);`);

/** A D1 stand-in over node:sqlite. */
const DIRECTORY = {
  withSession: () => DIRECTORY,
  /** @param {string} sql */
  prepare: (sql) => ({
    /** @param {...any} values */
    bind: (...values) => ({
      first: async () => sqlite.prepare(sql).get(...values) ?? null,
    }),
  }),
};
/** @param {Record<string, string>} vars */
const env = (vars) => /** @type {any} */ ({ DIRECTORY, ...vars });
const on = env({ CLOUD_BETA_UNTIL: '2027-01-31' });
const now = Date.parse('2027-01-10T12:00:00Z');
const end = Date.parse('2027-02-01T00:00:00Z');

assert.equal(await betaUntil(on, { accountId: 'acct-owner' }, now), end, 'a listed account');
assert.equal(
  await betaUntil(on, { subject: subject('user-owner') }, now),
  end,
  'a listed account, found from its sign-in',
);
assert.equal(
  await betaUntil(on, { accountId: 'acct-member' }, now),
  end,
  "a member of a listed organizer's family",
);
assert.equal(
  await betaUntil(on, { subject: subject('user-member') }, now),
  end,
  'that member, from the sign-in',
);
assert.equal(
  await betaUntil(on, { accountId: 'acct-elsewhere' }, now),
  null,
  "another organizer's family",
);
assert.equal(
  await betaUntil(on, { subject: subject('user-new') }, now),
  null,
  'a sign-in with no account yet',
);
assert.equal(await betaUntil(on, { accountId: 'acct-owner' }, end), null, 'after the last day');
assert.equal(
  await betaUntil(on, { accountId: 'acct-owner' }, end - 1),
  end,
  'until the end of the last day',
);
const off = await Promise.all(
  [{}, { CLOUD_BETA_UNTIL: '' }, { CLOUD_BETA_UNTIL: '31.01.2027' }].map((vars) =>
    betaUntil(env(vars), { accountId: 'acct-owner' }, now),
  ),
);
assert.deepEqual(off, [null, null, null], 'off without a valid last day');
// A stored beta plan counts only while its account is on the list (connected phones included);
// a store purchase always counts.
sqlite.exec(`INSERT INTO cloud_purchases(store,reference,account_id,app,product_id,kind,expires_at,verified_at) VALUES
  ('beta','acct-owner:health_md','acct-owner','health_md',NULL,'beta',${end},0),
  ('beta','acct-member:health_md','acct-member','health_md',NULL,'beta',${end},0),
  ('app_store','t1','acct-member','whereday','x','lifetime',NULL,0)`);
const counting = () =>
  Object.fromEntries(
    /** @type {Array<{reference:string, counts:number}>} */ (
      /** @type {unknown} */ (
        sqlite
          .prepare(
            `SELECT reference, ${purchaseCountsSql('p')} counts FROM cloud_purchases p ORDER BY reference`,
          )
          .all()
      )
    ).map((row) => [row.reference, Number(row.counts)]),
  );
assert.deepEqual(counting(), { 'acct-member:health_md': 1, 'acct-owner:health_md': 1, t1: 1 });
// Leaving the family takes the member off; deleting the organizer's row takes everyone off.
sqlite.exec("DELETE FROM family_members WHERE account_id='acct-member'");
assert.equal(await betaUntil(on, { accountId: 'acct-member' }, now), null, 'left the family');
assert.deepEqual(
  counting(),
  { 'acct-member:health_md': 0, 'acct-owner:health_md': 1, t1: 1 },
  "leaving ends the member's stored beta plan, not their store purchase",
);
sqlite.exec(
  "INSERT INTO family_members(account_id, family_id, role, consent_age_reached, joined) VALUES('acct-member','fam-owner','member',1,0)",
);
sqlite.exec("DELETE FROM beta_accounts WHERE account_id='acct-owner'");
assert.equal(await betaUntil(on, { accountId: 'acct-owner' }, now), null, 'taken off the list');
assert.deepEqual(
  counting(),
  { 'acct-member:health_md': 0, 'acct-owner:health_md': 0, t1: 1 },
  "taking the organizer off ends the family's stored beta plans",
);

console.log('beta allowlist: listed accounts, family members, the last day and settings pass');
