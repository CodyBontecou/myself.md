// The EU promise covers sign-in names, emails, provider accounts, IP addresses and browsers too,
// for everyone (docs/cloud/identity-eu-plan.md). They are in one database kept in the EU; the
// others know a person by id. Staging only: it reads the databases, and names only their tables.
import assert from 'node:assert/strict';
import { databases, rowTexts, select, tablesOf } from './staging-d1.js';

const signIn = 'myself-md-staging-identity';
/** An app's own contact address, which its maker gave when it registered. */
const makers = new Set(['oauthClient.contacts']);

/** Tables of `database` with an email address in any column, and with this computer's IP address.
 * @param {string} database @param {string} ip */
async function details(database, ip) {
  const tables = [...(await tablesOf(database))];
  if (!tables.length) return { emails: [], addresses: [] };
  const checks = tables.flatMap(([table, columns]) => {
    const texts = rowTexts(columns.filter((column) => !makers.has(`${table}.${column}`)));
    /** @param {string} kind @param {(text:string) => string} test */
    const any = (kind, test) =>
      `EXISTS(SELECT 1 FROM "${table}" WHERE ${texts.map(test).join(' OR ')}) AS "${kind} ${table}"`;
    return [
      any('email', (text) => `lower(${text}) GLOB '*[a-z0-9]@[a-z0-9]*.[a-z]*'`),
      any('ip', (text) => `instr(${text}, '${ip}')`),
    ];
  });
  const [row] = await select(database, `SELECT ${checks.join(', ')}`);
  /** @param {string} kind */
  const found = (kind) =>
    tables.filter(([table]) => row[`${kind} ${table}`]).map(([table]) => `${database}.${table}`);
  return { emails: found('email'), addresses: found('ip') };
}

/** Ids of people in only one of the two sign-in databases. */
async function alone() {
  const [global, eu] = await Promise.all(
    [signIn, `${signIn}-eu`].map(async (name) =>
      (await select(name, 'SELECT id FROM "user"')).map((user) => String(user.id)),
    ),
  );
  assert.ok(global?.length && eu?.length, 'both have people');
  const [inGlobal, inEu] = [new Set(global), new Set(eu)];
  return [...global.filter((id) => !inEu.has(id)), ...eu.filter((id) => !inGlobal.has(id))];
}

/** @param {import('./cast.js').Cast} cast */
export function signInEuCases({ test, world, people }) {
  test('EU: sign-in names, emails and addresses are only in EU databases', async () => {
    await people.ana.ok('/api/cloud/apps');
    const trace = await (await fetch(`${world.target.origin}/cdn-cgi/trace`)).text();
    const address = /^ip=([\da-f.:]+)$/m.exec(trace)?.[1] ?? '';
    // An IPv6 address changes, its first half is the household's.
    const ip = address.includes('.') ? address : address.split(':').slice(0, 4).join(':');
    assert.ok(ip.length > 6, "this computer's address as Cloudflare sees it");
    const places = await Promise.all(
      (await databases()).map(async ({ name, eu }) => {
        const { emails, addresses } = await details(name, ip);
        return { name, eu, emails, addresses };
      }),
    );
    const inEu = places.filter((place) => place.eu);
    // If these are found nowhere, the search is broken, not the promise kept.
    const known = new Set(inEu.flatMap(({ emails, addresses }) => emails.concat(addresses)));
    for (const table of ['user', 'session'])
      assert.ok(known.has(`${signIn}-eu.${table}`), `the search finds the EU's ${table}`);
    const outside = places.filter((place) => !place.eu);
    assert.ok(
      outside.some((place) => place.name === signIn),
      'the global sign-in database is searched',
    );
    assert.deepEqual(
      outside.flatMap((place) => place.emails),
      [],
      'emails outside the EU',
    );
    assert.deepEqual(
      outside.flatMap((place) => place.addresses),
      [],
      "this computer's IP address outside the EU",
    );
  });

  test('EU: the global sign-in database knows people only by id', async () => {
    const [row] = await select(
      signIn,
      `SELECT (SELECT COUNT(*) FROM "user") AS "users",
        (SELECT COUNT(*) FROM "user" WHERE name<>'' OR email<>id OR image IS NOT NULL) AS "named",
        (SELECT COUNT(*) FROM session WHERE ipAddress IS NOT NULL OR userAgent IS NOT NULL) AS "sessions with an address or browser",
        (SELECT COUNT(*) FROM account) AS "provider accounts",
        (SELECT COUNT(*) FROM verification) AS "verifications",
        (SELECT COUNT(*) FROM rateLimit WHERE length(key)<>43 OR key GLOB '*[^A-Za-z0-9_-]*' OR id<>key) AS "limits that aren't a hash"`,
    );
    const { users, ...personal } = row;
    assert.ok(users > 0, 'it has the stand-ins of people signed in now');
    for (const [what, count] of Object.entries(personal)) assert.equal(count, 0, what);
  });

  test('EU: nobody is left in one sign-in database after leaving the other', async () => {
    const first = await alone();
    // Someone may be signing up or leaving right now: only those still alone a moment later count.
    const still = first.length ? new Set(await alone()) : new Set();
    assert.equal(first.filter((id) => still.has(id)).length, 0, 'people in only one of them');
  });
}
