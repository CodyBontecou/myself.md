// Put an account on the family beta allowlist (worker/cloud/beta.js), or take it off. Run by the
// owner against production, signed in to wrangler; nothing is printed but counts and ids.
//
//   node scripts/beta-allow.js add <account id> [--config wrangler.jsonc] [--dry-run]
//   node scripts/beta-allow.js remove <account id> [--config wrangler.jsonc] [--dry-run]
//   node scripts/beta-allow.js list [--config wrangler.jsonc]
//
// The owner's own account id is in their download (`account/account.json`), from Apps and storage
// on the web. Family members aren't added here: joining a listed organizer's family is enough.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
/** @param {string} name */
const flag = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const config = flag('--config') ?? 'wrangler.jsonc';
const dryRun = args.includes('--dry-run');
const [command, accountId] = args.filter(
  (arg, index) => !arg.startsWith('--') && !args[index - 1]?.startsWith('--config'),
);
const parsed = JSON.parse(
  readFileSync(config, 'utf8')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/,\s*([}\]])/g, '$1'),
);
const directory = parsed.d1_databases.find(
  (/** @type {{binding:string, database_name:string}} */ db) => db.binding === 'DIRECTORY',
)?.database_name;
if (!directory) throw new Error(`${config} has no DIRECTORY database`);

/** @param {string} sql */
function d1(sql) {
  const result = spawnSync(
    'node_modules/.bin/wrangler',
    ['d1', 'execute', directory, '--config', config, '--remote', '--json', '--command', sql],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) throw new Error(`wrangler d1 execute failed:\n${result.stderr}`);
  return JSON.parse(result.stdout)[0]?.results ?? [];
}

const id = /^[A-Za-z0-9_-]{8,64}$/;
if (command === 'list') {
  const rows = d1(
    `SELECT b.account_id, b.added, (SELECT COUNT(*) FROM family_members m JOIN families f ON f.family_id=m.family_id WHERE f.organizer=b.account_id) family_members FROM beta_accounts b ORDER BY b.added`,
  );
  console.log(JSON.stringify(rows, null, 2));
} else if ((command === 'add' || command === 'remove') && accountId && id.test(accountId)) {
  const sql =
    command === 'add'
      ? `INSERT INTO beta_accounts(account_id, added) SELECT account_id, ${Date.now()} FROM cloud_accounts WHERE account_id='${accountId}' ON CONFLICT(account_id) DO NOTHING`
      : `DELETE FROM beta_accounts WHERE account_id='${accountId}'`;
  if (dryRun) console.log(`dry run, ${directory}: ${sql}`);
  else {
    d1(sql);
    const [row] = d1(
      `SELECT EXISTS(SELECT 1 FROM cloud_accounts WHERE account_id='${accountId}') known, EXISTS(SELECT 1 FROM beta_accounts WHERE account_id='${accountId}') listed`,
    );
    console.log(JSON.stringify({ account: accountId, ...row }));
    if (command === 'add' && !row?.listed) {
      console.error('Not added: no myself.md Cloud account has that id.');
      process.exit(1);
    }
  }
} else {
  console.error(
    'usage: node scripts/beta-allow.js add|remove <account id> | list [--config <file>] [--dry-run]',
  );
  process.exit(2);
}
