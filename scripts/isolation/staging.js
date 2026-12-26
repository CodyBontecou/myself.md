// The deployed staging Worker as a target: real OAuth sign-ins as the synthetic testers
// (docs/cloud/staging.md). There are twelve, three of them in the EU, and they belong to this
// suite: each run deletes what an earlier one left. Run one at a time.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

/** @typedef {import('./local.js').ClientKind} ClientKind */
/** @typedef {import('./local.js').OAuthClient} OAuthClient */
/** @typedef {{username:string, cookies:Map<string,string>|null, login:Promise<void>|null, tokens:Map<ClientKind, Promise<{token:string, until:number}>>}} Account */

const run = promisify(execFile);
/** @param {number} ms */
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const settled = () => undefined;

/** Fetch, waiting out the sign-in server's per-address limit. @param {string|URL} url @param {RequestInit} [init] @param {number} [tries] @returns {Promise<Response>} */
async function patient(url, init, tries = 4) {
  const response = await fetch(url, { redirect: 'manual', ...init });
  if (response.status !== 429 || !tries) return response;
  await response.body?.cancel();
  const seconds = Number(
    response.headers.get('x-retry-after') ?? response.headers.get('retry-after') ?? 10,
  );
  await wait((Math.min(seconds, 60) + 0.5) * 1000);
  return patient(url, init, tries - 1);
}

/** @param {Account} account @param {Response} response */
function keepCookies(account, response) {
  account.cookies ??= new Map();
  for (const cookie of response.headers.getSetCookie()) {
    const [pair] = cookie.split(';');
    const at = String(pair).indexOf('=');
    account.cookies.set(String(pair).slice(0, at), String(pair).slice(at + 1));
  }
}

/** @param {Account} account */
const cookieHeader = (account) =>
  [...(account.cookies ?? [])].map(([name, value]) => `${name}=${value}`).join('; ');

/** @param {string} base @returns {Promise<import('./local.js').Target>} */
export async function stagingTarget(base) {
  const origin = new URL(base).origin;
  assert.notEqual(new URL(origin).hostname, 'myself.md', 'never production');
  const secrets = JSON.parse(
    readFileSync(join(homedir(), '.config/myself-md-staging/synthetic.json'), 'utf8'),
  );
  const issuer = `${origin}/auth/realms/myselfmd`;
  assert.equal(new URL(secrets.loginURL).origin, origin, 'the password belongs to this origin');

  /** Register an MCP client, as any assistant can. @param {string} name @returns {Promise<OAuthClient>} */
  async function register(name) {
    const redirect = 'http://127.0.0.1:8976/callback';
    const scope = 'myselfmd offline_access';
    const registered = await patient(`${issuer}/oauth2/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: name,
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope,
      }),
    });
    const registration = /** @type {any} */ (await registered.json());
    assert.ok(registration.client_id, `register ${registered.status}`);
    // The resource as MCP clients send it (RFC 8707); without it the token isn't for /mcp.
    return { client: registration.client_id, redirect, scope, resource: `${origin}/mcp` };
  }
  /** @type {Record<ClientKind, OAuthClient>} */
  const clients = {
    health_md: app('healthmd-phone', 'healthmd://myself-md/oauth'),
    whereday: app('whereday-phone', 'whereday://myself-md/oauth'),
    screentime_md: app('screentime-phone', 'screentimemd://myself-md/oauth'),
    web: {
      client: 'myselfmd-dashboard',
      redirect: `${origin}/dashboard/callback`,
      scope: 'openid profile email myselfmd offline_access',
    },
    assistant: await register('Isolation suite assistant'),
    chatgpt: {
      ...(await register('Isolation suite on the ChatGPT connection')),
      resource: `${origin}/mcp/chatgpt`,
    },
  };

  /** @type {Map<string, Account>} */
  const accounts = new Map();
  const us = Array.from({ length: 9 }, (_, index) => `tester-${index + 1}`);
  const eu = ['tester-10', 'tester-11', 'tester-12'];

  /** Ask for an authorization code over the person's browser session, signing in first if there is
   * none and accepting the consent page. @param {Account} account @param {OAuthClient} client
   * @returns {Promise<{code:string|null, verifier:string, why:string, consented:boolean}>} no code
   * when refused; `consented`: the person was asked to allow the client */
  async function codeFor(account, client) {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(16).toString('base64url');
    let consented = false;
    let next = new URL(`${issuer}/protocol/openid-connect/auth`);
    next.search = new URLSearchParams({
      client_id: client.client,
      response_type: 'code',
      scope: client.scope,
      redirect_uri: client.redirect,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      state,
      ...(client.resource ? { resource: client.resource } : {}),
    }).toString();
    /** @type {RequestInit} */
    let init = {};
    for (let hop = 0; hop < 8; hop += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each redirect needs the previous answer
      const response = await patient(next, {
        ...init,
        headers: { ...init.headers, Cookie: cookieHeader(account) },
      });
      keepCookies(account, response);
      const location = response.headers.get('location');
      // Only a real refusal counts as one.
      assert.ok(
        response.status !== 429 && response.status < 500,
        `${client.client} hop ${hop}: ${response.status}`,
      );
      if (!location)
        return { code: null, verifier, why: `hop ${hop}: ${response.status}`, consented };
      next = new URL(location, origin);
      init = {};
      if (next.href.startsWith(client.redirect)) {
        const code = next.searchParams.get('code');
        if (code) assert.equal(next.searchParams.get('state'), state);
        return { code, verifier, why: String(next.searchParams.get('error')), consented };
      }
      const query = next.search.slice(1);
      const form = { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' };
      if (next.pathname.endsWith('/consent')) {
        consented = true;
        next = new URL(`${issuer}/consent`);
        init = {
          method: 'POST',
          headers: form,
          body: new URLSearchParams({ accept: 'true', oauth_query: query }),
        };
      } else if (next.pathname.endsWith('/login')) {
        next = new URL(`${issuer}/reviewer-login`);
        init = {
          method: 'POST',
          headers: form,
          body: new URLSearchParams({
            username: account.username,
            password: secrets.password,
            oauth_query: query,
          }),
        };
      }
    }
    return { code: null, verifier, why: 'too many redirects', consented };
  }
  /** One request to the token endpoint. @param {Record<string,string>} form @returns {Promise<{status:number, value:any}>} */
  async function redeem(form) {
    const response = await patient(`${issuer}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form),
    });
    assert.ok(response.status !== 429 && response.status < 500, `token: ${response.status}`);
    return { status: response.status, value: await response.json().catch(() => null) };
  }
  /** @param {Account} account @param {OAuthClient} client */
  async function authorize(account, client) {
    const { code, verifier, why } = await codeFor(account, client);
    assert.ok(code, `${account.username} ${client.client} got no code: ${why}`);
    const { status, value } = await redeem({
      grant_type: 'authorization_code',
      client_id: client.client,
      code,
      redirect_uri: client.redirect,
      code_verifier: verifier,
      ...(client.resource ? { resource: client.resource } : {}),
    });
    assert.ok(value?.access_token, `token ${status}: ${value?.error}`);
    return {
      token: String(value.access_token),
      until: Date.now() + (Number(value.expires_in ?? 300) - 60) * 1000,
    };
  }

  /** @param {string} person @param {ClientKind} client @returns {Promise<string>} */
  async function token(person, client) {
    const account = accounts.get(person);
    assert.ok(account, `${person} has no tester`);
    const known = await account.tokens.get(client);
    if (known && known.until > Date.now()) return known.token;
    if (known) account.tokens.delete(client);
    const pending = account.tokens.get(client);
    if (pending) return (await pending).token;
    // One flow at a time per person: they share a browser session.
    const before = account.login ?? Promise.resolve();
    const made = before.then(() => authorize(account, clients[client]));
    account.tokens.set(client, made);
    account.login = made.then(settled, () => {
      account.tokens.delete(client);
    });
    return (await made).token;
  }

  return {
    origin,
    local: false,
    secondHost: null,
    token,
    headers: () => ({}),
    close: async () => {},
    pay: payTestCard,
    hold: null,
    outside: null,
    // The owner's own tool; the row also goes when the account is deleted.
    list: async (accountId, on) => {
      await run(process.execPath, [
        'scripts/beta-allow.js',
        on ? 'add' : 'remove',
        accountId,
        '--config',
        'wrangler.staging.jsonc',
      ]);
    },
    oauth: {
      clients,
      register,
      redeem,
      code: (person, client) => {
        const account = accounts.get(person);
        assert.ok(account, `${person} has no tester`);
        const asked = (account.login ?? Promise.resolve()).then(() => codeFor(account, client));
        account.login = asked.then(settled, settled);
        return asked;
      },
    },
    enroll: (person, country) => {
      const username = country === 'US' ? (us.shift() ?? eu.pop()) : eu.shift();
      assert.ok(username, 'more people than testers');
      accounts.set(person, { username, cookies: null, login: null, tokens: new Map() });
    },
    forget: (person) => {
      const account = accounts.get(person);
      if (account) Object.assign(account, { cookies: null, tokens: new Map() });
    },
  };
}

