// The family beta release (docs/cloud/beta-runbook.md): every step the runbook names, for
// production or for a throwaway rehearsal Worker. Each step is idempotent, timed, and appends a
// receipt to .local/beta-release/<target>/receipts.json. Values of secrets and people's details are
// never printed.
//
//   node scripts/beta-release.js <step> --target rehearsal|production [--yes] [--commit <sha>]
//                                [--release beta|apps|hosts] [--apps <ids>] [--secrets-file <path>]
//
// Production: a step that writes runs only with --yes; without it, it prints what it would do.
// Steps, in runbook order: rehearsal-setup (rehearsal only), preflight, live-diff, resources,
// schema, secrets, copy, deploy, copy, smoke, scrub; rollback and teardown (rehearsal only) on
// their own.
//
// --release apps (2026-12-25): the release after the beta, the sign-in fixes plus Whereday and
// screentime.md. Production then runs a commit exactly (3ef2aa3a is b71c642), so the release is
// that commit's reviewed git diff: preflight, deploy, smoke, schema --apps, verify; `revert` takes
// the apps back out and rolls back to the version preflight saved (no Durable Object migration
// in between, so `wrangler rollback` works). Its state is kept apart from the beta's.
//
// --release hosts (2026-12-26): cloud.healthmd.app on the same Worker (docs/cloud/hosts.md). The
// frozen `cloud` commit's wrangler.jsonc lists the host in HOSTS and as a custom domain. Order:
// preflight, schema (IF NOT EXISTS tables and the host's sign-in rows: harmless to the live
// version), deploy (with --secrets-file: the Health.md sign-in clients, HEALTHMD_* keys only),
// smoke on both hosts, verify:production on both. `revert` rolls back to the version preflight
// saved and takes the custom domain off again (a rollback doesn't remove it), so the old
// version never answers as cloud.healthmd.app. No Durable Object migration, no secret removed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cloudAppClients, cloudAppClientsSql } from '../server/cloud-app-clients.js';
import { hostClientsSql } from '../server/host-clients.js';
import { namesProductionHost, parseHosts } from '../server/hosts.js';
import { copyPeople, scrubGlobal, wranglerD1 } from './identity-split-data.js';

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    target: { type: 'string' },
    yes: { type: 'boolean', default: false },
    commit: { type: 'string' },
    release: { type: 'string', default: 'beta' },
    // --release hosts: a JSON file of HEALTHMD_* sign-in secrets, passed to `wrangler deploy`.
    'secrets-file': { type: 'string' },
    // App clients to register (schema) or take back (apps-remove); Health.md first (2026-12-24).
    apps: { type: 'string', default: 'healthmd-phone' },
    name: { type: 'string', default: 'myself-md-rehearsal' },
    'live-bundle': {
      type: 'string',
      // Downloaded read-only from production (version 8998c751) before the 2026-12-25 release.
      default: '.local/beta-release/production/live-8998c751/index.js',
    },
    'live-assets': { type: 'string', default: '../myself.md/.local/native-auth-release/assets' },
    'live-config': {
      type: 'string',
      default: '../myself.md/.local/native-auth-release/wrangler.json',
    },
  },
});
const step = positionals[0];
const release = String(options.release);
assert.ok(['beta', 'apps', 'hosts'].includes(release), '--release beta|apps|hosts');
const target = options.target;
assert.ok(target === 'production' || target === 'rehearsal', '--target production|rehearsal');
const production = target === 'production';
/** The live version the runbook was written against (the last scoped release, 2026-11-11). */
// Production since the family beta release (2026-12-25); the beta's own preflight expected 8998c751.
// The hosts releases (2026-12-26): d5600959 (cb4db63, from the apps release 9eb683a5), 99efbd1c
// (3c654ae: /login brand, public-site redirects), 5e436187 (ac2c09e: leaving the preview, Health.md
// preview, providers and icons), 4d5c497f (db3d4f9: Health.md hosts show Health.md only), bd74a2ab
// (dcb57da: no analytics on Health.md hosts), 63412435 (0a58502: assistant tools withheld and the
// parental notice in Health.md's words on Health.md hosts), 0819eda9 (c0a78ef: the Health.md
// parental notice names only Health.md), 0db035b7 (b4b5f4e: Health.md's GitHub sign-in secret),
// aae67dcb (4bdef54: faster Health.md web load, #269), e51f563a (a219c9b: Health.md's name on the
// consent page and MCP tools, #270), 3a2d9ca8 (05a1138: web follow-ups, #272),
// 182a6437 (44aee12: get_cloud_apps lists missing days, #275), 5daea971 (bf903fe: sealed values
// for daily series, backfill dry, #274), f5d57950 (81674eb: sealed-value backfill on, #279),
// 800d21ab (f30cb6b: only Health.md's tools on Health.md hosts, #276), 01916977 (b0f78d7: sign-in
// caches resource rows and signing keys, #277), c6058040 (50e0247: healthmd_* tool names and
// Health.md's own deletion notice, #281), a7858533 (067fc78: Smart Placement, #280; it chose DFW
// and slowed sign-in, so rolled back to c6058040), 63d22bfc (599195b: placement off, #286),
// 62c65d78 (b37812e: sealed values state log and one-file retry, #289), 06455010 (c729f2a, on
// b37812e: retry of the one unsealed sealed-values file, #290),
// 86eb80c7 (92d0b3f: no operator tools on Health.md hosts, #288),
// a54b3bb7 (271a6c6: no get_cloud_job on Health.md hosts, #294),
// fea8604d (a969289: the sign-in Worker's code and tooling, not bound yet, #295),
// ec2f537a (b2417b7: health explorer and the Plain note look, #292); the next one starts from
// ec2f537a.
const expectedLiveVersion =
  release === 'hosts'
    ? 'ec2f537a-cf48-49d4-907d-741bb45efa98'
    : '3ef2aa3a-4420-4413-84be-f434ee2f8c88';
/** Apps that join the beta now (owner, 2026-12-24): Health.md first; Whereday a week later. */
const betaApps = new Set(String(options.apps).split(','));
assert.ok(
  [...betaApps].every((id) => cloudAppClients.some((c) => c.clientId === id)),
  `--apps lists known app clients: ${cloudAppClients.map((c) => c.clientId)}`,
);

