// Runs screentime.md's vectors for screentime.late_phone_minutes (its docs/late-phone-minutes-
// vectors.json, copied to scripts/fixtures) against the port in core/late-phone-use.js. Fictional
// records only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lateDayOf, lateUse } from '../core/late-phone-use.js';

/** @type {{vectors:Array<{name:string,evening:unknown,next:unknown,want:unknown}>}} */
const file = JSON.parse(
  readFileSync(new URL('fixtures/late-phone-minutes-vectors.json', import.meta.url), 'utf8'),
);
assert.ok(file.vectors.length >= 13, 'all vectors present');
for (const vector of file.vectors) {
  const evening = vector.evening === null ? null : lateDayOf(vector.evening);
  const next = vector.next === null ? null : lateDayOf(vector.next);
  if (vector.evening !== null) assert.ok(evening, `${vector.name}: evening parses`);
  if (vector.next !== null) assert.ok(next, `${vector.name}: next parses`);
  assert.deepEqual(lateUse(evening, next), vector.want, vector.name);
}
console.log(`late phone use: ${file.vectors.length} vectors passed`);
