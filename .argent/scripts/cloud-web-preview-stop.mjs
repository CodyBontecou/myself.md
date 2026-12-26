// Stops the dashboard preview server started by cloud-web-preview-start.mjs and, if one runs, the
// phone viewport helper from chromium-phone-viewport.mjs.
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

for (const name of [
  `myselfmd-cloud-web-${process.env.CLOUD_WEB_PORT || '4318'}.pid`,
  'myselfmd-phone-viewport.pid',
]) {
  const file = resolve(tmpdir(), name);
  try {
    process.kill(Number(readFileSync(file, 'utf8')), 'SIGTERM');
  } catch {}
  rmSync(file, { force: true });
}