const directory = resolve('.local/beta-release', production ? target : String(options.name));
mkdirSync(directory, { recursive: true, mode: 0o700 });
const configPath = join(directory, 'wrangler.json');
const statePath = join(directory, 'state.json');
/** @type {Record<string, any>} */
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2), { mode: 0o600 });
/** This release's own state: the beta's at the top level, as it ran; a later one under `runs`. */
const run = release === 'beta' ? state : ((state.runs ??= {})[release] ??= {});

/** A SQL literal. @param {unknown} value */
function lit(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return String(value);
  return `'${String(value).replaceAll("'", "''")}'`;
}

/** @param {string} path */
function jsonc(path) {
  return JSON.parse(
    readFileSync(path, 'utf8')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,\s*([}\]])/g, '$1'),
  );
}
const base = jsonc('wrangler.jsonc');
const rehearsalName = String(options.name);
assert.match(rehearsalName, /^myself-md-rehearsal(-[a-z0-9]+)?$/, '--name myself-md-rehearsal[-x]');
const origin = production ? base.vars.PUBLIC_URL : `https://${rehearsalName}.costream.workers.dev`;
assert.ok(production || !origin.includes('myself.md/'), 'the rehearsal never uses myself.md');
/** A production name, or its rehearsal twin. @param {string} name */
const named = (name) => (production ? name : name.replace(/^myself-md/, rehearsalName));
const names = {
  identity: named('myself-md-identity'),
  people: named('myself-md-identity-eu'),
  directory: named('myself-md-directory'),
  analytics: named('myself-md-analytics'),
};

// The sign-in Worker (docs/cloud/sign-in-worker.md): on when wrangler.jsonc binds AUTH_SERVICE.
// wrangler.auth.jsonc holds its own settings (placement, databases, required secrets); its
// variables are the main Worker's. The rehearsal deploys its own twin and deletes it at teardown.
const authBinding = (base.services ?? []).find(
  (/** @type {{binding:string}} */ s) => s.binding === 'AUTH_SERVICE',
);
const authBase = jsonc('wrangler.auth.jsonc');
const authName = production ? String(authBase.name) : `${rehearsalName}-auth`;
const authConfigPath = join(directory, 'wrangler.auth.json');
/** Secrets the sign-in Worker needs besides the optional HEALTHMD_* ones. Never CLOUD_MASTER_KEY. */
const authSecrets = /** @type {string[]} */ (authBase.secrets.required);
assert.ok(!authSecrets.includes('CLOUD_MASTER_KEY'), 'sign-in never holds CLOUD_MASTER_KEY');

/** @param {string[]} args @param {{config?:string|null, input?:string}} [opts] */
function wrangler(args, opts = {}) {
  const config = opts.config === undefined ? configPath : opts.config;
  return execFileSync(
    resolve('node_modules/.bin/wrangler'),
    [...args, ...(config ? ['--config', config] : [])],
    {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
      ...(opts.input ? { input: opts.input } : {}),
    },
  );
}

/** Write steps on production need --yes; without it they only say what they'd do.
 * @param {string} what @param {() => unknown} action */
function writes(what, action) {
  if (production && !options.yes) {
    console.log(`would: ${what}`);
    return null;
  }
  console.log(`do: ${what}`);
  return action();
}

/** @param {string} database @param {string} sql */
function d1(database, sql) {
  const file = join(directory, 'statement.sql');
  writeFileSync(file, sql, { mode: 0o600 });
  return wrangler(['d1', 'execute', database, '--remote', '--yes', '--file', file]);
}
/** @param {string} database @param {string} sql @returns {Record<string, any>[]} */
function query(database, sql) {
  return JSON.parse(
    wrangler(['d1', 'execute', database, '--remote', '--json', '--command', sql]),
  )[0].results;
}
/** @param {string} database @param {string} table */
const hasTable = (database, table) =>
  query(database, `SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`).length >
  0;
/** @param {string} database @param {string} table */
const count = (database, table) =>
  hasTable(database, table)
    ? Number(query(database, `SELECT COUNT(*) n FROM "${table}"`)[0]?.n ?? 0)
    : 0;

/** The D1 databases of the account, by name. @returns {Map<string, {uuid:string, jurisdiction?:string}>} */
function databases() {
  const list = JSON.parse(wrangler(['d1', 'list', '--json'], { config: null }));
  return new Map(list.map((/** @type {any} */ d) => [d.name, d]));
}
/** @param {string} name @param {boolean} eu */
function ensureDatabase(name, eu) {
  const known = databases().get(name);
  if (known) return known.uuid;
  // Where production's twin runs, so a rehearsal's sign-in timings mean something (2026-12-28).
  const location = name.endsWith('-identity-eu')
    ? 'eeur'
    : /-(identity|directory)$/.test(name)
      ? 'weur'
      : name.endsWith('-analytics')
        ? 'enam'
        : null;
  writes(`create D1 ${name}${eu ? ' (EU jurisdiction)' : ''}`, () =>
    wrangler(
      [
        'd1',
        'create',
        name,
        ...(eu ? ['--jurisdiction', 'eu'] : []),
        ...(location ? ['--location', location] : []),
      ],
      { config: null },
    ),
  );
  return databases().get(name)?.uuid ?? 'not-created-yet';
}
/** @param {string} name @param {boolean} eu */
function ensureBucket(name, eu) {
  const listed = wrangler(['r2', 'bucket', 'list', ...(eu ? ['--jurisdiction', 'eu'] : [])], {
    config: null,
  });
  if (listed.includes(`name:           ${name}\n`) || listed.split(/\s+/).includes(name)) return;
  writes(`create R2 bucket ${name}${eu ? ' (EU jurisdiction)' : ''}`, () =>
    wrangler(['r2', 'bucket', 'create', name, ...(eu ? ['--jurisdiction', 'eu'] : [])], {
      config: null,
    }),
  );
}

/** The config this release deploys: wrangler.jsonc plus the EU people database, or its rehearsal
 * twin (own Worker, databases and buckets; workers.dev only, no cron, no email). */