/** Pay a checkout with a Stripe test card, over the API because the page asks browsers for a
 * captcha. The owner allowed reading the test-mode key from the staging secrets while the suite
 * runs. It never goes into output or errors: failures name only Stripe's status and code.
 * @param {string} checkout @param {'good'|'declined'} card */
async function payTestCard(checkout, card) {
  const file = join(homedir(), 'dev/myself.md-cloud-ingest/.local/staging/secrets.json');
  const key = String(JSON.parse(readFileSync(file, 'utf8')).STRIPE_SECRET_KEY ?? '');
  assert.ok(key.startsWith('sk_test_'), 'only a Stripe test-mode key');
  assert.match(checkout, /^cs_test_\w+$/);
  /** @param {string} path @param {Record<string,string>} form */
  const stripe = async (path, form) => {
    const response = await fetch(`https://api.stripe.com/v1${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(form),
    });
    const value = /** @type {any} */ (await response.json().catch(() => null));
    return {
      ok: response.ok,
      id: String(value?.id),
      why: `${response.status} ${value?.error?.code}`,
    };
  };
  const method = await stripe('/payment_methods', {
    type: 'card',
    'card[token]': card === 'good' ? 'tok_visa' : 'tok_chargeDeclined',
    'billing_details[name]': 'Synthetic Tester',
    'billing_details[email]': 'synthetic@example.com',
  });
  assert.ok(method.ok, `test card: ${method.why}`);
  const paid = await stripe(`/payment_pages/${checkout}/confirm`, {
    payment_method: method.id,
    expected_amount: '50',
    expected_payment_method_type: 'card',
  });
  if (card === 'good') assert.ok(paid.ok, `paying: ${paid.why}`);
  else assert.ok(!paid.ok && paid.why.includes('card_declined'), `declining: ${paid.why}`);
}

/** @param {string} client @param {string} redirect @returns {OAuthClient} */
function app(client, redirect) {
  return { client, redirect, scope: 'myselfmd.connect' };
}
/** The account a token was issued to. @param {string} token */
export function subjectOf(token) {
  return String(JSON.parse(Buffer.from(String(token.split('.')[1]), 'base64url').toString()).sub);
}
