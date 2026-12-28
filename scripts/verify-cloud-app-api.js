// End-to-end checks of the myself.md Cloud app API (docs/cloud/app-api.md) in local workerd:
// connect, upload, dedupe, promotion, rejections, transport errors, quota, reconnect, known,
// disconnect, isolation, encryption at rest and EU placement. Synthetic data only; fixture
// OAuth tokens and test purchases (ALLOW_HTTP_DEV=1). Writes timing numbers to .perf/.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve as absolutePath } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { chatgptMcpPath, chatgptToolNames } from '../server/chatgpt-tools.js';
import { cloudShaped } from '../worker/cloud/error-shape.js';

mkdirSync('.local', { recursive: true });
const directory = mkdtempSync(absolutePath('.local/cloud-api-test-'));
const state = join(directory, 'state');
const configPath = join(directory, 'wrangler.json');
const logPath = join(directory, 'runtime.log');
const output = openSync(logPath, 'a');

const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = await exportJWK(publicKey);
jwk.kid = 'fixture';
const identity = createServer((_req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ keys: [jwk] }));
});
identity.listen(0, '127.0.0.1');
await once(identity, 'listening');
const identityAddress = identity.address();
assert.ok(identityAddress && typeof identityAddress !== 'string');
const issuer = `http://127.0.0.1:${identityAddress.port}/auth/realms/myselfmd`;
const probe = createServer();
probe.listen(0, '127.0.0.1');
await once(probe, 'listening');
const probeAddress = probe.address();
assert.ok(probeAddress && typeof probeAddress !== 'string');
const port = probeAddress.port;
await new Promise((closed) => probe.close(closed));
const origin = `http://127.0.0.1:${port}`;
// One error shape (docs/cloud/api-routes.md#errors): every error answer from a Cloud route this
// suite gets, under /api/cloud/ and the /v1 app API, is checked on the way.
/** @type {Map<string, number>} code → answers */
const errorCodes = new Map();
const plainFetch = globalThis.fetch;
/** @param {string|URL|Request} input @param {RequestInit} [init] @returns {Promise<Response>} */
globalThis.fetch = async (input, init) => {
  /** @type {Response} */
  const response = await plainFetch(input, init);
  const url = new URL(input instanceof Request ? input.url : String(input));
  const cloudApp = /^\/v1\/(connections|connection|ingest)(\/|$)/.test(url.pathname);
  if (url.origin === origin && response.status >= 400 && (cloudShaped(url.pathname) || cloudApp)) {
    const body = /** @type {any} */ (
      await response
        .clone()
        .json()
        .catch(() => null)
    );
    const where = `${init?.method ?? 'GET'} ${url.pathname} ${response.status}`;
    assert.match(String(body?.error), /^[a-z][a-z0-9_]*$/, `${where}: error is a code`);
    // The app API's upload refusals are the frozen `myselfmd.transport_error` v1 body (app-api.md):
    // apps key off `error` and show text for `reason`; everything else has a message.
    const text = body?.schema === 'myselfmd.transport_error' ? body.reason : body?.message;
    assert.equal(typeof text, 'string', `${where}: a message (or a transport reason)`);
    assert.ok(String(text).trim(), `${where}: a message`);
    errorCodes.set(body.error, (errorCodes.get(body.error) ?? 0) + 1);
  }
  return response;
};
const namespace = 'https://myself.example/auth/realms/test';

const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/,\s*([}\]])/g, '$1'));
// Sign-in in-process here: the sign-in Worker path has its own check (verify-sign-in-worker.js).
delete config.services;
// Production binds IDENTITY_EU; this local run starts global-only unless it sets the split up itself.
config.d1_databases = config.d1_databases.filter(
  (/** @type {{binding:string}} */ d) => d.binding !== 'IDENTITY_EU',
);
config.main = absolutePath('worker/index.js');
config.alias['node-fetch'] = absolutePath('worker/node-fetch.js');
config.assets.directory = absolutePath('dashboard/dist');
delete config.routes;
Object.assign(config.vars, {
  PUBLIC_URL: origin,
  PUBLIC_URL_ALIASES: '',
  // Production's second host (cloud.healthmd.app) isn't served by this local run.
  HOSTS: '',
  OAUTH_ISSUER: issuer,
  ACCOUNT_NAMESPACE: namespace,
  AUTH_ORIGIN: origin,
  ALLOW_HTTP_DEV: '1',
  IDENTITY_ENABLED: '0',
  CLOUD_TEST_QUOTA_BYTES: '600000',
  CLOUD_TEST_ROUTES: '1',
  // Opens the synthetic-only insight run; a var, as wrangler drops secrets production doesn't list.
  SYNTHETIC_LOGIN_ENABLED: '1',
  SYNTHETIC_PASSWORD: randomBytes(24).toString('hex'),
  MODEL_STAND_IN: '1',
  IN_APP_AGENT_ENABLED: '1',
  // The family beta's last day (worker/cloud/beta.js).
  CLOUD_BETA_UNTIL: '2099-12-31',
});
const importSecret = randomBytes(32).toString('hex');
const legacyKey = Buffer.from('a'.repeat(64), 'hex');
// Production has no insights queue yet; the staging one runs here, in local workerd.
config.queues = JSON.parse(
  readFileSync('wrangler.staging.jsonc', 'utf8')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/,\s*([}\]])/g, '$1'),
).queues;
writeFileSync(configPath, JSON.stringify(config));
writeFileSync(
  join(directory, '.dev.vars'),
  `IDENTITY_SECRET=fixture-secret-not-production\nCLOUD_ENCRYPTION_KEY=${'a'.repeat(64)}\nCLOUD_MASTER_KEY=${randomBytes(32).toString('hex')}\nIMPORT_SECRET=${importSecret}\n`,
  { mode: 0o600 },
);

/** @param {string[]} args */
async function wrangler(args) {
  const child = spawn(absolutePath('node_modules/.bin/wrangler'), args, {
    stdio: ['ignore', output, output],
  });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, readFileSync(logPath, 'utf8').slice(-4000));
}

/** @type {import('node:child_process').ChildProcess|null} */
let worker = null;
const timings = /** @type {Record<string, number[]>} */ ({});
let passed = false;