function writeConfig() {
  const config = structuredClone(base);
  config.main = resolve('worker/index.js');
  config.assets.directory = resolve('dashboard/dist');
  config.alias = Object.fromEntries(
    Object.entries(config.alias ?? {}).map(([key, path]) => [key, resolve(String(path))]),
  );
  for (const database of config.d1_databases)
    if (database.migrations_dir) database.migrations_dir = resolve(database.migrations_dir);
  if (!production) {
    config.name = rehearsalName;
    delete config.routes;
    delete config.triggers;
    delete config.send_email;
    config.workers_dev = true;
    for (const key of ['PUBLIC_URL', 'AUTH_ORIGIN']) config.vars[key] = origin;
    for (const key of ['OAUTH_ISSUER', 'ACCOUNT_NAMESPACE'])
      config.vars[key] = `${origin}/auth/realms/myselfmd`;
    // No second host: production's HOSTS names cloud.healthmd.app, which a rehearsal never serves,
    // and a production name would switch off its test gates (docs/cloud/hosts.md).
    config.vars.HOSTS = '';
    config.vars.PUBLIC_URL_ALIASES = '';
    config.vars.IOS_APP_ID = '';
    config.vars.ANALYTICS_OPERATOR_GITHUB_ID = '';
    config.vars.GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT = '';
    for (const database of config.d1_databases) {
      database.database_name = named(database.database_name);
      database.database_id = state.ids?.[database.database_name] ?? 'not-created-yet';
    }
    for (const bucket of config.r2_buckets) bucket.bucket_name = named(bucket.bucket_name);
  }
  // wrangler.jsonc binds production's EU database since the release; this config names its own.
  // A checkout that has no saved state (a new worktree) uses production's id from wrangler.jsonc.
  const bound = production
    ? base.d1_databases.find((/** @type {{binding:string}} */ d) => d.binding === 'IDENTITY_EU')
    : undefined;
  config.d1_databases = config.d1_databases.filter(
    (/** @type {{binding:string}} */ d) => d.binding !== 'IDENTITY_EU',
  );
  config.d1_databases.push({
    binding: 'IDENTITY_EU',
    database_name: names.people,
    database_id: state.ids?.[names.people] ?? bound?.database_id ?? 'not-created-yet',
  });
  if (!production)
    assert.ok(!namesProductionHost(config.vars), 'the rehearsal names no production host');
  for (const service of config.services ?? [])
    if (service.binding === 'AUTH_SERVICE') service.service = authName;
  writeFileSync(configPath, JSON.stringify(config, null, 2));
  return config;
}

/** The sign-in Worker's config: wrangler.auth.jsonc with the main Worker's variables and its own
 * (or the rehearsal's) three databases. @param {{requireSecrets?: boolean}} [opts] */
function writeAuthConfig({ requireSecrets = true } = {}) {
  const main = writeConfig();
  const config = structuredClone(authBase);
  config.name = authName;
  config.main = resolve(String(authBase.main));
  config.alias = main.alias;
  config.vars = main.vars;
  const wanted = new Set(authBase.d1_databases.map((/** @type {any} */ d) => d.binding));
  config.d1_databases = main.d1_databases
    .filter((/** @type {any} */ d) => wanted.has(d.binding))
    .map((/** @type {any} */ { binding, database_name, database_id }) => ({
      binding,
      database_name,
      database_id,
    }));
  assert.equal(config.d1_databases.length, wanted.size, 'the sign-in databases are bound');
  // Before the owner has put its secrets, it can go up without them: nothing can reach it yet.
  if (!requireSecrets) delete config.secrets;
  writeFileSync(authConfigPath, JSON.stringify(config, null, 2));
  return config;
}

/** The sign-in Worker's live version, or null before its first deploy. */
function authLive() {
  if (!existsSync(authConfigPath)) writeAuthConfig({ requireSecrets: false });
  try {
    return liveVersion(authConfigPath).live;
  } catch {
    return null;
  }
}

/** Secret names the sign-in Worker still lacks (names only, never values). */
function authSecretsMissing() {
  writeAuthConfig({ requireSecrets: false });
  const listed = new Set(
    JSON.parse(wrangler(['secret', 'list', '--format', 'json'], { config: authConfigPath })).map(
      (/** @type {{name:string}} */ s) => s.name,
    ),
  );
  assert.ok(!listed.has('CLOUD_MASTER_KEY'), 'the sign-in Worker holds no CLOUD_MASTER_KEY');
  return authSecrets.filter((name) => !listed.has(name));
}

/** The rehearsal's sign-in secrets: the subset of its random ones that sign-in needs. */
function rehearsalAuthSecrets() {
  const all = JSON.parse(readFileSync(rehearsalSecrets(), 'utf8'));
  const path = join(directory, 'auth-secrets.json');
  writeFileSync(
    path,
    JSON.stringify(Object.fromEntries(authSecrets.map((name) => [name, all[name]])), null, 2),
    { mode: 0o600 },
  );
  return path;
}

/** Deploy the sign-in Worker; returns the version it replaced and the new one.
 * @param {string} secretsFile @param {string} message @param {boolean} requireSecrets */
function deployAuth(secretsFile, message, requireSecrets) {
  const before = authLive();
  writeAuthConfig({ requireSecrets });
  wrangler(
    [
      'deploy',
      ...(secretsFile && existsSync(secretsFile) ? ['--secrets-file', secretsFile] : []),
      '--message',
      message,
    ],
    { config: authConfigPath },
  );
  return { before, deployed: authLive() };
}

/** Secrets for the rehearsal: random, never production's; a throwaway Apple key so the sign-in
 * server starts. */
function rehearsalSecrets() {
  const path = join(directory, 'secrets.json');
  if (existsSync(path)) return path;
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  /** @type {Record<string, string>} */
  const value = Object.fromEntries(
    base.secrets.required.map((/** @type {string} */ key) => [key, 'rehearsal-disabled']),
  );
  Object.assign(value, {
    CLOUD_MASTER_KEY: randomBytes(32).toString('hex'),
    CLOUD_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    IDENTITY_SECRET: randomBytes(32).toString('base64url'),
    IMPORT_SECRET: randomBytes(32).toString('base64url'),
    APPLE_AUTH_PRIVATE_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    APPLE_IAP_PRIVATE_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    GOOGLE_SERVICE_ACCOUNT_JSON: '{}',
    APPLE_IAP_ROOT_CERTIFICATES_BASE64: '',
  });
  writeFileSync(path, JSON.stringify(value, null, 2), { mode: 0o600 });
  return path;
}

