// Regenerates scripts/fixtures/agent-data-records/expected.json from the Health.md reference
// directory reader, so core/agent-data-records.js is checked against the real implementation.
//   node scripts/generate-agent-data-records-vectors.js /path/to/healthmd
// Build the binary from health-md `cloud` (apps/cli: `cargo build -p healthmd-cli --bin healthmd`).
// The corpus is synthetic. Whereday and screentime.md files aren't Health.md artifacts; the
// reference reader ignores them, so they are not part of the corpus.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as absolutePath } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';

const binary = process.argv[2];
assert.ok(binary, 'Pass the path to the healthmd binary.');
const corpus = absolutePath('scripts/fixtures/agent-data-records/corpus');
const work = mkdtempSync(join(tmpdir(), 'agent-data-vectors-'));
const grantPath = join(work, 'grant.json');
writeFileSync(
  grantPath,
  JSON.stringify({
    schema: 'healthmd.agent_data_grant',
    schema_version: 1,
    metrics: { type: 'all_available' },
    sources: { type: 'all_available' },
    dates: { type: 'all_available' },
    times: { type: 'all_available' },
    detail_levels: ['common', 'lossless'],
    bulk_download: true,
  }),
  { mode: 0o600 },
);

const child = spawn(
  binary,
  [
    'mcp',
    'serve-data',
    '--directory',
    corpus,
    '--grant',
    grantPath,
    '--index',
    join(work, 'index.json'),
  ],
  { stdio: ['pipe', 'pipe', 'inherit'] },
);
const lines = createInterface({
  input: /** @type {import('node:stream').Readable} */ (child.stdout),
});
/** @type {Map<number, (value: any) => void>} */
const pending = new Map();
lines.on('line', (line) => {
  const message = JSON.parse(line);
  pending.get(message.id)?.(message);
  pending.delete(message.id);
});
let nextId = 1;
/** @param {string} method @param {unknown} params @returns {Promise<any>} */
function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

/** @param {string} detail @param {string|null} cursor @returns {Promise<any[]>} */
async function records(detail, cursor) {
  const response = await rpc('tools/call', {
    name: 'healthmd_data_records',
    arguments: {
      metrics: { type: 'all_available' },
      detail_level: detail,
      page: { max_items: 250, max_bytes: 262_144, cursor },
    },
  });
  assert.equal(response.result?.isError, false, JSON.stringify(response));
  const payload = JSON.parse(response.result.content[0].text);
  const rest = payload.next_cursor ? await records(detail, payload.next_cursor) : [];
  return [...payload.items, ...rest];
}

try {
  await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {} });
  child.stdin?.write(
    `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
  );
  const items = [...(await records('common', null)), ...(await records('lossless', null))];
  const files = Object.fromEntries(
    readdirSync(corpus).map((/** @type {string} */ name) => [
      createHash('sha256')
        .update(readFileSync(join(corpus, name)))
        .digest('hex'),
      name,
    ]),
  );
  /** @type {Record<string, unknown[]>} */
  const expected = Object.fromEntries(Object.values(files).map((name) => [name, []]));
  for (const item of items) {
    const name = files[item.artifact.artifact_id];
    assert.ok(name, `unknown artifact ${item.artifact.artifact_id}`);
    const rest = { ...item };
    delete rest.type;
    delete rest.inline;
    expected[name]?.push(rest);
  }
  for (const list of Object.values(expected))
    list.sort((a, b) =>
      /** @type {any} */ (a).record_id < /** @type {any} */ (b).record_id ? -1 : 1,
    );
  writeFileSync(
    'scripts/fixtures/agent-data-records/expected.json',
    `${JSON.stringify(expected, null, 1)}\n`,
  );
  console.log(`wrote ${items.length} records from ${Object.keys(files).length} artifacts`);
} finally {
  child.stdin?.end();
  child.kill();
  rmSync(work, { recursive: true, force: true });
}
