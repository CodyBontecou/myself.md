// core/zip.js output must open in standard tools: Python's zipfile and unzip read it back exactly.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { centralDirectory, concat, crc32, dataDescriptor, localHeader } from '../core/zip.js';

assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcb_f4_39_26, 'CRC-32 check value');
assert.equal(crc32(new Uint8Array()), 0);

const modified = new Date('2026-12-22T10:20:30Z');
const files = [
  {
    name: 'health_md/health_data_daily/2026-03-15/abc.json',
    bytes: new TextEncoder().encode('{"steps":1}'.repeat(500)),
    method: /** @type {const} */ (8),
  },
  {
    name: 'manifest.json',
    bytes: new TextEncoder().encode('{"schema":"x"}'),
    method: /** @type {const} */ (0),
  },
  { name: 'empty/zero.json', bytes: new Uint8Array(), method: /** @type {const} */ (8) },
  {
    name: 'ünïcode/naïve.json',
    bytes: new TextEncoder().encode('{"ok":true}'),
    method: /** @type {const} */ (8),
  },
];
/** @type {Uint8Array[]} */
const out = [];
/** @type {import('../core/zip.js').ZipEntry[]} */
const entries = [];
let offset = 0;
for (const file of files) {
  const data = file.method === 8 ? new Uint8Array(deflateRawSync(file.bytes)) : file.bytes;
  const crc = crc32(file.bytes);
  const pieces = [
    localHeader(file.name, file.method, modified),
    data,
    dataDescriptor(crc, data.length, file.bytes.length),
  ];
  entries.push({
    name: file.name,
    method: file.method,
    crc,
    compressed: data.length,
    size: file.bytes.length,
    offset,
    modified,
  });
  for (const piece of pieces) {
    out.push(piece);
    offset += piece.length;
  }
}
out.push(centralDirectory(entries, offset));
const directory = mkdtempSync(join(tmpdir(), 'verify-zip-'));
const path = join(directory, 'test.zip');
writeFileSync(path, concat(out));
const listing = execFileSync('python3', [
  '-I',
  '-c',
  'import sys,zipfile,json,hashlib\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({i.filename:[i.file_size,hashlib.sha256(z.read(i)).hexdigest(),list(i.date_time)] for i in z.infolist()}))',
  path,
]);
const read = JSON.parse(String(listing));
for (const file of files) {
  const [size, digest, time] = read[file.name];
  assert.equal(size, file.bytes.length, file.name);
  assert.equal(digest, createHash('sha256').update(file.bytes).digest('hex'));
  assert.deepEqual(time, [2026, 12, 22, 10, 20, 30]);
}
execFileSync('unzip', ['-tq', path]);
console.log('zip checks passed');