/** Fictional people for the rehearsal's "before" state, so copy, scrub and restore move rows. */
function seedPeople() {
  const now = Date.now();
  const rows = [1, 2, 3].flatMap((n) => [
    `INSERT OR IGNORE INTO "user"(id,name,email,"emailVerified","createdAt","updatedAt") VALUES('rehearsal-user-${n}','Fixture Person ${n}','fixture-${n}@example.invalid',1,${now},${now});`,
    `INSERT OR IGNORE INTO account(id,"accountId","providerId","userId","createdAt","updatedAt") VALUES('rehearsal-account-${n}','fixture-${n}','github','rehearsal-user-${n}',${now},${now});`,
    `INSERT OR IGNORE INTO session(id,"expiresAt",token,"createdAt","updatedAt","ipAddress","userAgent","userId") VALUES('rehearsal-session-${n}',${now + 86_400_000},'rehearsal-token-${n}',${now},${now},'192.0.2.${n}','Fixture browser','rehearsal-user-${n}');`,
  ]);
  d1(names.identity, rows.join('\n'));
}

/** Production's first-party clients (phone app, web dashboard), as they were before Cloud. */
function firstPartyClientsSql() {
  const now = new Date().toISOString();
  const resource = `${origin}/mcp`;
  return [
    `INSERT OR IGNORE INTO "oauthResource" ("id","identifier","name","customClaims","dpopBoundAccessTokensRequired","disabled","createdAt","updatedAt","policyVersion") VALUES ('rehearsal-resource-mcp',${lit(resource)},${lit(resource)},'null',0,0,${lit(now)},${lit(now)},1);`,
    ...[
      ['myselfmd-phone', 'myself.md', 'myselfmd://oauth', 'native'],
      ['myselfmd-dashboard', 'myself.md Dashboard', `${origin}/dashboard/callback`, 'web'],
    ].flatMap(([id, name, redirect, type]) => [
      `INSERT OR IGNORE INTO "oauthClient" ("id","clientId","name","disabled","skipConsent","enableEndSession","subjectType","scopes","clientCredentialsScopes","redirectUris","postLogoutRedirectUris","tokenEndpointAuthMethod","applicationType","grantTypes","responseTypes","requirePKCE","dpopBoundAccessTokens","createdAt","updatedAt") VALUES (${[
        lit(`rehearsal-${id}`),
        lit(String(id)),
        lit(String(name)),
        '0',
        '1',
        '1',
        lit('public'),
        lit('["openid","profile","email","myselfmd","offline_access"]'),
        lit('[]'),
        lit(JSON.stringify([redirect])),
        lit(JSON.stringify([`${origin}/`])),
        lit('none'),
        lit(String(type)),
        lit('["authorization_code","refresh_token"]'),
        lit('["code"]'),
        '1',
        '0',
        lit(now),
        lit(now),
      ].join(',')});`,
      `INSERT OR IGNORE INTO "oauthClientResource" ("id","clientId","resourceId","createdAt") VALUES (${lit(`rehearsal-${id}-mcp`)},${lit(String(id))},${lit(resource)},${lit(now)});`,
    ]),
  ].join('\n');
}

/** The live version and the one before it. @param {string} [config] @returns {{live:string|null, versions:any}} */
function liveVersion(config = configPath) {
  const status = JSON.parse(wrangler(['deployments', 'status', '--json'], { config }));
  const versions = status.versions ?? [];
  const full = versions.find((/** @type {any} */ v) => Number(v.percentage) === 100);
  return { live: full?.version_id ?? null, versions };
}

