// End to end against the deployed staging Worker (docs/cloud/staging.md), over HTTPS, the way an app
// and the web page use it: the fictional reviewer signs in through the real OAuth flow, Health.md
// connects with a test purchase and uploads a synthetic day, screentime.md uploads a phone's evening
// and next morning and the web reads screentime.late_phone_minutes from /api/cloud/series, then the
// web reads Apps and storage, deletes those days and disconnects. App sessions share the test
// account, so the check uses and deletes only the reserved days 1999-12-31 and 2000-01-01. Timings per step go to stdout (measure-first); no
// values or credentials are printed. On a Health.md host (staging-cloud.healthmd.app) screentime.md
// can't sign in (its app client stays on the first host), so that part is a refusal instead, and the
// web app must carry the Health.md mark.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

/** @param {Uint8Array|string} value */
const sha = (value) => createHash('sha256').update(value).digest('hex');
const b64url = (/** @type {Buffer} */ value) => value.toString('base64url');

/** @type {Record<string, number>} */
const timings = {};
/** @template T @param {string} name @param {() => Promise<T>} step @returns {Promise<T>} */
async function timed(name, step) {
  const start = performance.now();
  try {
    return await step();
  } finally {
    timings[name] = Math.round(performance.now() - start);
  }
}

/** @param {Response} response */
function cookiesOf(response) {
  return response.headers.getSetCookie().map((value) => value.split(';')[0] ?? '');
}

/** Sign in as the reviewer for one OAuth client; returns its access token.
 * @param {{origin:string,issuer:string,password:string,username?:string}} target
 * @param {{client:string,redirect:string,scope:string}} client */
