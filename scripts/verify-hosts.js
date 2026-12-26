// Two hostnames on one Worker (docs/cloud/hosts.md): links follow the host a request came to, the
// first host keeps its own, and hosts without usage analytics record none. A local Worker with the
// production entry point answers as its first host (127.0.0.1) and as `cloud.test`, an extra host
// with the Health.md brand. Also checks that every `https://myself.md` literal is sorted.
// Synthetic data only; nothing leaves this computer.
//
//   npm run verify:hosts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { request } from 'node:http';
import { localTarget } from './isolation/local.js';
import { literalFiles } from './host-literals.js';

const started = performance.now();

// Every file with an `https://myself.md` literal is in host-literals.js, with its count and the
// reason it stays (a new one has to be sorted before it lands).
const found = new Map(
  execFileSync(
    'git',
    ['grep', '-c', '-F', 'https://myself.md', '--', 'core', 'server', 'dashboard', 'worker'],
    {
      encoding: 'utf8',
    },
  )
    .trim()
    .split('\n')
    .map((line) => {
      const at = line.lastIndexOf(':');
      return /** @type {[string, number]} */ ([line.slice(0, at), Number(line.slice(at + 1))]);
    }),
);
// Key order doesn't matter to deepEqual.
assert.deepEqual(
  Object.fromEntries(found),
  Object.fromEntries(Object.entries(literalFiles).map(([file, { count }]) => [file, count])),
  'sort the new https://myself.md literals into scripts/host-literals.js',
);
const literals = [...found.values()].reduce((sum, count) => sum + count, 0);

const cloud = 'cloud.test';
const target = await localTarget(false, { HOSTS: `healthmd http://${cloud}` });
const first = new URL(target.origin).host;
/** @type {Record<string, number>} */
const timings = {};

/** A request to the local Worker as `host`. @param {string} host @param {string} path
 * @param {{method?:string, body?:string, token?:string}} [options] */
function ask(host, path, options = {}) {
  const url = new URL(target.origin);
  return /** @type {Promise<{status:number, headers:import('node:http').IncomingHttpHeaders, value:any}>} */ (
    new Promise((resolve, reject) => {
      const outgoing = request(
        {
          host: url.hostname,
          port: url.port,
          path,
          method: options.method ?? 'GET',
          headers: {
            Host: host,
            ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
          },
        },
        (response) => {
          let text = '';
          response.on('data', (chunk) => {
            text += chunk;
          });
          response.on('end', () => {
            let value = null;
            try {
              value = JSON.parse(text);
            } catch {
              value = text;
            }
            resolve({ status: response.statusCode ?? 0, headers: response.headers, value });
          });
        },
      );
      outgoing.on('error', reject);
      outgoing.end(options.body);
    })
  );
}

try {
  let begin = performance.now();
  // The 401 that starts an assistant's sign-in names the request's own host.
  for (const host of [first, cloud]) {
    // oxlint-disable-next-line no-await-in-loop -- two hosts, in order
    const answer = await ask(host, '/mcp');
    assert.equal(answer.status, 401);
    assert.equal(
      answer.headers['www-authenticate'],
      `Bearer resource_metadata="http://${host}/.well-known/oauth-protected-resource/mcp"`,
    );
  }
  timings.unauthorized = performance.now() - begin;

  // A person's manage_url (Apps and storage) stays on the host they used.
  begin = performance.now();
  const token = await target.token('synthetic-hosts-person', 'web');
  for (const host of [first, cloud]) {
    // oxlint-disable-next-line no-await-in-loop -- two hosts, in order
    const apps = await ask(host, '/api/cloud/apps', { token });
    assert.equal(apps.status, 200, JSON.stringify(apps.value));
    assert.equal(apps.value.manage_url, `http://${host}/dashboard/apps`);
  }
  // A handoff from the sharing routes (an assistant can't create a family).
  const assistant = await target.token('synthetic-hosts-person', 'assistant');
  for (const host of [first, cloud]) {
    // oxlint-disable-next-line no-await-in-loop -- two hosts, in order
    const handoff = await ask(host, '/api/cloud/family', {
      method: 'POST',
      body: JSON.stringify({ name: 'Synthetic' }),
      token: assistant,
    });
    assert.equal(handoff.status, 403, JSON.stringify(handoff.value));
    assert.equal(handoff.value.manage_url, `http://${host}/dashboard/family`);
  }
  timings.links = performance.now() - begin;

  // No usage analytics on the Health.md host; the first host keeps its own.
  begin = performance.now();
  const anonymous = JSON.stringify({ anonymousId: 'f'.repeat(32), events: [] });
  const off = await ask(cloud, '/api/analytics/anonymous', { method: 'POST', body: anonymous });
  assert.deepEqual([off.status, off.value], [200, { enabled: false }]);
  const signedIn = await ask(cloud, '/api/analytics/events', {
    method: 'POST',
    body: '{}',
    token,
  });
  assert.deepEqual([signedIn.status, signedIn.value], [200, { enabled: false }]);
  const on = await ask(first, '/api/analytics/anonymous', { method: 'POST', body: anonymous });
  assert.notDeepEqual(on.value, { enabled: false }, 'the first host still records');
  timings.analytics = performance.now() - begin;
} finally {
  await target.close();
}
console.log(
  `hosts passed: links on ${first} and ${cloud}, analytics off on ${cloud}, ${literals} myself.md literals in ${found.size} files sorted (${Math.round(performance.now() - started)} ms; ${Object.entries(
    timings,
  )
    .map(([name, ms]) => `${name} ${Math.round(ms)} ms`)
    .join(', ')})`,
);
