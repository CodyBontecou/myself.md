// Stops the local web app started by cloud-web-local-start.mjs (its Worker and proxy).
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const file = resolve(
  tmpdir(),
  `myselfmd-cloud-web-local-${process.env.CLOUD_WEB_LOCAL_PORT || '4319'}.pid`,
);
try {
  process.kill(Number(readFileSync(file, 'utf8')), 'SIGTERM');
} catch {}
rmSync(file, { force: true });
