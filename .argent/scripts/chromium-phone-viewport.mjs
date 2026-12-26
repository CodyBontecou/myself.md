// Gives the Chromium page under test a 390 x 844 phone viewport (Chrome's window can't be narrower
// than 500 px on macOS). A detached helper keeps a DevTools session open with
// Emulation.setDeviceMetricsOverride, which lasts across navigations while the session is attached.
// cloud-web-preview-stop.mjs ends the helper. Needs ARGENT_DEVICE_ID `chromium-cdp-<port>`.
import { spawn } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const port = /chromium-cdp-(\d+)/.exec(process.env.ARGENT_DEVICE_ID ?? '')?.[1];
if (!port) throw new Error('Run this on a Chromium device (ARGENT_DEVICE_ID chromium-cdp-<port>).');
const ready = resolve(tmpdir(), `myselfmd-phone-viewport-${port}.ready`);
const pidFile = resolve(tmpdir(), 'myselfmd-phone-viewport.pid');

if (process.argv[2] === 'hold') {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((/** @type {{type:string}} */ target) => target.type === 'page');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((open) => socket.addEventListener('open', open, { once: true }));
  socket.send(
    JSON.stringify({
      id: 1,
      method: 'Emulation.setDeviceMetricsOverride',
      params: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
    }),
  );
  socket.addEventListener('message', (event) => {
    if (JSON.parse(String(event.data)).id === 1) writeFileSync(ready, '1');
  });
  socket.addEventListener('close', () => process.exit(0));
} else {
  rmSync(ready, { force: true });
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'hold'], {
    detached: true,
    stdio: 'ignore',
    env: process.env,
  });
  child.unref();
  writeFileSync(pidFile, String(child.pid));
  /** @param {number} attempts @returns {Promise<void>} */
  const applied = async (attempts) => {
    if (existsSync(ready) || !attempts) return;
    await new Promise((done) => setTimeout(done, 100));
    return applied(attempts - 1);
  };
  await applied(50);
  if (!existsSync(ready)) throw new Error('The phone viewport could not be set.');
  rmSync(ready, { force: true });
}