export async function signIn(target, client) {
  const verifier = b64url(randomBytes(32));
  const state = b64url(randomBytes(16));
  const authorize = new URL(`${target.issuer}/protocol/openid-connect/auth`);
  authorize.search = new URLSearchParams({
    client_id: client.client,
    response_type: 'code',
    scope: client.scope,
    redirect_uri: client.redirect,
    code_challenge: b64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    state,
  }).toString();
  const start = await fetch(authorize, { redirect: 'manual' });
  assert.ok(start.status >= 300 && start.status < 400, `authorize ${start.status}`);
  const login = new URL(start.headers.get('location') ?? '', target.origin);
  /** @type {string[]} */
  const cookies = cookiesOf(start);
  const response = await fetch(`${target.issuer}/reviewer-login`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Origin: target.origin,
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(cookies.length ? { Cookie: cookies.join('; ') } : {}),
    },
    body: new URLSearchParams({
      username: target.username ?? 'reviewer',
      password: target.password,
      oauth_query: login.search.slice(1),
    }),
  });
  const callback = client.redirect.split('?')[0] ?? client.redirect;
  // Follow the provider's own redirects (consent for first-party clients) until the callback.
  /** @param {Response} current @param {number} hops @returns {Promise<string>} */
  const follow = async (current, hops) => {
    assert.ok(hops < 5, 'sign-in did not reach the callback');
    assert.ok(
      current.status >= 300 && current.status < 400,
      `${client.client} sign-in hop ${hops} ${current.status}: ${(await current.text()).slice(0, 200)}`,
    );
    cookies.push(...cookiesOf(current));
    const next = new URL(current.headers.get('location') ?? '', target.origin);
    if (`${next.protocol}//${next.host}${next.pathname}`.startsWith(callback)) {
      assert.equal(next.searchParams.get('state'), state);
      const code = next.searchParams.get('code');
      assert.ok(code, `no code: ${next.searchParams.get('error') ?? ''}`);
      const token = await fetch(`${target.issuer}/protocol/openid-connect/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: client.client,
          code,
          redirect_uri: client.redirect,
          code_verifier: verifier,
        }),
      });
      const body = /** @type {{access_token?:string}} */ (await token.json());
      assert.equal(token.status, 200, JSON.stringify(body));
      assert.ok(body.access_token);
      return body.access_token;
    }
    const consent = next.pathname.endsWith('/consent');
    return follow(
      await fetch(consent ? `${target.issuer}/consent` : next, {
        method: consent ? 'POST' : 'GET',
        redirect: 'manual',
        headers: {
          ...(cookies.length ? { Cookie: cookies.join('; ') } : {}),
          ...(consent
            ? { Origin: target.origin, 'Content-Type': 'application/x-www-form-urlencoded' }
            : {}),
        },
        ...(consent
          ? { body: new URLSearchParams({ accept: 'true', oauth_query: next.search.slice(1) }) }
          : {}),
      }),
      hops + 1,
    );
  };
  return follow(response, 0);
}

/** @param {{origin:string,issuer:string,password:string,brand?:string}} target */
export async function stagingEndToEnd(target) {
  const { origin } = target;
  const healthmd = target.brand === 'healthmd';
  for (const key of Object.keys(timings)) delete timings[key];
  const run = `e2e-${Date.now().toString(36)}`;
  const appToken = await timed('sign_in_app', () =>
    signIn(target, {
      client: 'healthmd-phone',
      redirect: 'healthmd://myself-md/oauth',
      scope: 'myselfmd.connect',
    }),
  );
  const screentime = {
    client: 'screentime-phone',
    redirect: 'screentimemd://myself-md/oauth',
    scope: 'myselfmd.connect',
  };
  const screenToken = healthmd
    ? await timed('screentime_refused', () =>
        signIn(target, screentime).then(
          () => assert.fail('screentime.md signed in on the Health.md host'),
          (/** @type {unknown} */ error) => {
            // Refused at authorize or with no code: never a token.
            assert.ok(
              error instanceof assert.AssertionError &&
                /authorize|no code|sign-in hop/.test(error.message),
              String(error),
            );
            return '';
          },
        ),
      )
    : await timed('sign_in_screentime', () => signIn(target, screentime));
  if (healthmd) {
    const page = await fetch(`${origin}/dashboard/apps`).then((response) => response.text());
    assert.match(page, /<html lang="en" data-brand="healthmd">/, 'the web app says Health.md');
  }
  const web = await timed('sign_in_web', () =>
    signIn(target, {
      client: 'myselfmd-dashboard',
      redirect: `${origin}/dashboard/callback`,
      scope: 'openid profile email myselfmd offline_access',
    }),
  );

  const connectResponse = await timed('connect', () =>
    fetch(`${origin}/v1/connections`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${appToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app: 'health_md',
        device: { id: 'staging-e2e', name: 'Staging e2e', platform: 'apple' },
        profile: { id: 'daily', name: 'Daily to myself.md', schedule: 'Every day at 07:00' },
        purchase: {
          store: 'test',
          product_id: 'com.codybontecou.obsidianhealth.unlock',
          reference: `staging-${run}`,
          expires_at: null,
        },
      }),
    }),
  );
  const connected = /** @type {any} */ (await connectResponse.json());
  assert.equal(connectResponse.status, 201, JSON.stringify(connected));
  const credential = String(connected.upload_credential);

  // A date reserved for this check: the test account is shared with the app sessions, so the check
  // deletes only this day, never an app's data.
  const date = '2000-01-01';
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      schema: 'healthmd.health_data',
      schema_version: 8,
      date,
      // Unique per run: bytes deleted by an earlier run stay deleted (tombstones).
      activity: { steps: 1234, note: `synthetic ${run}` },
      samples: Array.from({ length: 200 }, (_, index) => ({ i: index, v: (index * 7) % 97 })),
    }),
  );
  const manifest = {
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
    completeness: { type: 'complete' },
  };
  const upload = async () => {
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
    return {
      status: response.status,
      timing: response.headers.get('server-timing'),
      value: /** @type {any} */ (await response.json()),
    };
  };
  const first = await timed('ingest_first', upload);
  assert.equal(first.value.outcome, 'accepted', JSON.stringify(first.value));
  const repeat = await timed('ingest_repeat', upload);
  assert.equal(repeat.value.outcome, 'accepted');
  const known = await fetch(`${origin}/v1/ingest/known`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [{ artifact_kind: 'health_data_daily', owner_date: date, sha256: sha(bytes) }],
    }),
  }).then((response) => response.json());
  assert.deepEqual(known, { known: [true] });
  const status = /** @type {any} */ (
    await fetch(`${origin}/v1/connection`, {
      headers: { Authorization: `Bearer ${credential}` },
    }).then((response) => response.json())
  );
  assert.ok(status.storage.used_bytes >= bytes.length, 'stored');

  /** @param {string} path @param {string} [method] @param {unknown} [body] */
  const webCall = async (path, method = 'GET', body) => {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${web}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, value: /** @type {any} */ (await response.json()) };
  };
  // Late phone use: 20 minutes from 23:00 on the evening and 15 minutes from 01:00 the next morning
  // make 35 minutes for 1999-12-31, final once both days are stored (core/late-phone-use.js).
  const evening = '1999-12-31';
  const screen = healthmd ? null : await connectApp(origin, screenToken, 'screentime_md', run);
  if (screen)
    for (const [day, record] of /** @type {const} */ ([
      [evening, usage(`${evening}T23:00:00Z`, `${date}T00:00:00Z`, 20)],
      [date, usage(`${date}T01:00:00Z`, `${date}T02:00:00Z`, 15)],
    ])) {
      // oxlint-disable-next-line no-await-in-loop -- two days, in order
      const sent = await ingest(origin, screen.credential, 'screentime_device_day', day, {
        format: 'screentime.md.device-day.v1',
        device: { id: 'staging-e2e-phone', name: 'Staging e2e', platform: 'ios', kind: 'phone' },
        date: day,
        timezone: 'Etc/UTC',
        updatedAt: `${day}T23:59:00Z`,
        partial: false,
        run,
        records: [record],
      });
      assert.equal(sent.outcome, 'accepted', JSON.stringify(sent));
    }
  /** @param {number} attempt @returns {Promise<any>} */
  const poll = async (attempt) => {
    const series = await webCall(
      `/api/cloud/series?metric=screentime.late_phone_minutes&start=${evening}&end=${evening}`,
    );
    assert.equal(series.status, 200, JSON.stringify(series.value));
    const day = series.value.series[0]?.days[0];
    if ((day && !day.provisional) || attempt >= 30) return day;
    await new Promise((done) => setTimeout(done, 1000));
    return poll(attempt + 1);
  };
  if (screen) {
    const lateUse = await timed('late_use_series', () => poll(0));
    assert.deepEqual(lateUse, { date: evening, value: 35, provisional: false }, 'late phone use');
  }

  const overview = await timed('apps_overview', () => webCall('/api/cloud/apps'));
  assert.equal(overview.status, 200, JSON.stringify(overview.value));
  const health = overview.value.apps.find((/** @type {any} */ app) => app.app === 'health_md');
  assert.ok(health?.artifacts >= 1, 'Health.md data shows on Apps and storage');
  const connection = health.connections.find(
    (/** @type {any} */ item) => item.connection_id === connected.connection_id,
  );
  assert.ok(connection, 'the new connection is listed');
  assert.equal(overview.value.manage_url, `${origin}/dashboard/apps`);

  const deleted = await timed('delete_day', () =>
    webCall('/api/cloud/delete', 'POST', {
      selection: { type: 'dates', start_date: evening, end_date: date },
      confirm: 'delete',
    }),
  );
  assert.equal(deleted.status, 200, JSON.stringify(deleted.value));
  assert.equal(deleted.value.status, 'completed');
  const job = await webCall(`/api/cloud/jobs/${deleted.value.job_id}`);
  assert.equal(job.value.job_id, deleted.value.job_id);
  assert.ok(deleted.value.deleted_artifacts >= 1, 'the day was deleted');
  const after = await webCall('/api/cloud/apps');
  const healthAfter = after.value.apps.find((/** @type {any} */ app) => app.app === 'health_md');
  assert.notEqual(healthAfter?.first_date, date, 'the reserved day is gone');
  const gone = await webCall(
    `/api/cloud/series?metric=screentime.late_phone_minutes&start=${evening}&end=${evening}`,
  );
  assert.deepEqual(gone.value.series[0]?.days, [], 'late phone use is gone with its days');

  const disconnect = await timed('disconnect', () =>
    webCall(`/api/cloud/connections/${connected.connection_id}/disconnect`, 'POST'),
  );
  assert.equal(disconnect.status, 200, JSON.stringify(disconnect.value));
  const refused = await upload();
  assert.equal(refused.status, 401);
  assert.equal(refused.value.reason, 'disconnected');
  if (screen) {
    const screenOff = await webCall(
      `/api/cloud/connections/${screen.connection_id}/disconnect`,
      'POST',
    );
    assert.equal(screenOff.status, 200, JSON.stringify(screenOff.value));
  }

  console.log(
    JSON.stringify({ origin, run, timings_ms: timings, first_ingest_server_timing: first.timing }),
  );
  console.log(`staging end-to-end passed: ${origin}`);
}

/** One fictional app record of a screentime.md phone day.
 * @param {string} start @param {string} end @param {number} minutes */
function usage(start, end, minutes) {
  return {
    type: 'applications',
    source: 'native-usage',
    start,
    end,
    native: {
      identifier: 'com.sample.chat',
      displayName: 'Sample chat',
      durationMs: minutes * 60_000,
      granularity: 'hourly-aggregate',
      deviceName: 'Staging e2e',
    },
  };
}

/** Connect an app with a test purchase. @param {string} origin @param {string} token
 * @param {'screentime_md'} app @param {string} run @returns {Promise<{connection_id:string, credential:string}>} */
async function connectApp(origin, token, app, run) {
  const response = await fetch(`${origin}/v1/connections`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      app,
      device: { id: `staging-e2e-${app}`, name: 'Staging e2e', platform: 'apple' },
      profile: { id: 'daily', name: 'Daily to myself.md', schedule: 'Every day' },
      purchase: {
        store: 'test',
        product_id: 'tech.isolated.screentime.lifetime',
        reference: `staging-${app}-${run}`,
        expires_at: null,
      },
    }),
  });
  const value = /** @type {any} */ (await response.json());
  assert.equal(response.status, 201, JSON.stringify(value));
  return { connection_id: value.connection_id, credential: String(value.upload_credential) };
}

/** Upload one JSON app file. @param {string} origin @param {string} credential @param {string} kind
 * @param {string} date @param {unknown} content @returns {Promise<any>} */
async function ingest(origin, credential, kind, date, content) {
  const bytes = new TextEncoder().encode(JSON.stringify(content));
  const line = new TextEncoder().encode(
    `${JSON.stringify({
      schema: 'myselfmd.app_data_ingest',
      schema_version: 1,
      artifact_kind: kind,
      platform: 'apple',
      artifact_schema: 'screentime.md.device-day',
      artifact_schema_version: 1,
      owner_date: date,
      physical_format: 'json',
      media_type: 'application/json',
      byte_count: bytes.length,
      sha256: sha(bytes),
      completeness: { type: 'complete' },
    })}\n`,
  );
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
  return response.json();
}

/** Synthetic testers (docs/cloud/staging.md): tester-12 signs in, connects Health.md and lands in
 * the EU; its uploaded file is in the EU bucket and not the US one; a wrong password is refused;
 * deleting the account removes the file and signing in again gives a new, empty account. Uses only
 * tester-12.
 * @param {{origin:string,issuer:string,password:string}} target
 * @param {(region:'us'|'eu', key:string) => boolean} objectExists Reads the staging bucket directly. */
export async function stagingTesters(target, objectExists) {
  const tester = { ...target, username: 'tester-12' };
  await assert.rejects(
    signIn({ ...tester, password: `${target.password}x` }, dashboard(target)),
    'a wrong password is refused',
  );
  const web = await signIn(tester, dashboard(target));
  const phone = await signIn(tester, {
    client: 'healthmd-phone',
    redirect: 'healthmd://myself-md/oauth',
    scope: 'myselfmd.connect',
  });
  /** @param {string} token @param {string} path @param {string} [method] @param {unknown} [body] */
  const call = async (token, path, method = 'GET', body) => {
    const response = await fetch(`${target.origin}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, value: /** @type {any} */ (await response.json()) };
  };
  const connected = await call(phone, '/v1/connections', 'POST', {
    app: 'health_md',
    device: { id: 'tester-12-phone', name: 'Synthetic phone', platform: 'apple' },
    profile: { id: 'daily', name: 'Daily to myself.md', schedule: 'Every day' },
    purchase: {
      store: 'test',
      product_id: 'com.codybontecou.obsidianhealth.unlock',
      reference: `tester-12-${Date.now()}`,
      expires_at: null,
    },
  });
  assert.equal(connected.status, 201, JSON.stringify(connected.value));
  assert.equal((await call(web, '/api/cloud/apps')).value.account.region, 'eu');
  // Where the bytes are: one synthetic day, then its R2 key from the export link's account id.
  const date = '2000-01-02';
  const bytes = new TextEncoder().encode(
    JSON.stringify({ schema: 'healthmd.health_data', schema_version: 8, date, run: Date.now() }),
  );
  const line = new TextEncoder().encode(
    `${JSON.stringify({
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
      completeness: { type: 'complete' },
    })}\n`,
  );
  const body = new Uint8Array(line.length + bytes.length);
  body.set(line);
  body.set(bytes, line.length);
  const stored = await fetch(`${target.origin}/v1/ingest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${connected.value.upload_credential}`,
      'Content-Type': 'application/x-healthmd-agent-data-ingest',
    },
    body,
  });
  assert.equal(stored.status, 200, await stored.clone().text());
  /** @type {any} */
  let job = (await call(web, '/api/cloud/export', 'POST')).value;
  for (let attempt = 0; attempt < 60 && job.status === 'running'; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- polling the export job
    await new Promise((done) => setTimeout(done, 1000));
    // oxlint-disable-next-line no-await-in-loop -- as above
    job = (await call(web, `/api/cloud/jobs/${job.job_id}`)).value;
  }
  assert.equal(job.status, 'completed', JSON.stringify(job));
  const [, region, accountId] =
    /\/api\/cloud\/exports\/(us|eu)\/([A-Za-z0-9_-]+)\//.exec(job.parts[0].url) ?? [];
  assert.equal(region, 'eu', 'the export link is in the EU');
  const key = `acct/${accountId}/${date}/${sha(bytes)}`;
  assert.ok(objectExists('eu', key), 'the file is in the EU bucket');
  assert.ok(!objectExists('us', key), 'and not in the US bucket');
  assert.ok(objectExists('eu', `acct/${accountId}/exports/${job.job_id}/part-1.zip`));
  const deleted = await call(web, '/api/cloud/account/delete', 'POST', {
    confirm: 'delete my account',
  });
  assert.equal(deleted.status, 202, JSON.stringify(deleted.value));
  assert.equal(deleted.value.state, 'completed', JSON.stringify(deleted.value));
  // The store's alarm removes the account's files from the EU bucket.
  /** @param {number} attempt @returns {Promise<boolean>} */
  const gone = async (attempt) => {
    if (!objectExists('eu', key)) return true;
    if (attempt >= 20) return false;
    await new Promise((done) => setTimeout(done, 3000));
    return gone(attempt + 1);
  };
  assert.ok(await gone(0), 'deleting the account removed the file');
  const again = await signIn(tester, dashboard(target));
  const fresh = (await call(again, '/api/cloud/apps')).value;
  assert.equal(fresh.account, null, 'a new, empty account after deletion');
  console.log(`staging testers passed: ${target.origin}`);
}

/** @param {{origin:string}} target */
function dashboard(target) {
  return {
    client: 'myselfmd-dashboard',
    redirect: `${target.origin}/dashboard/callback`,
    scope: 'openid profile email myselfmd offline_access',
  };
}