/** A bundle's own modules (esbuild's `// path` sections), dependencies left out. @param {string} bundle */
function ownCode(bundle) {
  let own = true;
  return bundle
    .split('\n')
    .filter((line) => {
      const section = line.match(/^\/\/ (\S+\.(?:js|mjs|cjs|ts|json))$/);
      if (section) own = !String(section[1]).includes('node_modules');
      return own;
    })
    .join('\n');
}
/** Quotes, dashes and escaped quotes compared alike. @param {string} text */
const normal = (text) =>
  text
    .replace(/\\u2019|’/g, "'")
    .replace(/\\u201[34]|[–—]/g, '-')
    .replace(/\\?"/g, '"');

/** @param {string} root @returns {string[]} */
function files(root) {
  return readdirSync(root).flatMap((name) => {
    const path = join(root, name);
    return statSync(path).isDirectory()
      ? files(path).map((child) => join(name, child))
      : [relative(root, path)];
  });
}

/** Every request the smoke test sends, none signed in; nothing is written.
 * @returns {Promise<Record<string, unknown>>} */
async function smoke(at = origin, clients = betaApps) {
  const issuer = `${at}/auth/realms/myselfmd`;
  /** @type {Record<string, unknown>} */
  const seen = {};
  // A deploy takes a while to reach every location: wait for ten answers in a row from the new
  // version (the old one has no /v1/connections), up to two minutes.
  const waitStarted = Date.now();
  for (let inRow = 0; inRow < 10;) {
    assert.ok(Date.now() - waitStarted < 120_000, 'the new version serves within two minutes');
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling, one request at a time
    const probe = await fetch(`${at}/v1/connections`, { method: 'POST' });
    inRow = probe.status === 401 ? inRow + 1 : 0;
  }
  seen.propagation_ms = Date.now() - waitStarted;
  const health = await fetch(`${at}/health`);
  assert.equal(health.status, 200, `health ${health.status}`);
  const discovery = /** @type {any} */ (
    await (await fetch(`${issuer}/.well-known/openid-configuration`)).json()
  );
  assert.equal(discovery.issuer, issuer, 'issuer');
  const connect = await fetch(`${at}/v1/connections`, { method: 'POST' });
  assert.equal(connect.status, 401, 'connect needs a sign-in');
  const apps = await fetch(`${at}/api/cloud/apps`);
  assert.equal(apps.status, 401, 'Cloud routes need a sign-in');
  const shaped = /** @type {any} */ (await apps.json());
  assert.match(String(shaped.error), /^[a-z][a-z0-9_]*$/, 'error shape: code');
  assert.equal(typeof shaped.message, 'string', 'error shape: message');
  const sweep = await fetch(`${at}/v1/ops/store-sweep`, { method: 'POST' });
  assert.equal(sweep.status, 404, 'the store sweep is off');
  for (const client of cloudAppClients.filter((c) => clients.has(c.clientId))) {
    const url = new URL(discovery.authorization_endpoint);
    url.search = String(
      new URLSearchParams({
        response_type: 'code',
        client_id: client.clientId,
        redirect_uri: client.redirectUri,
        scope: 'myselfmd.connect',
        resource: `${at}/v1`,
        code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
        code_challenge_method: 'S256',
        state: 'smoke',
      }),
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- one app client in the beta
    const start = await fetch(url, { redirect: 'manual', headers: { accept: 'text/html' } });
    seen[client.clientId] = start.status;
    assert.ok([302, 303].includes(start.status), `${client.clientId} can start a sign-in`);
    assert.doesNotMatch(String(start.headers.get('location')), /error=/, `${client.clientId}`);
  }
  return seen;
}

/** Copy people back from the EU database into the global one after a scrub, so the version
 * rolled back to (which reads the global one) finds them. UPDATE, never REPLACE: a replace would
 * delete the user row first and its cascades would remove tokens and consents. */
async function restorePeople() {
  const { query: q, execute } = wranglerD1(configPath);
  const users = await q(names.people)('SELECT id,name,email,image FROM "user"');
  const sessions = await q(names.people)('SELECT id,"ipAddress","userAgent" FROM session');
  const accounts = await q(names.people)('SELECT * FROM account');
  const statements = [
    ...users.map(
      (u) =>
        `UPDATE "user" SET name=${lit(u.name)}, email=${lit(u.email)}, image=${lit(u.image)} WHERE id=${lit(u.id)};`,
    ),
    ...sessions.map(
      (s) =>
        `UPDATE session SET "ipAddress"=${lit(s.ipAddress)}, "userAgent"=${lit(s.userAgent)} WHERE id=${lit(s.id)};`,
    ),
    ...accounts.map(
      (a) =>
        `INSERT OR IGNORE INTO account(${Object.keys(a)
          .map((k) => `"${k}"`)
          .join(',')}) VALUES(${Object.values(a).map(lit).join(',')});`,
    ),
  ];
  const batches = [];
  for (let i = 0; i < statements.length; i += 200) batches.push(statements.slice(i, i + 200));
  // One file per batch, in order.
  await batches.reduce(
    (previous, batch) => previous.then(() => execute(names.identity)(batch.join('\n'))),
    Promise.resolve(),
  );
  return { users: users.length, sessions: sessions.length, accounts: accounts.length };
}

/** Rollback for a later app: takes the --apps clients back out (their grants and tokens too). */
function removeApps() {
  assert.ok(!betaApps.has('healthmd-phone'), 'apps-remove never takes Health.md out');
  const ids = [...betaApps].map((id) => `'${id}'`).join(',');
  writes(`${names.identity}: remove the ${[...betaApps]} clients`, () =>
    d1(
      names.identity,
      [
        'oauthAccessToken',
        'oauthRefreshToken',
        'oauthConsent',
        'oauthClientResource',
        'oauthClient',
      ]
        .map((table) => `DELETE FROM "${table}" WHERE "clientId" IN (${ids});`)
        .join('\n'),
    ),
  );
  return { removed: [...betaApps] };
}

/** The Health.md sign-in secrets for the hosts release: a 0600 JSON file of HEALTHMD_* keys with
 * values, nothing else (never CLOUD_MASTER_KEY). Values are never printed. @returns {string} */
function healthmdSecretsFile() {
  const path = resolve(String(options['secrets-file'] ?? ''));
  assert.ok(options['secrets-file'] && existsSync(path), '--secrets-file <HEALTHMD_* json>');
  assert.equal(statSync(path).mode & 0o077, 0, 'the secrets file is readable by its owner only');
  const value = JSON.parse(readFileSync(path, 'utf8'));
  const keys = Object.keys(value);
  const allowed = new Set([
    'HEALTHMD_APPLE_AUTH_CLIENT_ID',
    'HEALTHMD_GITHUB_AUTH_CLIENT_ID',
    'HEALTHMD_GITHUB_AUTH_CLIENT_SECRET',
  ]);
  assert.ok(keys.length > 0, 'at least one Health.md sign-in secret');
  for (const key of keys) {
    assert.ok(allowed.has(key), `only Health.md sign-in secrets: ${key}`);
    assert.ok(typeof value[key] === 'string' && value[key].length > 0, `${key} has a value`);
  }
  // GitHub needs both halves, or neither (the login page then leaves GitHub out).
  assert.equal(
    keys.includes('HEALTHMD_GITHUB_AUTH_CLIENT_ID'),
    keys.includes('HEALTHMD_GITHUB_AUTH_CLIENT_SECRET'),
    'GitHub client id and secret together',
  );
  run.secretNames = keys;
  save();
  return path;
}

/** Take the second hosts' custom domains off this Worker (Cloudflare API, with wrangler's own
 * sign-in): after a rollback, the old version would answer them as the first host. */
async function removeHostDomains() {
  const config = writeConfig();
  const hostnames = parseHosts(
    String(config.vars.HOSTS),
    new URL(base.vars.OAUTH_ISSUER).pathname,
  ).hosts.map((host) => new URL(host.origin).hostname);
  if (!hostnames.length) return [];
  const token = wrangler(['auth', 'token'], { config: null }).trim().split('\n').pop() ?? '';
  const api = `https://api.cloudflare.com/client/v4/accounts/${base.account_id}/workers/domains`;
  const headers = { Authorization: `Bearer ${token}` };
  const listed = /** @type {any} */ (await (await fetch(api, { headers })).json());
  assert.ok(listed.success, 'listed the custom domains');
  const removed = [];
  for (const domain of listed.result)
    if (hostnames.includes(domain.hostname) && domain.service === config.name) {
      const answer = /** @type {any} */ (
        await (await fetch(`${api}/${domain.id}`, { method: 'DELETE', headers })).json()
      );
      assert.ok(answer.success !== false, `removed ${domain.hostname}`);
      removed.push(domain.hostname);
    }
  return removed;
}

/** @type {Record<string, () => unknown>} */
const steps = {
  // The hosts release's rehearsal "before": a throwaway Worker with its own databases, set up as
  // production is now, running this build (HOSTS blanked by writeConfig).
  'hosts-base': () => {
    assert.ok(!production && release === 'hosts', 'hosts rehearsal only');
    state.ids = {};
    for (const name of [names.identity, names.directory, names.analytics])
      state.ids[name] = ensureDatabase(name, false);
    state.ids[names.people] = ensureDatabase(names.people, true);
    ensureBucket(named('myself-md-exports'), false);
    ensureBucket(named('myself-md-cloud'), false);
    ensureBucket(named('myself-md-cloud-eu'), true);
    save();
    writeConfig();
    if (!hasTable(names.identity, 'user'))
      d1(names.identity, readFileSync('worker/identity.sql', 'utf8'));
    for (const file of ['reviewer-access.sql', 'account-login-ownership.sql'])
      d1(names.identity, readFileSync(join('worker/migrations', file), 'utf8'));
    d1(names.identity, firstPartyClientsSql());
    d1(names.people, readFileSync('worker/identity-people.sql', 'utf8'));
    d1(names.directory, readFileSync('worker/directory.sql', 'utf8'));
    wrangler(['d1', 'migrations', 'apply', names.analytics, '--remote']);
    execFileSync('npm', ['run', '-s', 'dashboard:build'], { stdio: 'ignore' });
    wrangler(['deploy', '--secrets-file', rehearsalSecrets(), '--message', 'hosts rehearsal base']);
    return { live: liveVersion().live };
  },

  // The sign-in Worker on its own, before the release that binds it: unreachable (no route, no
  // workers.dev address, nothing binds it yet), so the owner can put its secrets on it.
  'auth-base': () => {
    assert.ok(authBinding, 'wrangler.jsonc binds AUTH_SERVICE');
    return writes(`deploy ${authName} (unbound)`, () => {
      const result = deployAuth(
        production ? healthmdSecretsFile() : rehearsalAuthSecrets(),
        'sign-in Worker, not bound yet',
        false,
      );
      return { ...result, missing: production ? authSecretsMissing() : [] };
    });
  },

  'rehearsal-setup': () => {
    assert.ok(!production, 'rehearsal only');
    state.ids = {};
    for (const name of [names.identity, names.directory, names.analytics])
      state.ids[name] = ensureDatabase(name, false);
    ensureBucket(named('myself-md-exports'), false);
    save();
    writeConfig();
    // The "before": production's live bundle and config (the 2026-11-11 release), renamed.
    const live = JSON.parse(readFileSync(resolve(options['live-config']), 'utf8'));
    live.name = rehearsalName;
    live.main = resolve(options['live-bundle']);
    live.assets.directory = resolve(options['live-assets']);
    delete live.routes;
    delete live.triggers;
    delete live.send_email;
    live.workers_dev = true;
    live.migrations = base.migrations.filter((/** @type {any} */ m) => m.tag !== 'v4-cloud-store');
    for (const key of ['PUBLIC_URL', 'AUTH_ORIGIN']) live.vars[key] = origin;
    for (const key of ['OAUTH_ISSUER', 'ACCOUNT_NAMESPACE'])
      live.vars[key] = `${origin}/auth/realms/myselfmd`;
    live.vars.HOSTS = '';
    live.vars.PUBLIC_URL_ALIASES = '';
    for (const database of live.d1_databases) {
      database.database_name = named(database.database_name);
      database.database_id = state.ids[database.database_name];
    }
    for (const bucket of live.r2_buckets) bucket.bucket_name = named(bucket.bucket_name);
    assert.ok(
      !namesProductionHost(live.vars),
      "the rehearsal's before state names no production host",
    );
    const livePath = join(directory, 'live.json');
    writeFileSync(livePath, JSON.stringify(live, null, 2));
    wrangler(['deploy', '--secrets-file', rehearsalSecrets()], { config: livePath });
    // Production's databases as they are: sign-in, analytics, and the pre-Cloud directory.
    if (!hasTable(names.identity, 'user'))
      d1(names.identity, readFileSync('worker/identity.sql', 'utf8'));
    for (const file of ['reviewer-access.sql', 'account-login-ownership.sql'])
      d1(names.identity, readFileSync(join('worker/migrations', file), 'utf8'));
    d1(names.identity, firstPartyClientsSql());
    d1(
      names.directory,
      execFileSync('git', ['show', 'origin/main:worker/directory.sql'], { encoding: 'utf8' }),
    );
    wrangler(['d1', 'migrations', 'apply', names.analytics, '--remote']);
    seedPeople();
    return { live: liveVersion(livePath).live, ids: Object.keys(state.ids) };
  },

  preflight: () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const dirty = execFileSync(
      'git',
      ['status', '--porcelain', '--', 'worker', 'core', 'server', 'dashboard', 'wrangler.jsonc'],
      {
        encoding: 'utf8',
      },
    ).trim();
    assert.equal(dirty, '', 'no local changes to the shipped code');
    if (options.commit)
      execFileSync('git', [
        'diff',
        '--quiet',
        options.commit,
        'HEAD',
        '--',
        'worker',
        'core',
        'server',
        'dashboard',
        'wrangler.jsonc',
      ]);
    const whoami = wrangler(['whoami'], { config: null });
    assert.match(whoami, /logged in/i, 'wrangler is signed in');
    writeConfig();
    const { live, versions } = liveVersion();
    run.before = { live, versions, at: new Date().toISOString(), head };
    save();
    if (production)
      assert.equal(
        live,
        expectedLiveVersion,
        'production runs the release this runbook was checked against; STOP and tell the coordinator',
      );
    if (authBinding) {
      run.authBefore = authLive();
      save();
      if (production) {
        assert.ok(run.authBefore, `${authName} exists: run \`auth-base --yes\` first`);
        const missing = authSecretsMissing();
        assert.deepEqual(
          missing,
          [],
          `STOP: the owner puts these on ${authName} first: ${missing.map((name) => `wrangler secret put ${name} --name ${authName}`).join('; ')}`,
        );
      }
    }
    // Read-only counts that decide two steps: stores to sweep, families to backfill.
    const cloudAccounts = count(names.directory, 'cloud_accounts');
    const familyMembers = count(names.directory, 'family_members');
    run.before.counts = { cloudAccounts, familyMembers };
    save();
    if (release === 'beta')
      assert.equal(familyMembers, 0, 'no family members yet: the consent-gate backfill is a no-op');
    return { head, live, cloudAccounts, familyMembers };
  },

  // What production shows that the frozen build doesn't: every sentence of the live bundle's own
  // code, every route-like path, and every asset. Sentences the owner accepted are listed in
  // scripts/beta-live-accepted.json; anything else stops the release.
  'live-diff': () => {
    const out = join(directory, 'bundle');
    execFileSync('npm', ['run', '-s', 'dashboard:build'], { stdio: 'ignore' });
    wrangler(['deploy', '--dry-run', '--outdir', out], { config: 'wrangler.jsonc' });
    const live = ownCode(readFileSync(resolve(options['live-bundle']), 'utf8'));
    const frozen = normal(readFileSync(join(out, 'index.js'), 'utf8'));
    const accepted = new Set(
      JSON.parse(readFileSync('scripts/beta-live-accepted.json', 'utf8')).sentences,
    );
    const sentences = new Set(live.match(/[A-Z][a-z]+(?:[ ,][A-Za-z0-9'’,\-()]+){3,}[.!?]/g));
    const paths = new Set(live.match(/(?<=["'`])\/[a-z0-9._\-/]{3,}(?=["'`])/gi));
    const missing = [...sentences, ...paths].filter(
      (text) => !frozen.includes(normal(text)) && !accepted.has(text),
    );
    const frozenAssets = new Set(files(resolve('dashboard/dist')));
    const missingAssets = files(resolve(options['live-assets'])).filter(
      (file) => !frozenAssets.has(file),
    );
    writeFileSync(
      join(directory, 'live-diff.json'),
      JSON.stringify({ missing, missingAssets }, null, 2),
    );
    assert.deepEqual(
      { missing, missingAssets },
      { missing: [], missingAssets: [] },
      'the frozen build lacks something production has: STOP and tell the coordinator',
    );
    return { sentences: sentences.size, paths: paths.size, accepted: accepted.size };
  },

  resources: () => {
    state.ids ??= {};
    state.ids[names.people] = ensureDatabase(names.people, true);
    if (!production)
      for (const name of [names.identity, names.directory, names.analytics])
        state.ids[name] ??= ensureDatabase(name, false);
    const eu = databases().get(names.people);
    if (eu) assert.equal(eu.jurisdiction ?? 'eu', 'eu', `${names.people} is in the EU`);
    ensureBucket(named('myself-md-cloud'), false);
    ensureBucket(named('myself-md-cloud-eu'), true);
    save();
    writeConfig();
    return { people: state.ids[names.people] };
  },

  schema: () => {
    writes(`${names.directory}: worker/directory.sql (IF NOT EXISTS)`, () =>
      d1(names.directory, readFileSync('worker/directory.sql', 'utf8')),
    );
    writes(`${names.people}: worker/identity-people.sql (IF NOT EXISTS)`, () =>
      d1(names.people, readFileSync('worker/identity-people.sql', 'utf8')),
    );
    // Only the app clients in --apps (Health.md first, owner 2026-12-24).
    const sql = cloudAppClientsSql(origin)
      .split('\n')
      .filter(
        (line) =>
          !line.includes('oauthClient') || [...betaApps].some((id) => line.includes(`'${id}'`)),
      )
      .join('\n');
    writes(`${names.identity}: the /v1 resource and the ${[...betaApps]} client`, () =>
      d1(names.identity, sql),
    );
    // A second host's sign-in rows (server/host-clients.js), once production HOSTS lists it.
    // The rehearsal has none: writeConfig blanks its HOSTS.
    if (production)
      for (const host of parseHosts(base.vars.HOSTS, new URL(base.vars.OAUTH_ISSUER).pathname)
        .hosts)
        writes(`${names.identity}: sign-in rows for ${host.origin}`, () =>
          d1(names.identity, hostClientsSql(host.origin)),
        );
    return {
      consentGates: hasTable(names.directory, 'consent_gates'),
      betaAccounts: hasTable(names.directory, 'beta_accounts'),
    };
  },

  'apps-remove': () => removeApps(),

  secrets: () => {
    const listed = new Set(
      JSON.parse(wrangler(['secret', 'list', '--format', 'json'])).map(
        (/** @type {any} */ s) => s.name,
      ),
    );
    const missing = base.secrets.required.filter((/** @type {string} */ k) => !listed.has(k));
    if (!production) return { missing };
    const path = join(directory, 'new-secrets.json');
    // Only CLOUD_MASTER_KEY is new for the beta. It wraps every person's data key: back it up
    // (runbook), never regenerate it.
    assert.deepEqual(
      missing.filter((/** @type {string} */ k) => k !== 'CLOUD_MASTER_KEY'),
      [],
      'only CLOUD_MASTER_KEY may be missing',
    );
    if (missing.includes('CLOUD_MASTER_KEY') && !existsSync(path))
      writeFileSync(path, JSON.stringify({ CLOUD_MASTER_KEY: randomBytes(32).toString('hex') }), {
        mode: 0o600,
      });
    return { missing, newSecretsFile: missing.length ? relative('.', path) : null };
  },

  copy: () =>
    writes(`copy people ${names.identity} → ${names.people}`, async () => {
      const { query: q, execute } = wranglerD1(configPath);
      return copyPeople(q(names.identity), execute(names.people));
    }),

  deploy: () => {
    writeConfig();
    execFileSync('npm', ['run', '-s', 'dashboard:build'], { stdio: 'ignore' });
    // The beta added CLOUD_MASTER_KEY; the hosts release adds the Health.md sign-in clients
    // (HEALTHMD_* only: never CLOUD_MASTER_KEY or another existing secret); apps changed none.
    const secretsFile =
      release === 'hosts'
        ? production
          ? healthmdSecretsFile()
          : rehearsalSecrets()
        : release !== 'beta'
          ? ''
          : production
            ? join(directory, 'new-secrets.json')
            : rehearsalSecrets();
    return writes(
      `deploy ${base.name === 'myself-md' && production ? 'myself-md' : rehearsalName}`,
      () => {
        // The sign-in Worker goes first: the main Worker's AUTH_SERVICE binding names it.
        if (authBinding) {
          run.auth = deployAuth(
            production ? healthmdSecretsFile() : rehearsalAuthSecrets(),
            `sign-in ${run.before?.head?.slice(0, 7) ?? ''}`,
            true,
          );
          save();
        }
        wrangler([
          'deploy',
          ...(secretsFile && existsSync(secretsFile) ? ['--secrets-file', secretsFile] : []),
          '--message',
          `${release === 'beta' ? 'family beta' : `${release} release`} ${run.before?.head?.slice(0, 7) ?? ''}`,
        ]);
        run.deployed = liveVersion().live;
        save();
        return {
          version: run.deployed,
          rollbackTo: run.before?.live,
          ...(authBinding
            ? {
                signIn: {
                  worker: authName,
                  version: run.auth?.deployed,
                  rollbackTo: run.auth?.before ?? null,
                },
              }
            : {}),
        };
      },
    );
  },

  smoke: async () => {
    const tables = ['user', 'session', 'account', 'verification', 'rateLimit'];
    const before = Object.fromEntries(tables.map((t) => [t, count(names.people, t)]));
    const seen = await smoke();
    // The hosts release: each second host too, with the one app client it signs in (Health.md).
    if (release === 'hosts')
      for (const host of parseHosts(
        String(writeConfig().vars.HOSTS),
        new URL(base.vars.OAUTH_ISSUER).pathname,
      ).hosts)
        // oxlint-disable-next-line eslint/no-await-in-loop -- one host at a time
        seen[host.origin] = await smoke(host.origin, new Set(['healthmd-phone']));
    const after = Object.fromEntries(tables.map((t) => [t, count(names.people, t)]));
    assert.deepEqual(
      { ...after, rateLimit: 0 },
      { ...before, rateLimit: 0 },
      'the smoke test left no sign-in rows',
    );
    return { seen, before, after };
  },

  scrub: () =>
    writes(`scrub ${names.identity} to id-only stand-ins`, async () => {
      const { query: q, execute } = wranglerD1(configPath);
      await scrubGlobal(q(names.identity), q(names.people), execute(names.identity));
      return { users: count(names.identity, 'user'), accounts: count(names.identity, 'account') };
    }),

  // Back to the release that was live before. `wrangler rollback` refuses: the beta adds the
  // CloudStore Durable Object (migration v4-cloud-store), and a version from before it can't be
  // deployed again. So the saved live bundle goes up as a new version, with a stub CloudStore that
  // answers 503 and keeps every store's data for a later attempt. People go back into the global
  // sign-in database first (only needed after the scrub; harmless before).
  rollback: () =>
    writes(
      'restore people, then redeploy the saved live bundle with a CloudStore stub',
      async () => {
        const restored = await restorePeople();
        const folder = join(directory, 'rollback');
        mkdirSync(folder, { recursive: true });
        const bundle = join(folder, 'index.js');
        writeFileSync(
          bundle,
          `${readFileSync(resolve(options['live-bundle']), 'utf8')}
// Rollback stub (scripts/beta-release.js): the CloudStore class must still exist; its data stays.
class BetaRollbackCloudStore {
  async fetch() {
    return new Response('myself.md Cloud is not available right now.', { status: 503 });
  }
}
export { BetaRollbackCloudStore as CloudStore };
`,
        );
        const live = production
          ? JSON.parse(readFileSync(resolve(options['live-config']), 'utf8'))
          : JSON.parse(readFileSync(join(directory, 'live.json'), 'utf8'));
        live.main = bundle;
        live.assets.directory = resolve(options['live-assets']);
        live.migrations = base.migrations;
        live.durable_objects.bindings = [
          ...live.durable_objects.bindings.filter(
            (/** @type {any} */ b) => b.name !== 'CLOUD_STORES',
          ),
          { name: 'CLOUD_STORES', class_name: 'CloudStore' },
        ];
        const rollbackConfig = join(folder, 'wrangler.json');
        writeFileSync(rollbackConfig, JSON.stringify(live, null, 2));
        wrangler(['deploy', '--message', 'family beta rollback'], { config: rollbackConfig });
        return { restored, live: liveVersion().live };
      },
    ),

  // A later release's way back: the --apps clients out, then the version preflight saved.
  revert: () => {
    assert.notEqual(release, 'beta', 'the beta goes back with rollback');
    const to = run.before?.live;
    assert.ok(to, 'preflight saved the version to go back to');
    const removed = release === 'hosts' ? [] : removeApps();
    return writes(`roll ${production ? 'myself-md' : rehearsalName} back to ${to}`, async () => {
      wrangler(['rollback', to, '--message', `${release} release revert`, '--yes']);
      const live = liveVersion().live;
      assert.equal(live, to, 'the saved version serves again');
      // The sign-in Worker back to the version preflight saved; on its first release there is
      // none, and the old main version doesn't bind it, so nothing reaches it.
      let signIn = null;
      if (authBinding && run.auth?.before) {
        wrangler(['rollback', run.auth.before, '--message', `${release} release revert`, '--yes'], {
          config: authConfigPath,
        });
        signIn = authLive();
        assert.equal(signIn, run.auth.before, 'the sign-in Worker serves its saved version');
      }
      // A rollback keeps the custom domains; the old version must not answer as the new host.
      const domains = release === 'hosts' ? await removeHostDomains() : [];
      return { removed, live, domains, signIn };
    });
  },

  teardown: () => {
    assert.ok(!production, 'rehearsal only');
    const out = [];
    out.push(
      wrangler(['delete', '--name', rehearsalName, '--force'], { config: null }).slice(-200),
    );
    try {
      out.push(wrangler(['delete', '--name', authName, '--force'], { config: null }).slice(-200));
    } catch (error) {
      out.push(`${authName}: ${String(/** @type {Error} */ (error).message).slice(0, 200)}`);
    }
    for (const name of [names.identity, names.people, names.directory, names.analytics])
      if (databases().has(name))
        out.push(wrangler(['d1', 'delete', name, '-y'], { config: null }).slice(-120));
    for (const [name, eu] of /** @type {[string, boolean][]} */ ([
      [named('myself-md-exports'), false],
      [named('myself-md-cloud'), false],
      [named('myself-md-cloud-eu'), true],
    ]))
      try {
        out.push(
          wrangler(['r2', 'bucket', 'delete', name, ...(eu ? ['--jurisdiction', 'eu'] : [])], {
            config: null,
          }).slice(-120),
        );
      } catch (error) {
        out.push(`${name}: ${String(/** @type {Error} */ (error).message).slice(0, 200)}`);
      }
    return out;
  },
};

assert.ok(step && Object.hasOwn(steps, step), `step: ${Object.keys(steps).join('|')}`);
const started = Date.now();
let result;
let error = null;
try {
  result = await steps[step]?.();
} catch (caught) {
  error = /** @type {Error} */ (caught);
}
const receipt = {
  step,
  target,
  at: new Date(started).toISOString(),
  ms: Date.now() - started,
  ok: error === null,
  result: result ?? null,
  error: error ? String(error.message).slice(0, 2000) : null,
};
const receiptsPath = join(directory, 'receipts.json');
const receipts = existsSync(receiptsPath) ? JSON.parse(readFileSync(receiptsPath, 'utf8')) : [];
receipts.push(receipt);
writeFileSync(receiptsPath, JSON.stringify(receipts, null, 2), { mode: 0o600 });
console.log(JSON.stringify(receipt, null, 2));
if (error) process.exit(1);