try {
  await wrangler([
    'd1',
    'execute',
    'myself-md-directory',
    '--config',
    configPath,
    '--local',
    '--persist-to',
    state,
    '--file',
    absolutePath('worker/directory.sql'),
  ]);
  // The account Durable Object (MCP) also reads the analytics and identity databases.
  for (const [database, file] of [
    ['myself-md-analytics', 'worker/analytics-migrations/0001_events.sql'],
    ['myself-md-identity', 'worker/identity.sql'],
  ])
    // Sequential: wrangler's local D1 doesn't take concurrent writers to one state folder.
    // oxlint-disable-next-line no-await-in-loop
    await wrangler([
      'd1',
      'execute',
      /** @type {string} */ (database),
      '--config',
      configPath,
      '--local',
      '--persist-to',
      state,
      '--file',
      absolutePath(/** @type {string} */ (file)),
    ]);
  worker = spawn(
    absolutePath('node_modules/.bin/wrangler'),
    ['dev', '--config', configPath, '--port', String(port), '--persist-to', state],
    { stdio: ['ignore', output, output] },
  );
  await ready(300);

  // ------------------------------------------------------------ connect
  const healthToken = await accessToken('person-a', 'healthmd-phone');
  assert.equal((await connect(null, healthConnect())).status, 401);
  assert.equal(
    (await connect(await accessToken('person-a', 'healthmd-phone', 'myselfmd'), healthConnect()))
      .status,
    401,
    'the myselfmd.connect scope is required',
  );
  assert.equal(
    (await connect(await accessToken('person-a', 'myselfmd-dashboard'), healthConnect())).status,
    401,
    'only app clients may connect',
  );
  assert.equal(
    (await connect(await accessToken('person-a', 'whereday-phone'), healthConnect())).status,
    409,
    'the body app must match the client',
  );
  const wrongProduct = await connect(
    healthToken,
    healthConnect({ purchase: testPurchase('com.bontecou.isome.lifetime', 'x1') }),
  );
  assert.equal(wrongProduct.status, 402, "another app's product doesn't count");
  const expired = await connect(
    healthToken,
    healthConnect({
      purchase: testPurchase('com.codybontecou.obsidianhealth.pro.weekly', 'x2', Date.now() - 1),
    }),
  );
  assert.equal(expired.status, 402, 'an expired subscription is refused');
  assert.equal((await connect(healthToken, { app: 'health_md' })).status, 400);

  const connected = await connect(healthToken, healthConnect());
  assert.equal(connected.status, 201, JSON.stringify(connected.value));
  const health = /** @type {any} */ (connected.value);
  assert.match(health.upload_credential, /^mup_[A-Za-z0-9_-]{43}$/);
  assert.equal(health.idle_expiry_days, 30);
  assert.equal(health.status.plan.tier, 'included');
  assert.equal(health.status.plan.source_app, 'health_md');
  assert.equal(health.status.app_purchase.verified, true);
  assert.equal(health.status.storage.used_bytes, 0);
  assert.equal(health.status.connection.device_name, 'Fixture iPhone');

  // The same purchase can't be bound to another account.
  const stolen = await connect(await accessToken('person-z', 'healthmd-phone'), healthConnect());
  assert.equal(stolen.status, 402);

  // The family beta allowlist (worker/cloud/beta.js): an account in beta_accounts connects an app
  // without a valid purchase, as a beta plan that ends with CLOUD_BETA_UNTIL.
  const betaFirst = await connect(
    await accessToken('person-beta', 'healthmd-phone'),
    healthConnect({ purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', 'b0') }),
  );
  assert.equal(betaFirst.status, 201, 'a fixture account, made with a valid purchase');
  const betaToken = await accessToken('person-beta', 'whereday-phone');
  const notThisApp = healthConnect({
    app: 'whereday',
    purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', 'b1'),
  });
  assert.equal((await connect(betaToken, notThisApp)).status, 402, 'not on the list: refused');
  await wrangler([
    'd1',
    'execute',
    'myself-md-directory',
    '--config',
    configPath,
    '--local',
    '--persist-to',
    state,
    '--command',
    `INSERT INTO beta_accounts(account_id, added) SELECT account_id, 0 FROM cloud_accounts WHERE subject='${namespace}|person-beta'`,
  ]);
  const beta = await connect(betaToken, notThisApp);
  assert.equal(beta.status, 201, JSON.stringify(beta.value));
  const betaStatus = /** @type {any} */ (beta.value).status;
  assert.equal(betaStatus.app_purchase.verified, true);
  assert.equal(
    betaStatus.app_purchase.expires_at,
    '2100-01-01T00:00:00.000Z',
    'ends with the beta',
  );
  // Listed, but with a store purchase too: the plan rests on the purchase, not on the beta.
  const boughtPlan = (
    await bearer('/api/cloud/apps', await dashboardToken('person-beta', 'myselfmd-dashboard'))
  ).value.plan;
  assert.deepEqual(
    [boughtPlan.active, boughtPlan.source_app, boughtPlan.beta_until],
    [true, 'health_md', null],
    'a listed person who bought an app reads as included with that purchase',
  );
  // A listed account has the beta plan before any app connects (the owner's first sign-in on
  // 2026-12-25 showed "0 MB of 0 MB"). Setting a name makes the account without a purchase.
  const betaWeb = await dashboardToken('person-beta-web', 'myselfmd-dashboard');
  const named = await fetch(`${origin}/api/cloud/profile`, {
    method: 'PUT',
    headers: { Authorization: betaWeb, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Beta Web' }),
  });
  assert.equal(named.status, 200, await named.text());
  const unlisted = (await bearer('/api/cloud/apps', betaWeb)).value.plan;
  assert.deepEqual(
    [unlisted.active, unlisted.quota_bytes, unlisted.beta_until],
    [false, 0, null],
    'not listed: no plan',
  );
  await wrangler([
    'd1',
    'execute',
    'myself-md-directory',
    '--config',
    configPath,
    '--local',
    '--persist-to',
    state,
    '--command',
    `INSERT INTO beta_accounts(account_id, added) SELECT account_id, 0 FROM cloud_accounts WHERE subject='${namespace}|person-beta-web'`,
  ]);
  const listed = (await bearer('/api/cloud/apps', betaWeb)).value.plan;
  assert.deepEqual(
    [listed.tier, listed.active, listed.quota_bytes, listed.beta_until],
    ['included', true, 600000, '2099-12-31'],
    'listed: the beta plan and its quota before the first connect',
  );

  // ------------------------------------------------------------ upload and promotion
  const day = syntheticHealthDay('2026-03-15', 1);
  const first = await upload(health.upload_credential, healthManifest(day, '2026-03-15'), day);
  assert.equal(first.status, 200);
  assert.equal(first.value.outcome, 'accepted', JSON.stringify(first.value));
  assert.equal(first.value.stored.revision_id, sha(day));
  assert.deepEqual(first.value.partition.authoritative, {
    revision_id: sha(day),
    completeness: { type: 'complete' },
  });
  assert.ok(first.timing.includes('commit;dur='), 'Server-Timing names each stage');
  const repeat = await upload(health.upload_credential, healthManifest(day, '2026-03-15'), day);
  assert.equal(repeat.text, first.text, 'a repeat returns a byte-identical receipt');
  assert.equal((await status(health.upload_credential)).value.storage.used_bytes, day.length);

  const partialDay = syntheticHealthDay('2026-03-15', 2);
  const partial = await upload(
    health.upload_credential,
    healthManifest(partialDay, '2026-03-15', {
      type: 'partial',
      finalized: true,
      covered_owner_dates: ['2026-03-15'],
    }),
    partialDay,
  );
  assert.equal(partial.value.outcome, 'accepted');
  assert.equal(
    partial.value.partition.authoritative.revision_id,
    sha(day),
    'a partial never displaces a complete revision',
  );
  // Keep only the latest upload of a day: a partial that arrives after the complete one is
  // replaced at once, so nothing of it stays.
  assert.equal(partial.value.partition.partial_revision_present, false);
  assert.equal((await status(health.upload_credential)).value.storage.used_bytes, day.length);
  const newer = syntheticHealthDay('2026-03-15', 3);
  const replaced = await upload(
    health.upload_credential,
    healthManifest(newer, '2026-03-15'),
    newer,
  );
  assert.equal(replaced.value.partition.authoritative.revision_id, sha(newer));

  // ------------------------------------------------------------ same-day re-sends
  // An automation's newer upload of a day replaces its earlier partial: the earlier file and its
  // index rows go, known still answers true, and re-sending those bytes stores nothing.
  const sameDay = await connected201(await accessToken('person-same-day', 'healthmd-phone'), {
    ...healthConnect(),
    purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', 'same-day-1'),
  });
  const usedBeforeDay = (await status(sameDay.upload_credential)).value.storage.used_bytes;
  /** @param {number} variant */
  const todayPartial = (variant) => syntheticHealthDay('2026-03-17', variant);
  /** @param {Uint8Array} bytes */
  const sendPartial = (bytes) =>
    upload(
      sameDay.upload_credential,
      healthManifest(bytes, '2026-03-17', {
        type: 'partial',
        finalized: true,
        covered_owner_dates: ['2026-03-17'],
      }),
      bytes,
    );
  const morning = todayPartial(1);
  const noon = todayPartial(2);
  assert.equal((await sendPartial(morning)).value.outcome, 'accepted');
  assert.ok(
    (await owner(sameDay.upload_credential, 'recordsOfArtifact', [sha(morning)])).result.length > 0,
  );
  const second = await sendPartial(noon);
  assert.equal(second.value.partition.authoritative.revision_id, sha(noon));
  assert.equal(second.value.partition.partial_revision_present, true);
  assert.equal(
    (await status(sameDay.upload_credential)).value.storage.used_bytes,
    usedBeforeDay + noon.length,
    'the earlier partial no longer counts',
  );
  assert.deepEqual(
    (await owner(sameDay.upload_credential, 'recordsOfArtifact', [sha(morning)])).result,
    [],
    'its index rows are gone',
  );
  await seriesMatch(sameDay.upload_credential, 'after same-day pruning');
  const stillKnown = await request('/v1/ingest/known', sameDay.upload_credential, 'POST', {
    items: [{ artifact_kind: 'health_data_daily', owner_date: '2026-03-17', sha256: sha(morning) }],
  });
  assert.deepEqual(stillKnown.value.known, [true], 'known stays true, so the app stops sending');
  const resentPartial = await sendPartial(morning);
  assert.equal(resentPartial.value.outcome, 'accepted');
  assert.equal(
    resentPartial.value.partition.authoritative.revision_id,
    sha(noon),
    'not stored again',
  );
  assert.equal(
    (await status(sameDay.upload_credential)).value.storage.used_bytes,
    usedBeforeDay + noon.length,
  );
  const finished = todayPartial(3);
  const closing = await upload(
    sameDay.upload_credential,
    healthManifest(finished, '2026-03-17'),
    finished,
  );
  assert.equal(closing.value.partition.authoritative.revision_id, sha(finished));
  assert.equal(closing.value.partition.partial_revision_present, false);
  assert.equal(
    (await status(sameDay.upload_credential)).value.storage.used_bytes,
    usedBeforeDay + finished.length,
    'the complete day replaces the last partial',
  );

  // ------------------------------------------------------------ owner index (read-api.md)
  // The reference corpus file goes through the real ingest path; its records must carry the
  // record ids the Health.md reference reader produced for the same bytes.
  const corpusDay = readFileSync('scripts/fixtures/agent-data-records/corpus/daily.json');
  const reference = JSON.parse(
    readFileSync('scripts/fixtures/agent-data-records/expected.json', 'utf8'),
  )['daily.json'];
  const revisionBefore = (await owner(health.upload_credential, 'revision')).result;
  const corpusReceipt = await upload(
    health.upload_credential,
    healthManifest(corpusDay, '2026-04-01'),
    corpusDay,
  );
  assert.equal(corpusReceipt.value.outcome, 'accepted', JSON.stringify(corpusReceipt.value));
  assert.ok(corpusReceipt.timing.includes('index;dur='), 'indexing is timed');
  assert.notEqual((await owner(health.upload_credential, 'revision')).result, revisionBefore);
  const corpusRecords = (
    await owner(health.upload_credential, 'recordsOfArtifact', [sha(corpusDay)])
  ).result;
  assert.deepEqual(
    sortedCopy(corpusRecords.map((/** @type {any} */ r) => r.record_id)),
    sortedCopy(reference.map((/** @type {any} */ r) => r.record_id)),
    'stored record ids match the reference reader',
  );
  const steps = corpusRecords.find((/** @type {any} */ r) =>
    r.metric_ids.includes('healthmd.health_data#/activity/steps'),
  );
  assert.equal(steps.app, 'health_md');
  assert.equal(steps.owner_date, '2026-03-15');
  assert.equal(
    (await owner(health.upload_credential, 'readValue', [steps.record_id])).result,
    1234,
  );
  const chunk = (
    await owner(health.upload_credential, 'readArtifactChunk', [sha(corpusDay), 0, 64])
  ).result;
  assert.deepEqual(Buffer.from(chunk.base64, 'base64'), corpusDay.subarray(0, 64));
  const artifact = (await owner(health.upload_credential, 'getArtifact', [sha(corpusDay)])).result;
  assert.equal(artifact.kind, 'health_data_daily');
  assert.equal(artifact.device_name, 'Fixture iPhone');
  assert.equal(artifact.byte_count, corpusDay.length);
  const catalog = (await owner(health.upload_credential, 'coverage')).result;
  assert.ok(
    catalog.some(
      (/** @type {any} */ c) =>
        c.metric_id === 'healthmd.healthkit_records#metric:heart_rate_avg' &&
        c.detail_level === 'lossless',
    ),
  );
  // Every visible record is indexed, the corpus file's included.
  const allIds = (await owner(health.upload_credential, 'indexedRecords')).result.map(
    (/** @type {any} */ r) => r.record_id,
  );
  const allIdSet = new Set(allIds);
  assert.ok(
    corpusRecords.every((/** @type {any} */ r) => allIdSet.has(r.record_id)),
    'the index includes the artifact',
  );
  // A partial never hides the complete revision; a newer complete supersedes it.
  const partialCorpus = Buffer.from(corpusDay.toString().replace('1234', '1235'));
  await upload(
    health.upload_credential,
    healthManifest(partialCorpus, '2026-04-01', {
      type: 'partial',
      finalized: true,
      covered_owner_dates: ['2026-04-01'],
    }),
    partialCorpus,
  );
  assert.ok((await owner(health.upload_credential, 'locateRecord', [steps.record_id])).result);
  assert.equal(
    (await owner(health.upload_credential, 'recordsOfArtifact', [sha(partialCorpus)])).result
      .length,
    0,
    'a non-authoritative partial is not readable',
  );
  const newerCorpus = Buffer.from(corpusDay.toString().replace('1234', '4321'));
  await upload(health.upload_credential, healthManifest(newerCorpus, '2026-04-01'), newerCorpus);
  assert.equal(
    (await owner(health.upload_credential, 'locateRecord', [steps.record_id])).result,
    null,
  );
  assert.equal(
    (await owner(health.upload_credential, 'getArtifact', [sha(corpusDay)])).result,
    null,
  );
  const visibleNow = await owner(health.upload_credential, 'existingIds', [
    [
      steps.record_id,
      ...(
        await owner(health.upload_credential, 'recordsOfArtifact', [sha(newerCorpus)])
      ).result.map((/** @type {any} */ r) => r.record_id),
    ],
  ]);
  assert.ok(!visibleNow.result.includes(steps.record_id), 'superseded records are gone');
  const corpusSeries = await seriesMatch(health.upload_credential, 'after the corpus uploads');
  assert.ok(corpusSeries.runs * 2 < corpusSeries.records, JSON.stringify(corpusSeries));
  console.log(`series index: ${corpusSeries.records} records in ${corpusSeries.runs} runs`);
  assert.equal(visibleNow.result.length, reference.length);
  // The owner's own Read API query sees the newest value.
  const owned = await owner(health.upload_credential, 'readAs', [
    {
      schema: 'healthmd.agent_data_query',
      schema_version: 1,
      operation: {
        type: 'records',
        metrics: { type: 'explicit', metric_ids: ['healthmd.health_data#/activity/steps'] },
        sources: { type: 'all_available' },
        dates: { type: 'exact', start_date: '2026-03-15', end_date: '2026-03-15' },
        times: { type: 'all_available' },
        detail_level: 'common',
      },
      page: { max_items: 50, max_bytes: 262144, cursor: null },
    },
  ]);
  const ownedValues = new Set(
    owned.result.response.items.map((/** @type {any} */ item) => item.value),
  );
  assert.ok(ownedValues.has(4321) && !ownedValues.has(1234), JSON.stringify(owned.result.response));

  const bad = syntheticHealthDay('2026-03-16', 1);
  const checksum = await upload(
    health.upload_credential,
    { ...healthManifest(bad, '2026-03-15'), sha256: 'f'.repeat(64) },
    bad,
  );
  assert.equal(checksum.value.rejection.code, 'checksum_invalid');
  assert.equal(checksum.value.partition.owner_date, '2026-03-15');
  const truncated = await upload(
    health.upload_credential,
    healthManifest(bad, '2026-03-16'),
    bad.subarray(0, 10),
  );
  assert.deepEqual(truncated.value, {
    schema: 'healthmd.agent_ingest_response',
    schema_version: 1,
    outcome: 'rejected',
    rejection: { code: 'truncated' },
  });
  const incomplete = await upload(
    health.upload_credential,
    { ...healthManifest(bad, '2026-03-16'), extra: true },
    bad,
  );
  assert.equal(incomplete.value.rejection.code, 'manifest_incomplete');
  const unfinalized = await upload(
    health.upload_credential,
    healthManifest(bad, '2026-03-16', {
      type: 'partial',
      finalized: false,
      covered_owner_dates: ['2026-03-16'],
    }),
    bad,
  );
  assert.equal(unfinalized.value.rejection.code, 'transient');
  const wrongType = await fetch(`${origin}/v1/ingest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${health.upload_credential}`, 'Content-Type': 'text/plain' },
    body: 'x',
  });
  assert.equal(wrongType.status, 415);
  const publicApi = await fetch(`${origin}/v1/dataset-catalog`);
  assert.notEqual(publicApi.status, 405, 'the public /v1 API still routes');
  assert.equal(
    (await fetch(`${origin}/v1/ingest`, { headers: { Authorization: 'Bearer x' } })).status,
    405,
  );
  // Sharing's Stripe webhook (guardian card check) is reached without sign-in and refuses an
  // unsigned call; no webhook secret is configured here.
  const webhook = await fetch(`${origin}/api/cloud/stripe/webhook`, {
    method: 'POST',
    body: '{"type":"checkout.session.completed"}',
    headers: { 'stripe-signature': 't=1,v1=00' },
  });
  assert.equal(webhook.status, 400, await webhook.text());
  assert.equal((await fetch(`${origin}/api/cloud/stripe/webhook`)).status, 405);

  // ------------------------------------------------------------ transport errors
  const visitsBytes = syntheticVisits('2026-03-15');
  const wrongApp = await upload(
    health.upload_credential,
    visitsManifest(visitsBytes, '2026-03-15'),
    visitsBytes,
  );
  assert.equal(wrongApp.status, 401);
  assert.deepEqual(wrongApp.value, {
    schema: 'myselfmd.transport_error',
    schema_version: 1,
    error: 'unauthorized',
    reason: 'wrong_app',
    fix_url: `${origin}/dashboard/apps`,
  });
  const unknown = await upload(`mup_${'A'.repeat(43)}`, healthManifest(bad, '2026-03-16'), bad);
  assert.equal(unknown.status, 401);
  assert.equal(unknown.value.reason, 'signed_out');
  const missing = await fetch(`${origin}/v1/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-healthmd-agent-data-ingest' },
    body: 'x',
  });
  assert.equal(missing.status, 401);

  // The same person's other app uploads to the same account, with its own credential.
  const whereday = await connected201(await accessToken('person-a', 'whereday-phone'), {
    app: 'whereday',
    device: { id: 'fixture-device-a', name: 'Fixture iPhone', platform: 'apple' },
    profile: { id: 'visits', name: 'Daily to myself.md', schedule: 'Every day' },
    purchase: testPurchase('com.bontecou.isome.individual.yearly', 'w1', Date.now() + 86400000),
  });
  assert.match(whereday.upload_credential, /^mup_/);
  const visits = await upload(
    whereday.upload_credential,
    visitsManifest(visitsBytes, '2026-03-15'),
    visitsBytes,
  );
  assert.equal(visits.value.outcome, 'accepted', JSON.stringify(visits.value));
  assert.deepEqual(
    sortedCopy(
      (await owner(whereday.upload_credential, 'recordsOfArtifact', [sha(visitsBytes)])).result.map(
        (/** @type {any} */ r) => [r.app, r.metric_ids[0], r.start_time],
      ),
    ),
    [
      ['whereday', 'whereday.visits#place', null],
      ['whereday', 'whereday.visits#visit', '2026-03-15T09:00:00Z'],
    ],
  );

  // Quota (fixture quota 600000 bytes): filling exactly is allowed, one byte more is not, and a
  // repeat of stored bytes is still accepted when full.
  const used = (await status(health.upload_credential)).value.storage.used_bytes;
  const fill = paddedArtifact(600000 - used, 'fill');
  const filled = await upload(health.upload_credential, healthManifest(fill, '2026-03-17'), fill);
  assert.equal(filled.value.outcome, 'accepted', 'exactly filling the quota is allowed');
  const over = paddedArtifact(1, 'over');
  const full = await upload(health.upload_credential, healthManifest(over, '2026-03-18'), over);
  assert.equal(full.status, 403);
  assert.equal(full.value.error, 'quota_exceeded');
  assert.equal(full.value.reason, 'storage_full');
  const again = await upload(health.upload_credential, healthManifest(day, '2026-03-15'), day);
  assert.equal(again.value.outcome, 'accepted', 'stored bytes cost no quota');

  // ------------------------------------------------------------ history limit (app-api.md §3)
  // One year before the account was created (UTC, one day of slack); older days need Plus.
  const historyConnection = await connected201(
    await accessToken('person-history', 'healthmd-phone'),
    {
      ...healthConnect(),
      purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', 'history-1'),
    },
  );
  const earliest = (await status(historyConnection.upload_credential)).value.backfill.earliest_date;
  assert.match(earliest, /^\d{4}-\d{2}-\d{2}$/);
  const yearAgo = new Date(Date.now() - 367 * 86_400_000).toISOString().slice(0, 10);
  const yearAgoLater = new Date(Date.now() - 364 * 86_400_000).toISOString().slice(0, 10);
  assert.ok(earliest >= yearAgo && earliest <= yearAgoLater, `${earliest} is a year back`);
  const ancient = syntheticHealthDay('2020-06-01', 2);
  const tooOld = await upload(
    historyConnection.upload_credential,
    healthManifest(ancient, '2020-06-01'),
    ancient,
  );
  assert.equal(tooOld.status, 403, tooOld.text);
  assert.equal(tooOld.value.schema, 'myselfmd.transport_error');
  assert.equal(tooOld.value.error, 'history_limit');
  assert.equal(tooOld.value.reason, 'history_limit');
  assert.equal(tooOld.value.fix_url, `${origin}/dashboard/apps`);
  const edge = syntheticHealthDay(earliest, 2);
  assert.equal(
    (await upload(historyConnection.upload_credential, healthManifest(edge, earliest), edge)).value
      .outcome,
    'accepted',
    'the earliest day itself is accepted',
  );

  // ------------------------------------------------------------ known
  const knownResult = await request('/v1/ingest/known', health.upload_credential, 'POST', {
    items: [
      { artifact_kind: 'health_data_daily', owner_date: '2026-03-15', sha256: sha(day) },
      { artifact_kind: 'health_data_daily', owner_date: '2026-03-16', sha256: sha(day) },
      { artifact_kind: 'health_data_daily', owner_date: '2026-03-15', sha256: 'e'.repeat(64) },
    ],
  });
  assert.deepEqual(knownResult.value, { known: [true, false, false] });

  // ------------------------------------------------------------ other apps, other accounts
  const personB = await connected201(
    await accessToken('person-b', 'screentime-desktop'),
    {
      app: 'screentime_md',
      device: { id: 'fixture-mac-b', name: 'Fixture Mac', platform: 'macos' },
      profile: { id: 'weekly', name: 'Weekly', schedule: 'Mondays' },
      purchase: testPurchase('tech.isolated.screentime.lifetime', 's1'),
    },
    { 'x-myselfmd-test-country': 'DE' },
  );
  const usage = syntheticUsage('2026-03-15');
  const usageReceipt = await upload(
    personB.upload_credential,
    usageManifest(usage, '2026-03-15'),
    usage,
  );
  assert.equal(usageReceipt.value.outcome, 'accepted', JSON.stringify(usageReceipt.value));
  const usageRecords = (await owner(personB.upload_credential, 'recordsOfArtifact', [sha(usage)]))
    .result;
  assert.deepEqual(
    usageRecords.map((/** @type {any} */ r) => r.metric_ids),
    [['screentime.md.device-day#applications']],
  );
  const otherScan = (await owner(personB.upload_credential, 'indexedRecords')).result;
  assert.ok(
    otherScan.every((/** @type {any} */ r) => r.app === 'screentime_md'),
    "another account's index holds only its own records",
  );
  assert.equal(
    (await owner(personB.upload_credential, 'locateRecord', [steps.record_id])).result,
    null,
  );
  const isolation = await request('/v1/ingest/known', personB.upload_credential, 'POST', {
    items: [{ artifact_kind: 'health_data_daily', owner_date: '2026-03-15', sha256: sha(day) }],
  });
  assert.deepEqual(isolation.value, { known: [false] }, "another account's data is invisible");
  assert.equal((await status(personB.upload_credential)).value.storage.used_bytes, usage.length);

  // Stored bytes are encrypted: the R2 object isn't the plaintext and isn't readable as JSON.
  const accounts = await d1(
    'SELECT account_id,region,subject FROM cloud_accounts ORDER BY created',
  );
  const a = accounts.find((row) => row.subject?.endsWith('|person-a'));
  const b = accounts.find((row) => row.subject?.endsWith('|person-b'));
  assert.equal(a?.region, 'us');
  assert.equal(b?.region, 'eu', 'an account created from the EU is stored in the EU');
  const objectPath = join(directory, 'object.bin');
  await wrangler([
    'r2',
    'object',
    'get',
    `myself-md-cloud/acct/${a?.account_id}/2026-03-15/${sha(day)}`,
    '--local',
    '--config',
    configPath,
    '--persist-to',
    state,
    '--file',
    objectPath,
  ]);
  const sealed = readFileSync(objectPath);
  assert.equal(sealed[0], 1, 'sealed format version');
  assert.equal(sealed.length, day.length + 29, 'version + IV + ciphertext + tag');
  assert.ok(!sealed.includes(Buffer.from('synthetic')), 'no plaintext at rest');
  const directoryRows = JSON.stringify(await d1('SELECT * FROM cloud_credentials'));
  assert.ok(!directoryRows.includes('mup_'), 'only credential hashes are stored');

  // ------------------------------------------------------------ reconnect and disconnect
  const reconnected = await connected201(healthToken, healthConnect());
  const old = await upload(health.upload_credential, healthManifest(day, '2026-03-15'), day);
  assert.equal(old.status, 401, 'reconnecting replaces the credential');
  assert.equal((await status(reconnected.upload_credential)).value.storage.used_bytes, 600000);
  const removed = await fetch(`${origin}/v1/connection`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${reconnected.upload_credential}` },
  });
  assert.equal(removed.status, 204);
  assert.equal((await status(reconnected.upload_credential)).status, 401);
  const afterRemove = await status(whereday.upload_credential);
  assert.equal(afterRemove.value.storage.used_bytes, 600000, 'data stays');

  // ------------------------------------------------------------ Apps and storage (storage-api.md)
  const web = await dashboardToken('person-a', 'myselfmd-dashboard');
  const agentToken = await dashboardToken('person-a', 'fixture-assistant');
  const overview = await bearer('/api/cloud/apps', web);
  assert.equal(overview.status, 200, JSON.stringify(overview.value));
  assert.equal(overview.value.plan.active, true);
  assert.equal(
    overview.value.plan.source_app,
    'health_md',
    'a lifetime purchase outranks a subscription',
  );
  assert.equal(overview.value.plan.quota_bytes, 600000);
  assert.equal(overview.value.plan.used_bytes, 600000);
  assert.equal(overview.value.account.region, 'us');
  assert.equal(overview.value.manage_url, `${origin}/dashboard/apps`);
  const byApp = Object.fromEntries(
    overview.value.apps.map((/** @type {any} */ app) => [app.app, app]),
  );
  assert.equal(byApp.whereday.used_bytes, visitsBytes.length);
  assert.equal(
    byApp.health_md.used_bytes + byApp.whereday.used_bytes,
    overview.value.plan.used_bytes,
    'per-app bytes add up to the account total',
  );
  const healthConnection = byApp.health_md.connections[0];
  assert.equal(healthConnection.device_name, 'Fixture iPhone');
  assert.equal(healthConnection.profile_name, 'Daily to myself.md');
  assert.ok(healthConnection.disconnected_at, 'the app disconnected itself above');
  const wheredayConnection = byApp.whereday.connections[0];
  assert.equal(wheredayConnection.disconnected_at, null);
  assert.equal(wheredayConnection.days, 1);
  assert.ok(!JSON.stringify(overview.value).includes('Fixture Cafe'), 'no data values');
  // Agents read the same overview but can't change anything.
  assert.deepEqual((await bearer('/api/cloud/apps', agentToken)).value, overview.value);
  const refused = await bearer(
    `/api/cloud/connections/${wheredayConnection.connection_id}/disconnect`,
    agentToken,
    'POST',
  );
  assert.equal(refused.status, 403);
  assert.equal(refused.value.error, 'handoff_required');
  assert.equal(refused.value.manage_url, `${origin}/dashboard/apps`);
  assert.equal(
    (await bearer('/api/cloud/connections/c_unknown/disconnect', web, 'POST')).status,
    404,
  );
  // The person disconnects Whereday on the web: uploads stop, data stays.
  const webDisconnect = await bearer(
    `/api/cloud/connections/${wheredayConnection.connection_id}/disconnect`,
    web,
    'POST',
  );
  assert.equal(webDisconnect.status, 200);
  const afterWeb = webDisconnect.value.apps.find(
    (/** @type {any} */ app) => app.app === 'whereday',
  );
  assert.ok(afterWeb.connections[0].disconnected_at);
  assert.equal(afterWeb.used_bytes, visitsBytes.length, 'disconnecting keeps the data');
  const blocked = await upload(
    whereday.upload_credential,
    visitsManifest(syntheticVisits('2026-03-16'), '2026-03-16'),
    syntheticVisits('2026-03-16'),
  );
  assert.equal(blocked.status, 401);
  assert.equal(
    blocked.value.reason,
    'disconnected',
    'the app learns it was disconnected on the web',
  );
  // Someone without a Cloud account gets an empty overview, not an account.
  const stranger = (
    await bearer('/api/cloud/apps', await dashboardToken('person-q', 'myselfmd-dashboard'))
  ).value;
  assert.equal(stranger.account, null);
  assert.deepEqual(stranger.apps, []);
  // MCP: the same overview through get_cloud_apps.
  const mcp = new Client({ name: 'cloud-apps-fixture', version: '1' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
      requestInit: { headers: { Authorization: agentToken } },
    }),
  );
  const tool = await mcp.callTool({ name: 'get_cloud_apps', arguments: {} });
  assert.deepEqual(
    tool.structuredContent,
    (await bearer('/api/cloud/apps', web)).value,
    'MCP and web read the same overview',
  );
  // Insights over the real routes and store (docs/cloud/agents.md): nothing written yet. Who sees
  // which finding is verify-insights.js.
  const insights = await bearer('/api/cloud/insights?limit=5', web);
  assert.equal(insights.status, 200);
  assert.deepEqual(insights.value.insights, []);
  assert.equal((await bearer('/api/cloud/insights?limit=51', web)).status, 400);
  const insightTool = await mcp.callTool({ name: 'myselfmd_list_insights', arguments: {} });
  assert.deepEqual(insightTool.structuredContent, insights.value);
  // A whole run on workerd: 8 weeks of nights with short Sundays, the queue, the job, the list.
  const sleeper = await connected201(await accessToken('person-insights', 'healthmd-phone'), {
    ...healthConnect(),
    purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', 'insights-1'),
  });
  for (let back = 56; back > 0; back--) {
    const at = new Date(Date.now() - back * 86_400_000);
    const date = at.toISOString().slice(0, 10);
    const bytes = Buffer.from(
      JSON.stringify({
        schema: 'healthmd.health_data',
        schema_version: 8,
        date,
        sleep: { totalDuration: 27_000 + (back % 5) * 120 - (at.getUTCDay() === 0 ? 5400 : 0) },
      }),
    );
    // oxlint-disable-next-line no-await-in-loop -- ordered uploads to one store
    const sent = await upload(sleeper.upload_credential, healthManifest(bytes, date), bytes);
    assert.equal(sent.value.outcome, 'accepted', JSON.stringify(sent.value));
  }
  const sleeperWeb = await dashboardToken('person-insights', 'myselfmd-dashboard');
  assert.equal((await bearer('/api/cloud/insights/run', sleeperWeb)).status, 405);
  // Off until the person turns it on, on the web: their assistant can't.
  const permission = '/api/cloud/agent/permission';
  const asks = (await bearer(permission, sleeperWeb)).value;
  assert.equal(asks.allowed, false);
  const agree = { allow: true, provider: asks.provider, version: asks.version };
  const sleeperAgent = await dashboardToken('person-insights', 'some-assistant');
  const byAssistant = await request(permission, sleeperAgent.slice(7), 'POST', agree);
  assert.deepEqual([byAssistant.status, byAssistant.value.error], [403, 'handoff_required']);
  const turnedOn = await request(permission, sleeperWeb.slice(7), 'POST', agree);
  assert.deepEqual([turnedOn.status, turnedOn.value.allowed], [200, true]);
  assert.equal((await bearer('/api/cloud/insights/run', sleeperWeb, 'POST')).status, 202);
  /** @type {any[]} */
  let written = [];
  for (let attempt = 0; attempt < 80 && !written.length; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- polling the queue's consumer
    await new Promise((done) => setTimeout(done, 250));
    // oxlint-disable-next-line no-await-in-loop -- as above
    written = (await bearer('/api/cloud/insights', sleeperWeb)).value.insights;
  }
  assert.match(written[0]?.text ?? '', /^On Sunday nights, your average sleep was 6 h/);
  assert.equal(written[0].basis, 'Based on 56 of the last 56 nights · 56 records cited');
  // A question about the same nights, over the real route.
  const asked = await request('/api/cloud/agent/ask', sleeperWeb.slice(7), 'POST', {
    question: 'How was my sleep over the last 14 nights?',
  });
  assert.equal(asked.status, 200, JSON.stringify(asked.value));
  assert.match(asked.value.items[0], /^Your average sleep over the last 14 nights was \d h/);
  assert.deepEqual(asked.value.citations, [{ app: 'health_md', label: 'sleep · 14 nights' }]);
  // The same finding is in the person's export, as its own file.
  const sleeperJob = (await bearer('/api/cloud/export', sleeperWeb, 'POST')).value.job_id;
  let sleeperExport = /** @type {any} */ ({ status: 'running' });
  for (let attempt = 0; attempt < 80 && sleeperExport.status === 'running'; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- polling the store's alarm
    await new Promise((done) => setTimeout(done, 250));
    // oxlint-disable-next-line no-await-in-loop -- as above
    sleeperExport = (await bearer(`/api/cloud/jobs/${sleeperJob}`, sleeperWeb)).value;
  }
  assert.equal(sleeperExport.status, 'completed', JSON.stringify(sleeperExport));
  assert.equal(sleeperExport.files, 56, 'files counts stored artifacts, not insights');
  const sleeperZip = join(state, 'insights.zip');
  writeFileSync(
    sleeperZip,
    new Uint8Array(await (await fetch(sleeperExport.parts[0].url)).arrayBuffer()),
  );
  const sleeperFiles = JSON.parse(
    execFileSync('python3', [
      '-I',
      '-c',
      'import sys,zipfile,json\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({n:json.loads(z.read(n)) for n in z.namelist() if n.startswith("insights/") or n=="manifest.json"}))',
      sleeperZip,
    ]).toString(),
  );
  const [weekFile] = sleeperFiles['manifest.json'].insights;
  assert.match(weekFile.file, /^insights\/\d{4}-\d\d-\d\d\.json$/);
  assert.equal(weekFile.count, written.length);
  assert.equal(sleeperFiles[weekFile.file].insights[0].text, written[0].text);
  assert.equal(sleeperFiles[weekFile.file].insights[0].record_ids.length, 56);
  for (const [name, path] of [
    ['myselfmd_list_assistants', '/api/cloud/assistants'],
    ['myselfmd_agent_use', '/api/cloud/agent/use'],
    ['myselfmd_agent_permission', '/api/cloud/agent/permission'],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- two calls
    const page = await bearer(/** @type {string} */ (path), web);
    assert.equal(page.status, 200);
    // oxlint-disable-next-line no-await-in-loop -- as above
    const read = await mcp.callTool({ name: /** @type {string} */ (name), arguments: {} });
    assert.deepEqual(read.structuredContent, page.value);
  }
  // ChatGPT's own connection (docs/cloud/mcp.md): the same cloud reads, and nothing it leaves out.
  const chatgptToken = await dashboardToken('person-insights', 'fixture-chatgpt', chatgptMcpPath);
  const chatgpt = new Client({ name: 'cloud-chatgpt-fixture', version: '1' });
  await chatgpt.connect(
    new StreamableHTTPClientTransport(new URL(`${origin}${chatgptMcpPath}`), {
      requestInit: { headers: { Authorization: chatgptToken } },
    }),
  );
  const offered = (await chatgpt.listTools()).tools.map(({ name }) => name);
  assert.deepEqual(new Set(offered), new Set(chatgptToolNames));
  for (const [name, path] of [
    ['get_cloud_apps', '/api/cloud/apps'],
    ['myselfmd_shared_with_me', '/api/cloud/shared-with-me'],
    ['myselfmd_list_contacts', '/api/cloud/contacts'],
    ['myselfmd_access_log', '/api/cloud/access-log'],
    ['myselfmd_list_insights', '/api/cloud/insights'],
    ['myselfmd_agent_permission', '/api/cloud/agent/permission'],
    ['myselfmd_list_assistants', '/api/cloud/assistants'],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one Worker, in turn
    const read = await chatgpt.callTool({ name: String(name), arguments: {} });
    assert.deepEqual(
      read.structuredContent,
      // oxlint-disable-next-line no-await-in-loop -- as above
      (await bearer(String(path), sleeperWeb)).value,
      name,
    );
  }
  const source = /** @type {any} */ (
    await chatgpt.callTool({ name: 'myselfmd_get_insight', arguments: { id: written[0].id } })
  ).structuredContent.sources[0];
  assert.equal(source.records, 56);
  const night = /** @type {any} */ (
    await chatgpt.callTool({
      name: 'myselfmd_read_shared_data',
      arguments: {
        query: {
          operation: {
            type: 'records',
            metrics: { type: 'explicit', metric_ids: source.metric_ids },
            dates: { type: 'exact', start_date: source.last_date, end_date: source.last_date },
          },
        },
      },
    })
  ).structuredContent.items;
  assert.ok(night.length > 0, 'an insight’s sources lead to the records behind it');
  for (const name of [
    'export_cloud_data',
    'get_cloud_job',
    'myselfmd_turn_off_agent',
    'myselfmd_agent_use',
  ])
    // oxlint-disable-next-line no-await-in-loop -- as above
    await assert.rejects(chatgpt.callTool({ name, arguments: {} }), /not found/, name);
  await chatgpt.close();
  // Neither connection takes the other's token, and ChatGPT's doesn't open the API.
  for (const [path, authorization] of [
    ['/mcp', chatgptToken],
    [chatgptMcpPath, sleeperWeb],
    ['/api/cloud/insights', chatgptToken],
  ])
    // oxlint-disable-next-line no-await-in-loop -- as above
    assert.equal((await bearer(String(path), String(authorization))).status, 401, path);
  await mcp.close();

  // ------------------------------------------------------------ clinics (clinic-connections.md)
  // A connected Health.md phone reports its clinic daily connections: replace-all, strict, sized,
  // per connection, gone when it disconnects; the web page and get_cloud_clinics read the same list.
  {
    const phone = await connected201(await accessToken('person-clinic', 'healthmd-phone'), {
      ...healthConnect(),
      device: { id: 'fixture-clinic-phone', name: 'Clinic test iPhone', platform: 'apple' },
      purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', 'k1'),
    });
    const clinicWeb = await dashboardToken('person-clinic', 'myselfmd-dashboard');
    const clinicAgent = await dashboardToken('person-clinic', 'fixture-assistant');
    const clinic = {
      clinic_id: 'clinic_example',
      clinic_name: 'Example Clinic',
      endpoint_host: 'intake.clinic.example',
      joined_on: '2026-12-02',
      data: ['sleep', 'heart_rate', 'steps'],
      send_at: '07:00',
      sharing: 'on',
      fresh_data_on_request: true,
      last_sent_hour: '2026-12-21T07:00:00Z',
      grace_ends_on: null,
      return_url: 'https://app.clinic.example/',
    };
    const put = (/** @type {unknown} */ body, credential = phone.upload_credential) =>
      request('/v1/connection/clinics', credential, 'PUT', body);
    assert.deepEqual((await bearer('/api/cloud/clinics', clinicWeb)).value.clinics, []);
    assert.equal((await put({ clinics: [clinic] }, 'mup_' + 'x'.repeat(43))).status, 401);
    const firstReport = await put({ clinics: [clinic] });
    assert.equal(firstReport.status, 200, JSON.stringify(firstReport.value));
    assert.equal(firstReport.value.clinics, 1);
    // Idempotent: the same report again leaves the same list.
    assert.equal((await put({ clinics: [clinic] })).status, 200);
    const read = (await bearer('/api/cloud/clinics', clinicWeb)).value;
    assert.equal(read.clinics.length, 1);
    const { connection_id, device_name, reported_at, ...reported } = read.clinics[0];
    assert.deepEqual(reported, clinic, 'stored exactly as reported');
    assert.equal(device_name, 'Clinic test iPhone');
    assert.equal(connection_id, phone.status.connection.id);
    assert.ok(Date.parse(reported_at) > 0);
    // Strict: unknown fields (a health value), bad values and too many clinics are refusal, and
    // a refusal report changes nothing.
    for (const [why, body] of /** @type {[string, unknown][]} */ ([
      ['a health value', { clinics: [{ ...clinic, resting_heart_rate: 61 }] }],
      ['an extra top-level field', { clinics: [clinic], note: 'x' }],
      ['an unknown data type', { clinics: [{ ...clinic, data: ['blood_glucose'] }] }],
      ['a repeated data type', { clinics: [{ ...clinic, data: ['sleep', 'sleep'] }] }],
      ['no data types', { clinics: [{ ...clinic, data: [] }] }],
      [
        'an http return link',
        { clinics: [{ ...clinic, return_url: 'http://app.clinic.example/' }] },
      ],
      [
        'a return link with a password',
        { clinics: [{ ...clinic, return_url: 'https://a:b@app.clinic.example/' }] },
      ],
      [
        'an endpoint with a port',
        { clinics: [{ ...clinic, endpoint_host: 'intake.clinic.example:8443' }] },
      ],
      [
        'a minute in last_sent_hour',
        { clinics: [{ ...clinic, last_sent_hour: '2026-12-21T07:05:00Z' }] },
      ],
      ['a bad time', { clinics: [{ ...clinic, send_at: '24:00' }] }],
      ['a repeated clinic', { clinics: [clinic, clinic] }],
      [
        'nine clinics',
        { clinics: Array.from({ length: 9 }, (_, i) => ({ ...clinic, clinic_id: `c${i}` })) },
      ],
      ['no list', {}],
    ])) {
      // oxlint-disable-next-line no-await-in-loop -- one Worker, in turn
      const refusal = await put(body);
      assert.equal(refusal.status, 400, why);
      assert.equal(refusal.value.error, 'invalid_request', why);
    }
    const huge = await put({ clinics: [{ ...clinic, clinic_name: 'x'.repeat(20_000) }] });
    assert.equal(huge.status, 413, 'more than 16 KiB');
    assert.equal(
      (await bearer('/api/cloud/clinics', clinicWeb)).value.clinics.length,
      1,
      'refusals change nothing',
    );
    // Only Health.md reports clinics.
    const otherApp = await connected201(await accessToken('person-clinic', 'whereday-phone'), {
      app: 'whereday',
      device: { id: 'fixture-clinic-phone', name: 'Clinic test iPhone', platform: 'apple' },
      profile: { id: 'visits', name: 'Daily to myself.md', schedule: 'Every day' },
      purchase: testPurchase('com.bontecou.isome.individual.yearly', 'k2', Date.now() + 86400000),
    });
    const notHealth = await put({ clinics: [clinic] }, otherApp.upload_credential);
    assert.equal(notHealth.status, 403);
    assert.equal(notHealth.value.error, 'wrong_app');
    // A paused clinic in its free-access grace, replacing the list.
    const ending = { ...clinic, sharing: 'paused', grace_ends_on: '2027-01-15', return_url: null };
    assert.equal((await put({ clinics: [ending] })).status, 200);
    // The owner's assistant reads the same list; another person sees none of it.
    const clinicMcp = new Client({ name: 'cloud-clinics-fixture', version: '1' });
    await clinicMcp.connect(
      new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
        requestInit: { headers: { Authorization: clinicAgent } },
      }),
    );
    const viaMcp = await clinicMcp.callTool({ name: 'get_cloud_clinics', arguments: {} });
    assert.deepEqual(
      viaMcp.structuredContent,
      (await bearer('/api/cloud/clinics', clinicWeb)).value,
    );
    assert.equal(
      /** @type {any} */ (viaMcp.structuredContent).clinics[0].grace_ends_on,
      '2027-01-15',
    );
    // "Delete everything" clears the reports too (owner, 2026-12-26), on the web and for the
    // assistant; the phone, still connected, reports them again on its next change.
    const everything = await fetch(`${origin}/api/cloud/delete`, {
      method: 'POST',
      headers: { Authorization: clinicWeb, 'Content-Type': 'application/json' },
      body: JSON.stringify({ selection: { type: 'all' }, confirm: 'delete' }),
    });
    assert.ok([200, 202].includes(everything.status), `delete everything: ${everything.status}`);
    assert.deepEqual(
      (await bearer('/api/cloud/clinics', clinicWeb)).value.clinics,
      [],
      'delete everything clears clinic reports',
    );
    const afterDelete = await clinicMcp.callTool({ name: 'get_cloud_clinics', arguments: {} });
    assert.deepEqual(/** @type {any} */ (afterDelete.structuredContent).clinics, []);
    assert.equal((await put({ clinics: [ending] })).status, 200, 'the phone reports again');
    assert.equal((await bearer('/api/cloud/clinics', clinicWeb)).value.clinics.length, 1);
    await clinicMcp.close();
    assert.deepEqual(
      (await bearer('/api/cloud/clinics', await dashboardToken('person-a', 'myselfmd-dashboard')))
        .value.clinics,
      [],
      "another person's clinics stay theirs",
    );
    // An empty report removes the list; so does disconnecting the phone.
    assert.equal((await put({ clinics: [] })).value.clinics, 0);
    assert.deepEqual((await bearer('/api/cloud/clinics', clinicWeb)).value.clinics, []);
    assert.equal((await put({ clinics: [clinic] })).status, 200);
    const unplugged = await fetch(`${origin}/v1/connection`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${phone.upload_credential}` },
    });
    assert.equal(unplugged.status, 204);
    assert.deepEqual(
      (await bearer('/api/cloud/clinics', clinicWeb)).value.clinics,
      [],
      'gone with the connection',
    );
    assert.equal(
      (await put({ clinics: [clinic] })).status,
      401,
      'a disconnected phone reports nothing',
    );
  }

  // ------------------------------------------------------------ export (storage-api.md)
  // Person and agent may export; one export of each kind at a time; signed, short-lived download
  // links; the zip holds every stored artifact byte-for-byte plus manifest.json.
  const exportStart = await bearer('/api/cloud/export', agentToken, 'POST');
  assert.equal(exportStart.status, 202, JSON.stringify(exportStart.value));
  assert.equal(exportStart.value.kind, 'export');
  // Asking again gives the assistant its own running export. The person's export runs beside it,
  // never as the assistant's job without account/, and the assistant can't hold it back.
  const againStart = await bearer('/api/cloud/export', agentToken, 'POST');
  const againNow = (await bearer(`/api/cloud/jobs/${exportStart.value.job_id}`, web)).value;
  if (againStart.value.job_id !== exportStart.value.job_id)
    assert.notEqual(againNow.status, 'running', 'one assistant export at a time');
  const secondStart = await bearer('/api/cloud/export', web, 'POST');
  assert.equal(secondStart.status, 202, JSON.stringify(secondStart.value));
  assert.notEqual(secondStart.value.job_id, exportStart.value.job_id);
  assert.equal(secondStart.value.person_only, true);
  let exported = exportStart.value;
  for (let attempt = 0; attempt < 80 && exported.status === 'running'; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- polling the store's alarm
    await new Promise((done) => setTimeout(done, 250));
    // oxlint-disable-next-line no-await-in-loop -- as above
    exported = (await bearer(`/api/cloud/jobs/${exportStart.value.job_id}`, web)).value;
  }
  assert.equal(exported.status, 'completed', JSON.stringify(exported));
  assert.equal(exported.parts.length, 1);
  const exportLink = new URL(exported.parts[0].url);
  assert.equal(exportLink.origin, origin);
  const zipResponse = await fetch(exportLink);
  assert.equal(zipResponse.status, 200);
  assert.equal(zipResponse.headers.get('content-type'), 'application/zip');
  const zipBytes = new Uint8Array(await zipResponse.arrayBuffer());
  assert.equal(zipBytes.length, exported.parts[0].bytes);
  const zipPath = join(state, 'export.zip');
  writeFileSync(zipPath, zipBytes);
  const zipListing = JSON.parse(
    execFileSync('python3', [
      '-I',
      '-c',
      'import sys,zipfile,json,hashlib\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({"files":{i.filename:hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist()},"manifest":json.loads(z.read("manifest.json")),"account":{i.filename:json.loads(z.read(i)) for i in z.infolist() if i.filename.startswith("account/")}}))',
      zipPath,
    ]).toString(),
  );
  const artifactFiles = Object.entries(zipListing.files).filter(
    ([name]) => name !== 'manifest.json' && !name.startsWith('account/'),
  );
  assert.equal(artifactFiles.length, exported.files, 'files counts stored artifacts');
  for (const [name, digest] of artifactFiles)
    assert.ok(name.endsWith(`/${digest}.json`), `${name} holds the bytes its name says`);
  assert.ok(artifactFiles.some(([name]) => name.startsWith('health_md/health_data_daily/')));
  assert.ok(artifactFiles.some(([name]) => name.startsWith('whereday/whereday_visits_daily/')));
  const exportManifest = zipListing.manifest;
  assert.equal(exportManifest.schema, 'myselfmd.cloud_export');
  assert.ok(exportManifest.revisions.length >= artifactFiles.length);
  assert.ok(
    exportManifest.revisions.every(
      (/** @type {any} */ revision) => revision.file in zipListing.files,
    ),
  );
  assert.ok(!JSON.stringify(exportManifest.connections).includes('hash'), 'no credentials');
  // An assistant's export has no account/ (sign-in, purchases, family stay with the person).
  assert.deepEqual(Object.keys(zipListing.account), [], 'no account/ in an assistant export');
  assert.deepEqual(exportManifest.account, []);
  // Links are signed and short-lived; tampering fails, and they work without signing in.
  const tampered = new URL(exportLink);
  tampered.searchParams.set('expires', String(Number(tampered.searchParams.get('expires')) + 1));
  assert.equal((await fetch(tampered)).status, 403);
  const otherJob = new URL(
    exportLink.href.replace(exportStart.value.job_id, 'job_AAAAAAAAAAAAAAAA'),
  );
  assert.equal((await fetch(otherJob)).status, 403);
  // A later export of the same data is a new job.
  assert.equal(
    (
      await bearer(
        '/api/cloud/export',
        await dashboardToken('nobody', 'myselfmd-dashboard'),
        'POST',
      )
    ).status,
    404,
  );
  // A fictional pre-Cloud account for the same person: a paired phone and one hosted export.
  const legacySubject = `${namespace}|person-a`;
  const legacyBytes = Buffer.from('{"fictional":"hosted export before Cloud"}\n');
  /** @param {Buffer} plain @param {string} aad */
  const seal = (plain, aad) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', legacyKey, iv);
    cipher.setAAD(Buffer.from(aad));
    const content = Buffer.concat([cipher.update(plain), cipher.final()]);
    return { blob: Buffer.concat([iv, cipher.getAuthTag(), content]).toString('base64') };
  };
  const otherBytes = Buffer.from('{"fictional":"second export of the same day"}\n');
  /**
   * One hosted export row. @param {string} id @param {string} profile @param {Buffer|null} bytes
   * @param {{objectKey?:string, hash?:string, corrupt?:boolean}} [options] objectKey: stored in
   * R2 under a key that holds nothing (missing); hash: a wrong content hash, corrupt: a flipped
   * ciphertext byte (both damaged)
   */
  const legacyExport = (id, profile, bytes, options = {}) => [
    id,
    legacySubject,
    'legacy-phone',
    profile,
    '2025-06-01',
    'jsonl',
    1_700_000_000_000,
    bytes ? legacySeal(bytes, `${legacySubject}|${id}`, options.corrupt) : null,
    seal(
      Buffer.from(
        JSON.stringify({
          profile: { name: 'Fictional profile', export: { writeMode: 'new_file' } },
          manifest: { recordCount: 1 },
        }),
      ),
      `${legacySubject}|${id}|metadata`,
    ),
    bytes?.length ?? 1,
    'myself.md.export.v1',
    options.objectKey ?? null,
    options.hash ??
      createHash('sha256')
        .update(bytes ?? '')
        .digest('hex'),
    null,
  ];
  const exportColumns = [
    'id',
    'subject',
    'device',
    'profile',
    'day',
    'format',
    'created',
    'content',
    'metadata',
    'size',
    'schema',
    'object_key',
    'content_hash',
    'upload_hash',
  ];
  /** @param {Buffer} plain @param {string} aad @param {boolean} [corrupt] */
  const legacySeal = (plain, aad, corrupt = false) => {
    const value = seal(plain, aad);
    if (!corrupt) return value;
    const bytes = Buffer.from(value.blob, 'base64');
    bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 0xff;
    return { blob: bytes.toString('base64') };
  };
  /** @param {unknown} batch */
  const seed = async (batch) => {
    const seeded = await fetch(`${origin}/v1/test/legacy-account`, {
      method: 'POST',
      headers: { Authorization: `Migration ${importSecret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(batch),
    });
    assert.equal(seeded.status, 200, await seeded.clone().text());
  };
  await seed({
    id: 'legacy-export-fixture',
    subject: legacySubject,
    tables: [
      {
        name: 'devices',
        columns: ['id', 'subject', 'name', 'created'],
        rows: [['legacy-phone', legacySubject, 'Fictional old phone', 1_700_000_000_000]],
      },
      {
        name: 'exports',
        columns: exportColumns,
        rows: [
          // Two exports of one day (writeMode new_file), a profile id that tries to leave the
          // folder, one whose stored object is gone, and one that fails its integrity check.
          legacyExport('legacy-export-1', 'legacy-profile', legacyBytes),
          legacyExport('legacy-export-2', 'legacy-profile', otherBytes),
          legacyExport('legacy-export-3', '../../escape', legacyBytes),
          legacyExport('legacy-export-damaged', 'legacy-profile', legacyBytes, {
            hash: '0'.repeat(64),
          }),
          legacyExport('legacy-export-corrupt', 'legacy-profile', legacyBytes, { corrupt: true }),
          legacyExport('legacy-export-missing', 'legacy-profile', null, {
            objectKey: 'fixture/missing-object',
          }),
        ],
      },
    ],
  });
  // A file deleted or replaced after the export started is "gone" and skipped, not a failure.
  const fileStatus = async (/** @type {string} */ id) =>
    /** @type {any} */ (
      await (
        await fetch(`${origin}/v1/test/legacy-account`, {
          method: 'POST',
          headers: { Authorization: `Migration ${importSecret}` },
          body: JSON.stringify({ subject: legacySubject, file: id }),
        })
      ).json()
    ).status;
  assert.equal(await fileStatus('legacy-export-deleted-meanwhile'), 'gone');
  assert.equal(await fileStatus('legacy-export-damaged'), 'damaged');
  assert.equal(await fileStatus('legacy-export-corrupt'), 'damaged');
  assert.equal(await fileStatus('legacy-export-missing'), 'missing');
  assert.equal(await fileStatus('legacy-export-1'), 'ok');
  // A busy account: more account files than one SQLite row holds (~2 MB), from fictional
  // receipts of assistant requests.
  for (let batch = 0; batch < 4; batch += 1)
    // oxlint-disable-next-line no-await-in-loop -- one import batch at a time
    await seed({
      id: `legacy-receipts-${batch}`,
      subject: legacySubject,
      tables: [
        {
          name: 'cloud_writes',
          columns: ['subject', 'device', 'profile', 'request', 'id', 'configuration', 'result'],
          rows: Array.from({ length: 8 }, (_, index) => [
            legacySubject,
            'legacy-phone',
            'legacy-profile',
            `fixture-request-${batch}-${index}`,
            `fixture-upload-${batch}-${index}`,
            'fixture-config',
            JSON.stringify({ note: 'x'.repeat(100_000) }),
          ]),
        },
      ],
    });
  const nextExport = await bearer('/api/cloud/export', web, 'POST');
  assert.equal(nextExport.status, 202, JSON.stringify(nextExport.value));
  assert.notEqual(nextExport.value.job_id, exportStart.value.job_id);
  // The person's export: account/ (data-inventory.md), listed in the manifest, no secrets. An
  // assistant can neither read its job nor get it as "the running one".
  assert.equal(
    (await bearer(`/api/cloud/jobs/${nextExport.value.job_id}`, agentToken)).status,
    404,
  );
  const assistantWhileRunning = await bearer('/api/cloud/export', agentToken, 'POST');
  if (assistantWhileRunning.status === 202)
    assert.notEqual(assistantWhileRunning.value.job_id, nextExport.value.job_id);
  let personal = nextExport.value;
  for (let attempt = 0; attempt < 80 && personal.status === 'running'; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- polling the store's alarm
    await new Promise((done) => setTimeout(done, 250));
    // oxlint-disable-next-line no-await-in-loop -- as above
    personal = (await bearer(`/api/cloud/jobs/${nextExport.value.job_id}`, web)).value;
  }
  assert.equal(personal.status, 'completed', JSON.stringify(personal));
  const personalZip = join(state, 'personal.zip');
  writeFileSync(
    personalZip,
    new Uint8Array(await (await fetch(personal.parts[0].url)).arrayBuffer()),
  );
  const personalListing = JSON.parse(
    execFileSync(
      'python3',
      [
        '-I',
        '-c',
        'import sys,zipfile,json\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({"manifest":json.loads(z.read("manifest.json")),"account":{i.filename:json.loads(z.read(i)) for i in z.infolist() if i.filename.startswith("account/")},"legacy":{i.filename:z.read(i).decode() for i in z.infolist() if i.filename.startswith("legacy/")}}))',
        personalZip,
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    ).toString(),
  );
  const accountFiles = /** @type {Record<string, any>} */ (personalListing.account);
  assert.deepEqual(new Set(Object.keys(accountFiles)), new Set(personalListing.manifest.account));
  assert.ok(
    Array.isArray(accountFiles['account/clinics.json']?.clinics),
    'clinics.json in the download',
  );
  for (const name of [
    'account/account.json',
    'account/purchases.json',
    'account/sharing.json',
    'account/family.json',
    'account/assistants.json',
    'account/jobs.json',
    'account/clinics.json',
    'account/devices.json',
    'account/history.json',
    'account/experiments.json',
    'account/purchases-before-cloud.json',
    'account/legacy-exports.json',
    'account/authorized-apps-before-cloud.json',
    'account/legacy-missing.json',
  ])
    assert.ok(name in accountFiles, `${name} is in the person's export`);
  // Before Cloud: the hosted export byte for byte under legacy/, and the phone in devices.json.
  // Each export under its own name, the escaping profile id encoded, the gone file skipped, and
  // the damaged one listed as missing rather than failing the download.
  assert.deepEqual(personalListing.legacy, {
    'legacy/exports/legacy-phone/legacy-profile/2025-06-01-legacy-export-1.jsonl':
      legacyBytes.toString(),
    'legacy/exports/legacy-phone/legacy-profile/2025-06-01-legacy-export-2.jsonl':
      otherBytes.toString(),
    'legacy/exports/legacy-phone/..%2F..%2Fescape/2025-06-01-legacy-export-3.jsonl':
      legacyBytes.toString(),
  });
  assert.deepEqual(
    new Set(
      accountFiles['account/legacy-missing.json'].files.map(
        (/** @type {any} */ f) => `${f.id}:${f.reason}`,
      ),
    ),
    new Set([
      'legacy-export-damaged:damaged',
      'legacy-export-corrupt:damaged',
      'legacy-export-missing:missing',
    ]),
  );
  assert.equal(accountFiles['account/history.json'].phone_requests.length, 32);
  assert.equal(accountFiles['account/devices.json'].phones[0].name, 'Fictional old phone');
  assert.equal(accountFiles['account/legacy-exports.json'][0].day, '2025-06-01');
  assert.equal(accountFiles['account/account.json'].region, 'us');
  assert.ok(
    accountFiles['account/jobs.json'].jobs.some(
      (/** @type {any} */ job) => job.job_id === exportStart.value.job_id,
    ),
    'the earlier export is listed',
  );
  const accountText = JSON.stringify(accountFiles);
  for (const secret of ['token', 'hash', 'secret', 'password', 'proof'])
    assert.ok(!accountText.toLowerCase().includes(`"${secret}`), `no ${secret} in account/`);

  // ------------------------------------------------------------ delete (storage-api.md)
  const live = await connected201(healthToken, healthConnect());
  const newerId = sha(newerCorpus);
  const newerRecords = (await owner(live.upload_credential, 'recordsOfArtifact', [newerId])).result;
  const stepsMetric = 'healthmd.health_data#/activity/steps';
  const newerSteps = newerRecords.find((/** @type {any} */ r) =>
    r.metric_ids.includes(stepsMetric),
  );
  const survivorIds = newerRecords
    .filter((/** @type {any} */ r) => !r.metric_ids.includes(stepsMetric))
    .map((/** @type {any} */ r) => r.record_id);
  assert.ok(newerSteps && survivorIds.length > 0);
  const survivorValues = await Promise.all(
    survivorIds.map(
      async (/** @type {string} */ id) =>
        (await owner(live.upload_credential, 'readValue', [id])).result,
    ),
  );
  const usedBefore = (await status(live.upload_credential)).value.storage.used_bytes;
  const revisionBeforeDelete = (await owner(live.upload_credential, 'revision')).result;
  /** @param {string} token @param {unknown} body */
  const deleteAs = async (token, body) => {
    const response = await fetch(`${origin}/api/cloud/delete`, {
      method: 'POST',
      headers: { Authorization: token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, value: /** @type {any} */ (await response.json()) };
  };
  const stepsSelection = { type: 'metrics', metric_ids: [stepsMetric] };
  const agentDelete = await deleteAs(agentToken, { selection: stepsSelection, confirm: 'delete' });
  assert.equal(agentDelete.status, 403);
  assert.equal(agentDelete.value.error, 'handoff_required');
  assert.equal((await deleteAs(web, { selection: stepsSelection })).status, 400, 'needs confirm');
  assert.equal(
    (
      await deleteAs(web, {
        selection: { type: 'dates', start_date: '2026-03-02', end_date: '2026-03-01' },
        confirm: 'delete',
      })
    ).status,
    400,
    'start after end',
  );
  // Delete one metric: artifacts that also hold others are redacted, and those records keep ids.
  const metricDelete = await deleteAs(web, { selection: stepsSelection, confirm: 'delete' });
  assert.equal(metricDelete.status, 200, JSON.stringify(metricDelete.value));
  assert.equal(metricDelete.value.status, 'completed');
  assert.ok(metricDelete.value.redacted_artifacts >= 3, JSON.stringify(metricDelete.value));
  assert.ok(metricDelete.value.removed_records >= 3);
  assert.deepEqual(metricDelete.value.notes, ['may_resend']);
  assert.notEqual(
    (await owner(live.upload_credential, 'revision')).result,
    revisionBeforeDelete,
    'old cursors are refused',
  );
  assert.equal(
    (await owner(live.upload_credential, 'locateRecord', [newerSteps.record_id])).result,
    null,
  );
  const survivorRows = await Promise.all(
    survivorIds.map(
      async (/** @type {string} */ id) =>
        (await owner(live.upload_credential, 'locateRecord', [id])).result,
    ),
  );
  assert.ok(survivorRows.every(Boolean), 'other records keep their ids');
  const redactedId = survivorRows[0].artifact_id;
  assert.notEqual(redactedId, newerId);
  assert.ok(survivorRows.every((/** @type {any} */ r) => r.artifact_id === redactedId));
  assert.deepEqual(
    await Promise.all(
      survivorIds.map(
        async (/** @type {string} */ id) =>
          (await owner(live.upload_credential, 'readValue', [id])).result,
      ),
    ),
    survivorValues,
    'kept values read back unchanged',
  );
  const redactedChunk = (
    await owner(live.upload_credential, 'readArtifactChunk', [redactedId, 0, 1_000_000])
  ).result;
  assert.ok(
    !Buffer.from(redactedChunk.base64, 'base64').toString().includes('4321'),
    'the deleted value is gone from the stored bytes',
  );
  const everything = (await owner(live.upload_credential, 'indexedRecords')).result;
  assert.ok(
    everything.every((/** @type {any} */ r) => !r.metric_ids.includes(stepsMetric)),
    'no record of the metric remains, in any revision',
  );
  assert.ok(
    (await owner(live.upload_credential, 'coverage')).result.every(
      (/** @type {any} */ c) => c.metric_id !== stepsMetric,
    ),
  );
  await seriesMatch(live.upload_credential, 'after a metric delete redacted files');
  const job = await bearer(`/api/cloud/jobs/${metricDelete.value.job_id}`, web);
  assert.equal(job.status, 200);
  assert.equal(job.value.kind, 'delete');
  assert.equal(job.value.removed_records, metricDelete.value.removed_records);
  assert.equal((await bearer('/api/cloud/jobs/job_unknown', web)).status, 404);
  // The same bytes sent again are accepted but stay deleted.
  const resent = await upload(
    live.upload_credential,
    healthManifest(newerCorpus, '2026-04-01'),
    newerCorpus,
  );
  assert.equal(resent.value.outcome, 'accepted', JSON.stringify(resent.value));
  assert.equal(
    (await owner(live.upload_credential, 'locateRecord', [newerSteps.record_id])).result,
    null,
  );
  assert.deepEqual(
    (
      await request('/v1/ingest/known', live.upload_credential, 'POST', {
        items: [{ artifact_kind: 'health_data_daily', owner_date: '2026-04-01', sha256: newerId }],
      })
    ).value,
    { known: [true] },
    'the app is told not to resend',
  );
  // The replaced objects leave R2 (alarm); storage drops by what was removed.
  /** @param {string} key */
  const objectExists = async (key) =>
    wrangler([
      'r2',
      'object',
      'get',
      `myself-md-cloud/${key}`,
      '--local',
      '--config',
      configPath,
      '--persist-to',
      state,
      '--file',
      join(directory, 'probe.bin'),
    ]).then(
      () => true,
      () => false,
    );
  const oldKey = `acct/${a?.account_id}/2026-04-01/${newerId}`;
  let gone = false;
  for (let attempt = 0; attempt < 20 && !gone; attempt++) {
    // Polls the alarm's cleanup; each probe is one wrangler call.
    // oxlint-disable-next-line no-await-in-loop
    gone = !(await objectExists(oldKey));
    // oxlint-disable-next-line no-await-in-loop
    if (!gone) await new Promise((done) => setTimeout(done, 250));
  }
  assert.ok(gone, 'the original object is deleted from R2');
  const usedAfter = (await status(live.upload_credential)).value.storage.used_bytes;
  assert.ok(usedAfter < usedBefore, `${usedAfter} < ${usedBefore}`);
  // Delete one app's data whole; the overview shows it gone.
  // "disconnect" goes only with an app selection.
  const badDisconnect = await deleteAs(web, {
    selection: { type: 'all' },
    confirm: 'delete',
    disconnect: true,
  });
  assert.equal(badDisconnect.status, 400, JSON.stringify(badDisconnect.value));
  // Disconnect and delete (its device was disconnected above, so none is left to disconnect).
  const wheredayDelete = await deleteAs(web, {
    selection: { type: 'app', app: 'whereday' },
    confirm: 'delete',
    disconnect: true,
  });
  assert.equal(wheredayDelete.status, 200, JSON.stringify(wheredayDelete.value));
  assert.ok(wheredayDelete.value.deleted_artifacts >= 1);
  assert.equal(wheredayDelete.value.disconnected_connections, 0);
  // Health.md is still connected, but "may resend" is about this app's devices only.
  assert.deepEqual(wheredayDelete.value.notes, []);
  const afterApps = (await bearer('/api/cloud/apps', web)).value;
  assert.ok(
    !afterApps.apps.some((/** @type {any} */ app) => app.app === 'whereday' && app.used_bytes > 0),
  );
  assert.equal(afterApps.plan.used_bytes, usedAfter - visitsBytes.length);
  // A dates delete warns that undated records stay.
  const datesDelete = await deleteAs(web, {
    selection: { type: 'dates', start_date: '1990-01-01', end_date: '1990-01-02' },
    confirm: 'delete',
  });
  assert.deepEqual(datesDelete.value.notes, ['may_resend', 'undated_kept']);
  assert.equal(datesDelete.value.removed_records, 0);
  // ------------------------------------------------------------ guardian consent (child-data-law.md)
  // A synthetic child whose guardian recorded an under-13 age: nothing is stored until a
  // verified collection consent exists. Rows are written directly; no route can verify consent.
  const childToken = await accessToken('person-child', 'healthmd-phone');
  const child = await connected201(
    childToken,
    healthConnect({ purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', 'child-1') }),
  );
  const childAccount = (
    await d1("SELECT account_id FROM cloud_accounts WHERE subject LIKE '%|person-child'")
  )[0]?.account_id;
  const guardianAccount = a?.account_id;
  const thisYear = new Date().getUTCFullYear();
  await d1(
    `INSERT INTO families(family_id,organizer,created) VALUES('fam-fixture','${guardianAccount}',0);
     INSERT INTO family_members(account_id,family_id,role,guardian,consent_age_reached,joined) VALUES('${childAccount}','fam-fixture','member','${guardianAccount}',0,0);
     INSERT INTO minor_ages(account_id,birth_month,country) VALUES('${childAccount}','${thisYear - 9}-01','US');`,
  );
  const childDay = syntheticHealthDay('2026-03-20', 9);
  const childBlocked = await upload(
    child.upload_credential,
    healthManifest(childDay, '2026-03-20'),
    childDay,
  );
  assert.equal(childBlocked.status, 403, childBlocked.text);
  assert.equal(childBlocked.value.error, 'consent_required');
  assert.equal(childBlocked.value.reason, 'guardian_consent_required');
  assert.equal(childBlocked.value.fix_url, `${origin}/dashboard/family`);
  assert.equal(
    (await status(child.upload_credential)).value.storage.used_bytes,
    0,
    'nothing stored',
  );
  const reconnectChild = await connect(
    childToken,
    healthConnect({ purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', 'child-1') }),
  );
  assert.equal(reconnectChild.status, 403);
  assert.equal(/** @type {any} */ (reconnectChild.value).reason, 'guardian_consent_required');
  const childApps = (
    await bearer('/api/cloud/apps', await dashboardToken('person-child', 'myselfmd-dashboard'))
  ).value;
  assert.equal(childApps.pending_connections[0].last_failure.reason, 'guardian_consent_required');
  // Below the age of digital consent the child's outside assistant gets nothing (read-api.md),
  // including the overview, export and jobs; the child on the web still does.
  const childAgent = await dashboardToken('person-child', 'fixture-assistant');
  for (const [path, method] of [
    ['/api/cloud/apps', 'GET'],
    ['/api/cloud/export', 'POST'],
    ['/api/cloud/jobs/job_AAAAAAAAAAAAAAAA', 'GET'],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- three independent refusals, in order
    const refusedAnswer = await bearer(String(path), childAgent, String(method));
    assert.equal(refusedAnswer.status, 403, `${method} ${path}`);
    assert.equal(refusedAnswer.value.error, 'child_assistant');
  }
  // A pending (unverified) consent doesn't count; a verified collection consent does.
  await d1(
    `INSERT INTO guardian_consents(consent_id,child,guardian,purpose,notice_version,status,requested) VALUES('c-pending','${childAccount}','${guardianAccount}','collection','v1','pending',0);`,
  );
  assert.equal(
    (await upload(child.upload_credential, healthManifest(childDay, '2026-03-20'), childDay))
      .status,
    403,
  );
  await d1(
    `UPDATE guardian_consents SET status='verified',method='signed_form',evidence='fixture',verified=1 WHERE consent_id='c-pending';`,
  );
  const allowed = await upload(
    child.upload_credential,
    healthManifest(childDay, '2026-03-20'),
    childDay,
  );
  assert.equal(allowed.value.outcome, 'accepted', allowed.text);
  // Past the age, no consent is needed.
  await d1(
    `UPDATE minor_ages SET birth_month='${thisYear - 20}-01' WHERE account_id='${childAccount}'; DELETE FROM guardian_consents;`,
  );
  const adultDay = syntheticHealthDay('2026-03-21', 10);
  assert.equal(
    (await upload(child.upload_credential, healthManifest(adultDay, '2026-03-21'), adultDay)).value
      .outcome,
    'accepted',
  );

  // ------------------------------------------------------------ account deletion (storage-api.md)
  // A fresh person stores a day and an export, then deletes the account: everything goes at
  // once, the stored objects are removed, and the purchase can be bound again.
  const leaver = await connected201(await accessToken('person-leaving', 'healthmd-phone'), {
    ...healthConnect(),
    purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', 'leaving-1'),
  });
  const leaverDay = syntheticHealthDay('2026-04-01', 5);
  assert.equal(
    (await upload(leaver.upload_credential, healthManifest(leaverDay, '2026-04-01'), leaverDay))
      .value.outcome,
    'accepted',
  );
  const leaverWeb = await dashboardToken('person-leaving', 'myselfmd-dashboard');
  let leaverExport = (await bearer('/api/cloud/export', leaverWeb, 'POST')).value;
  for (let attempt = 0; attempt < 80 && leaverExport.status === 'running'; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- polling the store's alarm
    await new Promise((done) => setTimeout(done, 250));
    // oxlint-disable-next-line no-await-in-loop -- as above
    leaverExport = (await bearer(`/api/cloud/jobs/${leaverExport.job_id}`, leaverWeb)).value;
  }
  assert.equal(leaverExport.status, 'completed');
  const leaverLink = leaverExport.parts[0].url;
  assert.equal((await fetch(leaverLink)).status, 200);
  /** @param {string} authorization @param {unknown} body */
  const deleteAccount = async (authorization, body) => {
    const response = await fetch(`${origin}/api/cloud/account/delete`, {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, value: /** @type {any} */ (await response.json()) };
  };
  // Sharing and family (sharing workstream): the leaver organizes a family that another person
  // joined, and shares with it. After the deletion the family passes to them, and nothing the
  // leaver shared reaches them any more.
  /** @param {string} path @param {string} authorization @param {'POST'|'PUT'} method @param {unknown} body */
  const sharingCall = async (path, authorization, method, body) => {
    const response = await fetch(`${origin}${path}`, {
      method: method === 'PUT' ? 'PUT' : 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, value: /** @type {any} */ (await response.json()) };
  };
  const stayer = await dashboardToken('person-staying', 'myselfmd-dashboard');
  assert.equal(
    (await sharingCall('/api/cloud/family', leaverWeb, 'POST', { name: 'Leavers' })).status,
    200,
  );
  const familyInvite = await sharingCall('/api/cloud/family/invites', leaverWeb, 'POST', {
    role: 'member',
  });
  const familyToken = String(familyInvite.value.invite.link).split('#')[1];
  const joined = await sharingCall(`/api/cloud/invites/${familyToken}/accept`, stayer, 'POST', {});
  assert.equal(joined.status, 200, JSON.stringify(joined.value));
  const familyShare = await sharingCall('/api/cloud/shares', leaverWeb, 'PUT', {
    intent: {
      audience: { type: 'family' },
      what: { type: 'all' },
      sensitive: [],
      from: null,
      until: null,
      detail: 'summary',
      bulk_download: false,
    },
  });
  assert.equal(familyShare.status, 200, JSON.stringify(familyShare.value));
  assert.equal((await bearer('/api/cloud/shared-with-me', stayer)).value.owners.length, 1);
  const agentAccountDelete = await deleteAccount(
    await dashboardToken('person-leaving', 'fixture-assistant'),
    { confirm: 'delete my account' },
  );
  assert.equal(agentAccountDelete.status, 403);
  assert.equal(agentAccountDelete.value.error, 'handoff_required');
  assert.equal((await deleteAccount(leaverWeb, { confirm: 'delete' })).status, 400);
  const deleted = await deleteAccount(leaverWeb, { confirm: 'delete my account' });
  assert.equal(deleted.status, 202, JSON.stringify(deleted.value));
  assert.equal(deleted.value.state, 'completed');
  // At once: the account, its credentials and its data are gone.
  assert.equal((await bearer('/api/cloud/apps', leaverWeb)).value.account, null);
  const afterDelete = await status(leaver.upload_credential);
  assert.equal(afterDelete.status, 401);
  assert.equal(afterDelete.value.reason, 'signed_out', JSON.stringify(afterDelete.value));
  const stayerFamily = (await bearer('/api/cloud/family', stayer)).value;
  assert.deepEqual(
    [stayerFamily.you.role, stayerFamily.family.members.length],
    ['organizer', 1],
    'the family passes to the member who stays',
  );
  assert.equal((await bearer('/api/cloud/shared-with-me', stayer)).value.owners.length, 0);
  // The stored objects follow in the background: the export link stops working.
  let linkStatus = 200;
  for (let attempt = 0; attempt < 80 && linkStatus === 200; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- polling the store's alarm
    await new Promise((done) => setTimeout(done, 250));
    // oxlint-disable-next-line no-await-in-loop -- as above
    linkStatus = (await fetch(leaverLink)).status;
  }
  assert.equal(linkStatus, 410, 'the export was removed from storage');
  // The app purchase may be bound again, and signing in again starts an empty account.
  const rejoined = await connected201(await accessToken('person-leaving', 'healthmd-phone'), {
    ...healthConnect(),
    purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', 'leaving-1'),
  });
  assert.equal(rejoined.status.storage.used_bytes, 0);
  assert.equal(
    (await bearer('/api/cloud/export', leaverWeb, 'POST')).value.files ?? 0,
    0,
    'nothing from before',
  );
  // Repeating is harmless.
  assert.equal((await deleteAccount(leaverWeb, { confirm: 'delete my account' })).status, 202);
  // Relatives who share with each other delete their accounts at the same moment: each deletion
  // ends the other's share into a store that is already being emptied, and both complete.
  const pair = await Promise.all(
    ['person-pair-a', 'person-pair-b'].map(async (person, index) => {
      await connected201(await accessToken(person, 'healthmd-phone'), {
        ...healthConnect(),
        purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', `pair-${index}`),
      });
      return dashboardToken(person, 'myselfmd-dashboard');
    }),
  );
  const [pairA, pairB] = /** @type {[string, string]} */ (pair);
  assert.equal(
    (await sharingCall('/api/cloud/family', pairA, 'POST', { name: 'Pair' })).status,
    200,
  );
  const pairInvite = await sharingCall('/api/cloud/family/invites', pairA, 'POST', {
    role: 'member',
  });
  const pairToken = String(pairInvite.value.invite.link).split('#')[1];
  assert.equal(
    (await sharingCall(`/api/cloud/invites/${pairToken}/accept`, pairB, 'POST', {})).status,
    200,
  );
  const pairShares = await Promise.all(
    pair.map((token) =>
      sharingCall('/api/cloud/shares', token, 'PUT', {
        intent: {
          audience: { type: 'family' },
          what: { type: 'all' },
          sensitive: [],
          from: null,
          until: null,
          detail: 'summary',
          bulk_download: false,
        },
      }),
    ),
  );
  for (const share of pairShares) assert.equal(share.status, 200, JSON.stringify(share.value));
  const together = await Promise.all(
    pair.map((token) => deleteAccount(token, { confirm: 'delete my account' })),
  );
  for (const answer of together) {
    assert.equal(answer.status, 202, JSON.stringify(answer.value));
    assert.equal(answer.value.state, 'completed');
  }

  // ------------------------------------------------------------ refresh purchase (app-api.md §5)
  // Wrapped as in connect, or bare; the stored purchase takes the new product, kind and expiry.
  const renewer = await connected201(await accessToken('person-renewing', 'healthmd-phone'), {
    ...healthConnect(),
    purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', 'renew-1'),
  });
  // Another app's active plan keeps the account's plan on, so only this app's plan lapses.
  await connected201(await accessToken('person-renewing', 'whereday-phone'), {
    app: 'whereday',
    device: { id: 'fixture-device-a', name: 'Fixture iPhone', platform: 'apple' },
    profile: { id: 'visits', name: 'Daily to myself.md', schedule: 'Every day' },
    purchase: testPurchase(
      'com.bontecou.isome.individual.yearly',
      'renew-w',
      Date.now() + 86400000,
    ),
  });
  const weekly = 'com.codybontecou.obsidianhealth.pro.weekly';
  assert.equal(
    (
      await request('/v1/connection/purchase', renewer.upload_credential, 'PUT', {
        purchase: testPurchase(weekly, 'renew-1', Date.now() + 1500),
      })
    ).status,
    200,
    'wrapped proof',
  );
  assert.equal(
    (
      await request(
        '/v1/connection/purchase',
        renewer.upload_credential,
        'PUT',
        testPurchase(weekly, 'renew-1', Date.now() + 1500),
      )
    ).status,
    200,
    'bare proof',
  );
  assert.equal(
    (
      await request('/v1/connection/purchase', renewer.upload_credential, 'PUT', {
        purchase: testPurchase(weekly, 'renew-1', Date.now() - 1),
      })
    ).status,
    402,
  );
  await new Promise((done) => setTimeout(done, 1600));
  const lapsedDay = syntheticHealthDay('2026-05-01', 3);
  const lapsed = await upload(
    renewer.upload_credential,
    healthManifest(lapsedDay, '2026-05-01'),
    lapsedDay,
  );
  assert.equal(lapsed.value.reason, 'app_plan_inactive', JSON.stringify(lapsed.value));

  // ------------------------------------------------------------ missing days (storage-api.md)
  // Over both phones of one person: complete 27 February, 2, 4 and 6 March; 5 March only partial, which counts as stored.
  const gapToken = await accessToken('person-gaps', 'healthmd-phone');
  const gapPurchase = testPurchase('com.codybontecou.obsidianhealth.unlock', 'gaps-1');
  const gapPhone = await connected201(gapToken, { ...healthConnect(), purchase: gapPurchase });
  const gapSecond = await connected201(gapToken, {
    ...healthConnect({
      device: { id: 'fixture-device-gaps', name: 'Fixture second iPhone', platform: 'apple' },
    }),
    purchase: gapPurchase,
  });
  const gapsNow = async () => {
    const answer = await bearer(
      '/api/cloud/apps',
      await dashboardToken('person-gaps', 'myselfmd-dashboard'),
    );
    const { missing_days: days, missing_dates: dates } = answer.value.apps[0];
    return { days, dates };
  };
  for (const [phone, date, partialOnly] of /** @type {const} */ ([
    [gapPhone, '2026-02-27', false],
    [gapPhone, '2026-03-02', false],
    [gapSecond, '2026-03-04', false],
    [gapPhone, '2026-03-05', true],
    [gapPhone, '2026-03-06', false],
  ])) {
    const bytes = syntheticHealthDay(date, 1);
    const manifest = healthManifest(
      bytes,
      date,
      ...(partialOnly ? [{ type: 'partial', finalized: true, covered_owner_dates: [date] }] : []),
    );
    // oxlint-disable-next-line no-await-in-loop -- one Worker, in turn
    const sent = await upload(phone.upload_credential, manifest, bytes);
    assert.equal(sent.value.outcome, 'accepted', sent.text);
    if (date === '2026-02-27')
      // oxlint-disable-next-line no-await-in-loop -- one Worker, in turn
      assert.deepEqual(await gapsNow(), { days: 0, dates: [] }, 'one day has no gap');
  }
  assert.deepEqual(await gapsNow(), {
    days: 3,
    dates: [
      { start_date: '2026-03-03', end_date: '2026-03-03' },
      { start_date: '2026-02-28', end_date: '2026-03-01' },
    ],
  });

  // ------------------------------------------------------------ timing sample (measure-first)
  // Sequential on purpose: each sample times one request on an otherwise idle Worker.
  await sample(0, 20);
  mkdirSync('.perf', { recursive: true });
  const summary = Object.fromEntries(
    Object.entries(timings).map(([name, values]) => [name, percentiles(values)]),
  );
  writeFileSync(
    '.perf/cloud-ingest-local.json',
    `${JSON.stringify({ at: new Date().toISOString(), artifactBytes: syntheticHealthDay('2026-02-01', 9).length, stages: summary }, null, 2)}\n`,
  );
  console.log('local ingest timing (ms, p50/p95):', JSON.stringify(summary));
  const errorAnswers = [...errorCodes.values()].reduce((sum, count) => sum + count, 0);
  assert.ok(errorAnswers >= 20, `the error shape was checked on real answers (${errorAnswers})`);
  console.log(
    `error shape: ${errorAnswers} error answers, codes ${[...errorCodes.keys()].join(', ')}`,
  );
  console.log('cloud app API checks passed');
  passed = true;
} finally {
  // A Worker that already died (its port was taken) never emits another exit.
  if (worker && worker.exitCode === null && worker.signalCode === null) {
    worker.kill('SIGTERM');
    await once(worker, 'exit');
  }
  identity.close();
  closeSync(output);
  if (passed) rmSync(directory, { recursive: true, force: true });
  else console.error(`Kept ${directory} (runtime.log has the Worker output).`);
}

// ---------------------------------------------------------------- helpers

/** Connect a fresh account and time one first upload, then the next.
 * @param {number} index @param {number} count @returns {Promise<void>} */
async function sample(index, count) {
  if (index === count) return;
  const bytes = syntheticHealthDay(`2026-02-${String(index + 1).padStart(2, '0')}`, 9);
  const fresh = await connected201(await accessToken(`timing-${index}`, 'healthmd-phone'), {
    ...healthConnect(),
    purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', `t${index}`),
  });
  const started = performance.now();
  const receipt = await upload(fresh.upload_credential, healthManifest(bytes, '2026-02-01'), bytes);
  (timings.total ??= []).push(performance.now() - started);
  for (const part of receipt.timing.split(', ')) {
    const [name, duration] = part.split(';dur=');
    if (name && duration) (timings[name] ??= []).push(Number(duration));
  }
  return sample(index + 1, count);
}

/** @param {number} attempts @returns {Promise<void>} */
async function ready(attempts) {
  try {
    if ((await fetch(`${origin}/health`)).ok) return;
  } catch {}
  if (!attempts) throw new Error(readFileSync(logPath, 'utf8').slice(-4000));
  await new Promise((resolve) => setTimeout(resolve, 100));
  return ready(attempts - 1);
}

/** @param {string} subject @param {string} client @param {string} [scope] */
async function accessToken(subject, client, scope = 'myselfmd.connect') {
  return new SignJWT({ scope, azp: client })
    .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
    .setIssuer(issuer)
    .setAudience(`${origin}/v1`)
    .setSubject(subject)
    .setExpirationTime('5m')
    .sign(privateKey);
}

/** @param {string} productId @param {string} reference @param {number|null} [expiresAt] */
function testPurchase(productId, reference, expiresAt = null) {
  return { store: 'test', product_id: productId, reference, expires_at: expiresAt };
}

/** @param {Record<string, unknown>} [overrides] */
function healthConnect(overrides = {}) {
  return {
    app: 'health_md',
    device: { id: 'fixture-device-a', name: 'Fixture iPhone', platform: 'apple' },
    profile: { id: 'daily', name: 'Daily to myself.md', schedule: 'Every day at 07:00' },
    purchase: testPurchase('com.codybontecou.obsidianhealth.unlock', 'h1'),
    ...overrides,
  };
}

/** Connect and require success. @param {string} token @param {unknown} body @param {Record<string,string>} [headers] */
async function connected201(token, body, headers) {
  const result = await connect(token, body, headers);
  assert.equal(result.status, 201, JSON.stringify(result.value));
  return /** @type {any} */ (result.value);
}

/** @param {string|null} token @param {unknown} body @param {Record<string,string>} [headers] */
async function connect(token, body, headers = {}) {
  const response = await fetch(`${origin}/v1/connections`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, value: /** @type {unknown} */ (await response.json()) };
}

/** @param {string} path @param {string} credential @param {string} [method] @param {unknown} [body] */
async function request(path, credential, method = 'GET', body) {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, value: /** @type {any} */ (await response.json()) };
}

/** A sorted copy (default order). @template T @param {T[]} list */
function sortedCopy(list) {
  // oxlint-disable-next-line no-array-sort -- Sorts a fresh copy; ES2022 types do not include toSorted.
  return [...list].sort();
}

/** A dashboard or assistant OAuth token (audience /mcp unless given, scope myselfmd).
 * @param {string} subject @param {string} client @param {string} [resource] */
async function dashboardToken(subject, client, resource = '/mcp') {
  const jwt = await new SignJWT({ scope: 'myselfmd', azp: client })
    .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
    .setIssuer(issuer)
    .setAudience(`${origin}${resource}`)
    .setSubject(subject)
    .setExpirationTime('10m')
    .sign(privateKey);
  return `Bearer ${jwt}`;
}

/** @param {string} path @param {string} authorization @param {string} [method] */
async function bearer(path, authorization, method = 'GET') {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: { Authorization: authorization },
  });
  return { status: response.status, value: /** @type {any} */ (await response.json()) };
}

/** The fixture-only owner index route (ALLOW_HTTP_DEV=1). @param {string} credential @param {string} op @param {unknown[]} [args] */
async function owner(credential, op, args = []) {
  const result = await request('/v1/test/owner-index', credential, 'POST', { op, args });
  assert.equal(result.status, 200, JSON.stringify(result.value));
  return result.value;
}

/** The series index matches `records`: every id recomputes from its run, after redactions too
 * (docs/cloud/series-index.md). @param {string} credential @param {string} when */
async function seriesMatch(credential, when) {
  const check = (await owner(credential, 'seriesCheck')).result;
  assert.deepEqual(check.problems, [], `series index ${when}`);
  assert.ok(check.records > 0, `series index ${when}: records`);
  return check;
}

/** @param {string} credential */
function status(credential) {
  return request('/v1/connection', credential);
}

/** @param {string} credential @param {object} manifest @param {Uint8Array} bytes */
async function upload(credential, manifest, bytes) {
  const line = new TextEncoder().encode(`${JSON.stringify(manifest)}\n`);
  const body = new Uint8Array(line.length + bytes.length);
  body.set(line);
  body.set(bytes, line.length);
  const response = await fetch(`${origin}/v1/ingest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${credential}`,
      'Content-Type': 'application/x-healthmd-agent-data-ingest',
    },
    body,
  });
  const text = await response.text();
  return {
    status: response.status,
    text,
    value: /** @type {any} */ (JSON.parse(text)),
    timing: response.headers.get('server-timing') ?? '',
  };
}

/** @param {Uint8Array} bytes */
function sha(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** A synthetic Health.md daily export (fictional values). @param {string} date @param {number} seed */
function syntheticHealthDay(date, seed) {
  return new TextEncoder().encode(
    JSON.stringify({
      schema: 'healthmd.health_data',
      schema_version: 8,
      date,
      activity: { steps: 1000 + seed, note: 'synthetic' },
      samples: Array.from({ length: 200 }, (_, index) => ({ i: index, v: (index * seed) % 97 })),
    }),
  );
}

/** @param {number} size @param {string} label */
function paddedArtifact(size, label) {
  const bytes = new Uint8Array(size).fill(32);
  bytes.set(new TextEncoder().encode(label).subarray(0, size));
  return bytes;
}

/** @param {Uint8Array} bytes @param {string} date @param {object} [completeness] */
function healthManifest(bytes, date, completeness = { type: 'complete' }) {
  return {
    schema: 'healthmd.agent_data_ingest',
    schema_version: 1,
    artifact_kind: 'health_data_daily',
    platform: 'apple',
    artifact_schema: 'healthmd.health_data',
    artifact_schema_version: 8,
    owner_date: date,
    physical_format: 'json',
    media_type: 'application/json',
    byte_count: bytes.length,
    sha256: sha(bytes),
    completeness,
  };
}

/** @param {string} date */
function syntheticVisits(date) {
  return new TextEncoder().encode(
    JSON.stringify({
      schema: 'whereday.visits',
      schema_version: 1,
      date,
      timezone: 'Etc/UTC',
      places: [
        {
          id: 'p1',
          name: 'Fixture Cafe',
          kind: 'cafe',
          latitude: 0,
          longitude: 0,
          radius_meters: 150,
        },
      ],
      visits: [
        {
          id: 'v1',
          place_id: 'p1',
          arrivedAt: `${date}T09:00:00Z`,
          departedAt: `${date}T10:00:00Z`,
        },
      ],
    }),
  );
}

/** @param {Uint8Array} bytes @param {string} date */
function visitsManifest(bytes, date) {
  return {
    schema: 'myselfmd.app_data_ingest',
    schema_version: 1,
    artifact_kind: 'whereday_visits_daily',
    platform: 'apple',
    artifact_schema: 'whereday.visits',
    artifact_schema_version: 1,
    owner_date: date,
    physical_format: 'json',
    media_type: 'application/json',
    byte_count: bytes.length,
    sha256: sha(bytes),
    completeness: { type: 'complete' },
  };
}

/** @param {string} date */
function syntheticUsage(date) {
  return new TextEncoder().encode(
    JSON.stringify({
      format: 'screentime.md.device-day.v1',
      device: { id: 'fixture-mac', name: 'Fixture Mac', platform: 'macos', kind: 'computer' },
      date,
      timezone: 'Etc/UTC',
      updatedAt: `${date}T23:59:00Z`,
      partial: false,
      records: [
        {
          type: 'applications',
          source: 'desktop-app',
          start: `${date}T09:00:00Z`,
          end: `${date}T09:30:00Z`,
          native: { identifier: 'com.example.editor' },
        },
      ],
    }),
  );
}

/** @param {Uint8Array} bytes @param {string} date */
function usageManifest(bytes, date) {
  return {
    ...visitsManifest(bytes, date),
    artifact_kind: 'screentime_device_day',
    platform: 'macos',
    artifact_schema: 'screentime.md.device-day',
  };
}

/** @param {string} sql @returns {Promise<Record<string, string>[]>} */
async function d1(sql) {
  const child = spawn(
    absolutePath('node_modules/.bin/wrangler'),
    [
      'd1',
      'execute',
      'myself-md-directory',
      '--config',
      configPath,
      '--local',
      '--persist-to',
      state,
      '--json',
      '--command',
      sql,
    ],
    { stdio: ['ignore', 'pipe', output] },
  );
  let text = '';
  child.stdout?.on('data', (chunk) => (text += chunk));
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  return JSON.parse(text)[0].results;
}

/** @param {number[]} values */
function percentiles(values) {
  // oxlint-disable-next-line no-array-sort -- The typed copy is owned here; ES2022 types do not include toSorted.
  const sorted = Float64Array.from(values).sort();
  const at = (/** @type {number} */ p) =>
    sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  return { p50: Number(at(0.5).toFixed(1)), p95: Number(at(0.95).toFixed(1)) };
}
