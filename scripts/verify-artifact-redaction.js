// core/artifact-redaction.js: deleted values become null at their locators, other records keep
// their locators and values, and a kept record inside a deleted one is reported as lost.
import assert from 'node:assert/strict';
import { redactArtifact } from '../core/artifact-redaction.js';
import { recordValue } from '../core/agent-data-records.js';

/** @param {string} pointer */
const at = (pointer) => /** @type {const} */ ({ type: 'json_pointer', pointer });
/** @param {number} number */
const line = (number) => /** @type {const} */ ({ type: 'ndjson_line', line: number });

// JSON: siblings and array neighbours keep their positions.
const json = JSON.stringify({ a: { steps: 1234, hr: [60, 61, 62] }, b: 'keep' });
const kept = [
  { id: 'hr1', locator: at('/a/hr/1') },
  { id: 'hr2', locator: at('/a/hr/2') },
  { id: 'b', locator: at('/b') },
];
const one = redactArtifact(json, [at('/a/steps'), at('/a/hr/0')], kept);
assert.equal(one.text, JSON.stringify({ a: { steps: null, hr: [null, 61, 62] }, b: 'keep' }));
assert.deepEqual(one.lost, []);
for (const record of kept)
  assert.deepEqual(
    recordValue(String(one.text), record.locator),
    recordValue(json, record.locator),
  );

// A kept record inside a deleted one is lost; a deleted root deletes everything.
assert.deepEqual(redactArtifact(json, [at('/a')], [{ id: 'hr1', locator: at('/a/hr/1') }]).lost, [
  'hr1',
]);
assert.deepEqual(redactArtifact(json, [at('')], kept), { text: null, lost: ['hr1', 'hr2', 'b'] });

// NDJSON: the wrapper stays, its record becomes null, line numbers don't move (CRLF kept).
const ndjson = [
  JSON.stringify({ kind: 'header' }),
  JSON.stringify({ kind: 'record', record: { v: 1 } }),
  JSON.stringify({ kind: 'record', record: { v: 2 } }),
  '',
].join('\r\n');
const two = redactArtifact(ndjson, [line(2)], [{ id: 'v2', locator: line(3) }]);
assert.equal(
  two.text,
  [
    JSON.stringify({ kind: 'header' }),
    JSON.stringify({ kind: 'record', record: null }),
    JSON.stringify({ kind: 'record', record: { v: 2 } }),
    '',
  ].join('\r\n'),
);
assert.deepEqual(two.lost, []);
assert.deepEqual(recordValue(String(two.text), line(3)), { v: 2 });
assert.ok(!String(two.text).includes('"v":1'));
console.log('artifact redaction checks passed');
