// Builds the dashboard and serves its synthetic preview on loopback for the cloud web e2e tests
// (scripts/preview-dashboard.js: no API, no sign-in, fictional data only). Port: CLOUD_WEB_PORT
// (default 4318). The stop script ends the server.
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const port = process.env.CLOUD_WEB_PORT || '4318';
execFileSync(process.execPath, ['scripts/build-dashboard.js'], { cwd: root, stdio: 'ignore' });
const child = spawn(process.execPath, ['scripts/preview-dashboard.js'], {
  cwd: root,
  detached: true,
  stdio: 'ignore',
  env: { ...process.env, PORT: port, HOST: '127.0.0.1', BRAND: process.env.CLOUD_WEB_BRAND ?? '' },
});
child.unref();
writeFileSync(resolve(tmpdir(), `myselfmd-cloud-web-${port}.pid`), String(child.pid));
const origin = `http://127.0.0.1:${port}`;
/** Polls until the server answers, 10 s at most. @param {number} attempts @returns {Promise<boolean>} */
async function started(attempts) {
  try {
    if ((await fetch(`${origin}/dashboard`)).ok) return true;
  } catch {}
  if (!attempts) return false;
  await new Promise((done) => setTimeout(done, 200));
  return started(attempts - 1);
}
const up = await started(50);
if (!up) throw new Error(`The dashboard preview did not start on ${origin}.`);
globalThis.output.origin = origin;
