// Builds the dashboard and serves the web app with its Worker on this computer for the load-speed
// e2e tests (scripts/cloud-web-local.js): Health.md on http://localhost:<port>, the synthetic
// reviewer the only person, a password generated for this run, /api/cloud/series held back
// CLOUD_WEB_SERIES_DELAY ms (default 2500) so the skeleton shows long enough to check. Port:
// CLOUD_WEB_LOCAL_PORT (default 4319). CLOUD_WEB_SIGN_IN_WORKER=1 runs sign-in in its own Worker.
// cloud-web-local-stop.mjs ends it.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const port = process.env.CLOUD_WEB_LOCAL_PORT || '4319';
const ready = resolve(tmpdir(), `myselfmd-cloud-web-local-${port}.json`);
rmSync(ready, { force: true });
execFileSync(process.execPath, ['scripts/build-dashboard.js'], { cwd: root, stdio: 'ignore' });
const child = spawn(
  process.execPath,
  [
    'scripts/cloud-web-local.js',
    '--port',
    port,
    '--delay-series',
    process.env.CLOUD_WEB_SERIES_DELAY || '2500',
    '--ready',
    ready,
    // Sign-in in its own local Worker behind AUTH_SERVICE (docs/cloud/sign-in-worker.md).
    ...(process.env.CLOUD_WEB_SIGN_IN_WORKER === '1' ? ['--sign-in-worker'] : []),
  ],
  { cwd: root, detached: true, stdio: 'ignore' },
);
child.unref();
writeFileSync(resolve(tmpdir(), `myselfmd-cloud-web-local-${port}.pid`), String(child.pid));
/** Waits for the ready file, 90 s at most. @param {number} attempts @returns {Promise<boolean>} */
async function started(attempts) {
  if (existsSync(ready)) return true;
  if (!attempts) return false;
  await new Promise((done) => setTimeout(done, 250));
  return started(attempts - 1);
}
if (!(await started(360))) throw new Error(`The local web app did not start on port ${port}.`);
const { origin, password } = JSON.parse(readFileSync(ready, 'utf8'));
globalThis.output.origin = origin;
globalThis.output.password = password;
