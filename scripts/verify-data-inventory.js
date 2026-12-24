// docs/cloud/data-inventory.md names every table the Worker and its Durable Objects create, and only
// those, so "download all my data" can't silently miss a new table.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** @param {string} directory @returns {string[]} */
const sources = (directory) =>
  readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(js|sql)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));

const created = new Set(
  ['worker', 'server']
    .flatMap(sources)
    .flatMap((file) =>
      [
        ...readFileSync(file, 'utf8').matchAll(
          /create table (?:if not exists )?"?([A-Za-z_]+)"?/gi,
        ),
      ].map((match) => match[1]),
    ),
);
const listed = new Set(
  [
    ...readFileSync('docs/cloud/data-inventory.md', 'utf8').matchAll(
      /^\| `([A-Za-z_]+)` +\|[^|]+\|[^|]+\| ([^|]+?) *\|$/gm,
    ),
  ].map((match) => {
    assert.match(
      String(match[2]),
      /^(`|no: (secret|not the person's|derived|in progress|not linkable))/,
    );
    return match[1];
  }),
);
assert.deepEqual(
  [...created].filter((table) => !listed.has(table)),
  [],
  'tables missing from docs/cloud/data-inventory.md',
);
assert.deepEqual(
  [...listed].filter((table) => !created.has(table)),
  [],
  'docs/cloud/data-inventory.md lists tables the code no longer creates',
);
console.log(`PASS data inventory: ${created.size} tables, each with a download decision.`);
